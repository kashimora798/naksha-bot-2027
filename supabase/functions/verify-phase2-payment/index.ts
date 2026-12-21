import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const CASHFREE_BASE = Deno.env.get('CASHFREE_ENV') === 'production'
  ? 'https://api.cashfree.com/pg'
  : 'https://sandbox.cashfree.com/pg'
const SCANS_PER_PACK = 100

const json = (body: unknown, status = 200) => new Response(
  JSON.stringify(body),
  { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
)

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const userClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: req.headers.get('Authorization')! } } },
    )
    const { data: { user } } = await userClient.auth.getUser()
    if (!user) return json({ error: 'Not authenticated' }, 401)

    const body = await req.json()
    const entitlementId = body.entitlementId ? String(body.entitlementId) : null
    const hlb = body.hlb ? String(body.hlb).trim() : null
    if (!entitlementId && !hlb) return json({ error: 'Missing entitlement or HLB' }, 400)

    const admin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    )
    let query = admin.from('phase2_entitlements').select('*').eq('user_id', user.id)
    query = entitlementId ? query.eq('id', entitlementId) : query.eq('hlb', hlb)
    const { data: entitlement, error } = await query.maybeSingle()
    if (error) throw error
    if (!entitlement) return json({ error: 'Entitlement not found' }, 404)
    if (entitlement.paid) return json({ paid: true, entitlement })
    if (!entitlement.payment_id) return json({ paid: false, reason: 'no_order' })

    // Confirm with Cashfree directly; never trust a success query parameter.
    const response = await fetch(`${CASHFREE_BASE}/orders/${encodeURIComponent(entitlement.payment_id)}`, {
      headers: {
        'x-client-id': Deno.env.get('CASHFREE_APP_ID') ?? '',
        'x-client-secret': Deno.env.get('CASHFREE_SECRET_KEY') ?? '',
        'x-api-version': '2025-01-01',
      },
    })
    const order = await response.json()
    if (!response.ok) return json({ paid: false, reason: 'verification_unavailable' }, 502)

    if (order.order_status === 'PAID') {
      const { data: updated, error: updateError } = await admin
        .from('phase2_entitlements')
        .update({
          paid: true,
          paid_credits: SCANS_PER_PACK,
          payment_status: 'paid',
          updated_at: new Date().toISOString(),
        })
        .eq('id', entitlement.id)
        .eq('user_id', user.id)
        .select()
        .single()
      if (updateError) throw updateError
      return json({ paid: true, entitlement: updated })
    }

    if (['FAILED', 'EXPIRED', 'CANCELLED'].includes(order.order_status)) {
      await admin.from('phase2_entitlements')
        .update({ payment_status: order.order_status.toLowerCase(), updated_at: new Date().toISOString() })
        .eq('id', entitlement.id)
        .eq('user_id', user.id)
    }
    return json({ paid: false, reason: order.order_status || 'unconfirmed', status: order.order_status })
  } catch (error) {
    console.error('verify-phase2-payment error:', error)
    return json({ error: error instanceof Error ? error.message : 'Could not verify Phase 2 payment' }, 400)
  }
})
