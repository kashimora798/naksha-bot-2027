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

function resolveSiteUrl(req: Request, isProduction: boolean): string {
  const configured = (Deno.env.get('SITE_URL') || '').trim().replace(/\/$/, '')
  const rawOrigin = (req.headers.get('origin') || '').trim().replace(/\/$/, '')

  if (configured) {
    // Allow explicit allowlisted origins in addition to SITE_URL (e.g. preview deployments)
    const allowlist = (Deno.env.get('ALLOWED_ORIGINS') || '')
      .split(',')
      .map(item => item.trim().replace(/\/$/, ''))
      .filter(Boolean)

    if (rawOrigin && (rawOrigin === configured || allowlist.includes(rawOrigin))) {
      return rawOrigin
    }
    if (!isProduction && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(rawOrigin)) {
      return rawOrigin
    }
    return configured
  }

  // Without SITE_URL, only allow localhost origins in sandbox mode.
  if (!isProduction && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(rawOrigin)) {
    return rawOrigin
  }

  throw new Error('SITE_URL must be configured on the server')
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const requestedProduction = Deno.env.get('CASHFREE_ENV') === 'production'
    const productionAuthorized = Deno.env.get('PHASE2_PRODUCTION_PAYMENTS_AUTHORIZED') === 'true'
    if (requestedProduction && !productionAuthorized) {
      return json({
        error: 'Phase 2 production payments are disabled until separately authorized. Use Cashfree sandbox mode.',
      }, 403)
    }

    const cashfreeMode: 'sandbox' | 'production' = requestedProduction ? 'production' : 'sandbox'
    const cashfreeBase = cashfreeMode === 'production'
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
    const hlb = normalizeHlb(body.hlb)
    const entitlementId = body.entitlementId ? String(body.entitlementId) : null
    const planCode = String(body.planCode || 'pack_100').trim()

    if (!hlb || hlb.length > 30 || !/^[A-Z0-9][A-Z0-9\-_/.]{0,29}$/.test(hlb)) {
      return json({ error: 'A valid HLB is required (1-30 letters, numbers, or - _ / .)' }, 400)
    }

    const admin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    )

    // 1) Read server-authoritative pricing from public.phase2_plans.
    const { data: plan, error: planError } = await admin
      .from('phase2_plans')
      .select('*')
      .eq('plan_code', planCode)
      .eq('is_active', true)
      .maybeSingle()

    if (planError) throw planError
    if (!plan) return json({ error: `Pricing plan "${planCode}" is not active or does not exist` }, 400)

    // 2) Resolve or create the entitlement row for (user_id, normalized hlb).
    //    Already-paid HLBs are ALLOWED to purchase additional top-up packs.
    let entitlement: any = null
    if (entitlementId) {
      const { data, error } = await admin
        .from('phase2_entitlements')
        .select('*')
        .eq('id', entitlementId)
        .eq('user_id', user.id)
        .maybeSingle()
      if (error) throw error
      entitlement = data
    }

    if (!entitlement) {
      const { data, error } = await admin
        .from('phase2_entitlements')
        .select('*')
        .eq('user_id', user.id)
        .eq('hlb', hlb)
        .maybeSingle()
      if (error) throw error
      entitlement = data
    }

    if (entitlement && normalizeHlb(entitlement.hlb) !== hlb) {
      return json({ error: 'This entitlement belongs to a different HLB' }, 400)
    }

    if (!entitlement) {
      const { data, error } = await admin
        .from('phase2_entitlements')
        .insert({
          user_id: user.id,
          hlb,
          trial_used: 0,
          trial_limit: plan.trial_households_per_hlb ?? 10,
          paid_credits: 0,
          paid_credits_used: 0,
          packs_purchased: 0,
          paid: false,
          payment_status: 'trial',
        })
        .select()
        .single()
      if (error) throw error
      entitlement = data
    }

    // 3) Create an immutable order row BEFORE calling Cashfree so retries never
    //    clobber earlier attempts and every order has an authoritative amount_paise.
    const shortEnt = String(entitlement.id).replace(/-/g, '').slice(0, 12)
    const randSuffix = crypto.randomUUID().replace(/-/g, '').slice(0, 6)
    const orderId = `p2_${shortEnt}_${Date.now().toString(36)}_${randSuffix}`.slice(0, 45)

    const { error: orderInsertError } = await admin
      .from('phase2_orders')
      .insert({
        order_id: orderId,
        user_id: user.id,
        entitlement_id: entitlement.id,
        hlb,
        plan_code: plan.plan_code,
        amount_paise: plan.price_paise,
        currency: plan.currency,
        households_granted: plan.households_per_pack,
        cashfree_mode: cashfreeMode,
        status: 'created',
      })
    if (orderInsertError) throw orderInsertError

    const siteUrl = resolveSiteUrl(req, cashfreeMode === 'production')

    let customerPhone = '9999999999'
    const { data: profile } = await userClient
      .from('user_profiles')
      .select('mobile')
      .eq('id', user.id)
      .maybeSingle()
    const phone = String(profile?.mobile || '').replace(/\D/g, '').slice(-10)
    if (phone.length === 10) customerPhone = phone

    const amountRupees = Number((plan.price_paise / 100).toFixed(2))
    const orderPayload = {
      order_amount: amountRupees,
      order_currency: plan.currency,
      order_id: orderId,
      customer_details: {
        customer_id: user.id.replace(/-/g, ''),
        customer_email: user.email || 'surveyor@example.com',
        customer_phone: customerPhone,
        customer_name: user.user_metadata?.full_name || user.email || 'NakshaBot user',
      },
      order_meta: {
        // Carry only the opaque order_id in the return URL (no raw HLB or internal UUID).
        return_url: `${siteUrl}/phase-two?payment=return&kind=phase2&order_id=${encodeURIComponent(orderId)}`,
      },
    }

    const response = await fetch(`${cashfreeBase}/orders`, {
      method: 'POST',
      headers: {
        'x-client-id': appId,
        'x-client-secret': secretKey,
        'x-api-version': '2025-01-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(orderPayload),
    })
    const cashfree = await response.json()
    if (!response.ok || !cashfree?.payment_session_id) {
      console.error('Phase 2 Cashfree order failed:', cashfree)
      await admin
        .from('phase2_orders')
        .update({ status: 'failed', updated_at: new Date().toISOString() })
        .eq('order_id', orderId)
      return json({ error: 'The payment provider could not create this order' }, 502)
    }

    const now = new Date().toISOString()
    const { error: orderUpdateError } = await admin
      .from('phase2_orders')
      .update({
        status: 'pending',
        cashfree_session_id: cashfree.payment_session_id,
        updated_at: now,
      })
      .eq('order_id', orderId)
    if (orderUpdateError) throw orderUpdateError

    // Keep entitlement pointer updated without downgrading an already-paid HLB's payment_status.
    const entitlementPatch: Record<string, unknown> = {
      payment_id: orderId,
      payment_session_id: cashfree.payment_session_id,
      updated_at: now,
    }
    if (!entitlement.paid) {
      entitlementPatch.payment_status = 'pending'
    }
    const { error: entUpdateError } = await admin
      .from('phase2_entitlements')
      .update(entitlementPatch)
      .eq('id', entitlement.id)
      .eq('user_id', user.id)
    if (entUpdateError) throw entUpdateError

    return json({
      orderId,
      paymentSessionId: cashfree.payment_session_id,
      cashfreeMode,
      entitlementId: entitlement.id,
      hlb,
      scansGrantedAfterVerification: plan.households_per_pack,
      plan: {
        planCode: plan.plan_code,
        displayName: plan.display_name,
        pricePaise: plan.price_paise,
        priceInr: amountRupees,
        householdsPerPack: plan.households_per_pack,
        currency: plan.currency,
      },
    })
  } catch (error) {
    console.error('create-phase2-payment error:', error)
    return json({ error: error instanceof Error ? error.message : 'Could not start Phase 2 checkout' }, 400)
  }
})
