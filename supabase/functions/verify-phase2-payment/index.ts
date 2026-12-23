import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const json = (body: unknown, status = 200) => new Response(
  JSON.stringify(body),
  { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
)

function normalizeHlb(raw: unknown): string {
  return String(raw || '')
    .trim()
    .replace(/^HLB[\s\-_:]*/i, '')
    .replace(/\s+/g, '')
    .toUpperCase()
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const requestedProduction = Deno.env.get('CASHFREE_ENV') === 'production'
    const productionAuthorized = Deno.env.get('PHASE2_PRODUCTION_PAYMENTS_AUTHORIZED') === 'true'
    if (requestedProduction && !productionAuthorized) {
      return json({
        error: 'Phase 2 production payment verification is disabled until separately authorized.',
      }, 403)
    }

    const cashfreeBase = requestedProduction
      ? 'https://api.cashfree.com/pg'
      : 'https://sandbox.cashfree.com/pg'

    const appId = Deno.env.get('CASHFREE_APP_ID') ?? ''
    const secretKey = Deno.env.get('CASHFREE_SECRET_KEY') ?? ''
    if (!appId || !secretKey) {
      return json({ error: 'Cashfree credentials are not configured on the server' }, 503)
    }

    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ error: 'Not authenticated' }, 401)

    const userClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authHeader } } },
    )
    const { data: { user } } = await userClient.auth.getUser()
    if (!user) return json({ error: 'Not authenticated' }, 401)

    const body = await req.json()
    const requestedOrderId = body.orderId ? String(body.orderId).trim() : null
    const entitlementId = body.entitlementId ? String(body.entitlementId).trim() : null
    const hlb = body.hlb ? normalizeHlb(body.hlb) : null

    if (!requestedOrderId && !entitlementId && !hlb) {
      return json({ error: 'Missing orderId, entitlementId, or HLB' }, 400)
    }

    const admin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    )

    // 1) Resolve the specific immutable order row owned by this user.
    let orderRow: any = null
    if (requestedOrderId) {
      const { data, error } = await admin
        .from('phase2_orders')
        .select('*')
        .eq('order_id', requestedOrderId)
        .eq('user_id', user.id)
        .maybeSingle()
      if (error) throw error
      orderRow = data
    } else {
      let query = admin
        .from('phase2_orders')
        .select('*')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(1)
      query = entitlementId ? query.eq('entitlement_id', entitlementId) : query.eq('hlb', hlb)
      const { data, error } = await query.maybeSingle()
      if (error) throw error
      orderRow = data
    }

    if (!orderRow) {
      return json({ paid: false, reason: 'order_not_found', retryable: false }, 404)
    }

    // 2) Already settled (either by webhook or earlier verify call): return idempotently.
    if (orderRow.status === 'paid') {
      const { data: entitlement, error: entError } = await admin
        .from('phase2_entitlements')
        .select('*')
        .eq('id', orderRow.entitlement_id)
        .eq('user_id', user.id)
        .single()
      if (entError) throw entError
      return json({
        paid: true,
        alreadySettled: true,
        orderId: orderRow.order_id,
        householdsGranted: orderRow.households_granted,
        order: orderRow,
        entitlement,
      })
    }

    // 3) Confirm directly with Cashfree PG API; never trust query parameters.
    const response = await fetch(`${cashfreeBase}/orders/${encodeURIComponent(orderRow.order_id)}`, {
      headers: {
        'x-client-id': appId,
        'x-client-secret': secretKey,
        'x-api-version': '2025-01-01',
      },
    })
    const cfOrder = await response.json()
    if (!response.ok) {
      console.error('Cashfree order lookup failed:', response.status, cfOrder)
      return json({
        paid: false,
        reason: 'verification_unavailable',
        retryable: true,
        orderId: orderRow.order_id,
      }, 502)
    }

    if (cfOrder.order_status === 'PAID') {
      const paidAmountPaise = Math.round(Number(cfOrder.order_amount) * 100)
      const paidCurrency = String(cfOrder.order_currency || '').toUpperCase()
      const cfPaymentId = cfOrder.cf_order_id ? String(cfOrder.cf_order_id) : null

      if (!Number.isFinite(paidAmountPaise) || paidAmountPaise !== orderRow.amount_paise || paidCurrency !== orderRow.currency) {
        console.error('Phase 2 order amount/currency mismatch:', {
          orderId: orderRow.order_id,
          expectedPaise: orderRow.amount_paise,
          gotPaise: paidAmountPaise,
          expectedCurrency: orderRow.currency,
          gotCurrency: paidCurrency,
        })
        return json({
          paid: false,
          reason: 'amount_mismatch',
          retryable: false,
          error: 'Confirmed payment amount did not match the order total. Contact support with your order ID.',
          orderId: orderRow.order_id,
        }, 409)
      }

      const { data: settled, error: settleError } = await admin.rpc('settle_phase2_order', {
        p_order_id: orderRow.order_id,
        p_paid_amount_paise: paidAmountPaise,
        p_paid_currency: paidCurrency,
        p_cf_payment_id: cfPaymentId,
      })
      if (settleError) throw settleError

      return json({
        paid: true,
        alreadySettled: Boolean(settled?.already_settled),
        orderId: orderRow.order_id,
        householdsGranted: orderRow.households_granted,
        order: settled?.order ?? orderRow,
        entitlement: settled?.entitlement,
      })
    }

    if (['FAILED', 'EXPIRED', 'CANCELLED'].includes(cfOrder.order_status)) {
      const terminalStatus = String(cfOrder.order_status).toLowerCase()
      const { error: termError } = await admin.rpc('mark_phase2_order_terminal', {
        p_order_id: orderRow.order_id,
        p_status: terminalStatus,
      })
      if (termError) throw termError
      return json({
        paid: false,
        reason: terminalStatus,
        status: cfOrder.order_status,
        retryable: false,
        orderId: orderRow.order_id,
      })
    }

    return json({
      paid: false,
      reason: 'pending',
      status: cfOrder.order_status || 'ACTIVE',
      retryable: true,
      orderId: orderRow.order_id,
    })
  } catch (error) {
    console.error('verify-phase2-payment error:', error)
    return json({ error: error instanceof Error ? error.message : 'Could not verify Phase 2 payment' }, 400)
  }
})
