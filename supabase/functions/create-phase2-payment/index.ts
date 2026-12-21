import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const CASHFREE_BASE = Deno.env.get('CASHFREE_ENV') === 'production'
  ? 'https://api.cashfree.com/pg'
  : 'https://sandbox.cashfree.com/pg'

// The price is deliberately server-side. The browser only supplies an HLB.
const PHASE2_PRICE_INR = 299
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
    const hlb = String(body.hlb || '').trim()
    const entitlementId = body.entitlementId ? String(body.entitlementId) : null
    if (!hlb || hlb.length > 30) return json({ error: 'A valid HLB is required' }, 400)

    const admin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    )

    let entitlement: any = null
    if (entitlementId) {
      const { data } = await admin
        .from('phase2_entitlements')
        .select('*')
        .eq('id', entitlementId)
        .eq('user_id', user.id)
        .maybeSingle()
      entitlement = data
    } else {
      const { data } = await admin
        .from('phase2_entitlements')
        .select('*')
        .eq('user_id', user.id)
        .eq('hlb', hlb)
        .maybeSingle()
      entitlement = data
    }

    if (entitlement && entitlement.hlb !== hlb) {
      return json({ error: 'This entitlement belongs to a different HLB' }, 400)
    }
    if (entitlement?.paid) return json({ error: 'This HLB already has a paid scan pack' }, 400)

    if (!entitlement) {
      const { data, error } = await admin
        .from('phase2_entitlements')
        .insert({
          user_id: user.id,
          hlb,
          trial_used: 0,
          trial_limit: 10,
          paid_credits: 0,
          paid: false,
          payment_status: 'unpaid',
        })
        .select()
        .single()
      if (error) throw error
      entitlement = data
    }

    const orderId = `p2_${entitlement.id.replace(/-/g, '')}_${Date.now().toString(36)}`.slice(0, 45)
    const rawOrigin = req.headers.get('origin') || ''
    const siteUrl = (Deno.env.get('SITE_URL') || rawOrigin).replace(/\/$/, '')
    if (!siteUrl) throw new Error('SITE_URL or request origin is required')

    let customerPhone = '9999999999'
    const { data: profile } = await userClient
      .from('user_profiles')
      .select('mobile')
      .eq('id', user.id)
      .maybeSingle()
    const phone = String(profile?.mobile || '').replace(/\D/g, '').slice(-10)
    if (phone.length === 10) customerPhone = phone

    const orderPayload = {
      order_amount: PHASE2_PRICE_INR,
      order_currency: 'INR',
      order_id: orderId,
      customer_details: {
        customer_id: user.id.replace(/-/g, ''),
        customer_email: user.email || 'surveyor@example.com',
        customer_phone: customerPhone,
        customer_name: user.user_metadata?.full_name || user.email || 'NakshaBot user',
      },
      order_meta: {
        return_url: `${siteUrl}/phase-two?payment=success&kind=phase2&entitlement_id=${entitlement.id}&hlb=${encodeURIComponent(hlb)}`,
      },
    }

    const response = await fetch(`${CASHFREE_BASE}/orders`, {
      method: 'POST',
      headers: {
        'x-client-id': Deno.env.get('CASHFREE_APP_ID') ?? '',
        'x-client-secret': Deno.env.get('CASHFREE_SECRET_KEY') ?? '',
        'x-api-version': '2025-01-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(orderPayload),
    })
    const cashfree = await response.json()
    if (!response.ok) {
      console.error('Phase 2 Cashfree order failed:', cashfree)
      throw new Error('The payment provider could not create this order')
    }

    const { error: updateError } = await admin
      .from('phase2_entitlements')
      .update({
        payment_id: cashfree.order_id,
        payment_session_id: cashfree.payment_session_id,
        payment_status: 'unpaid',
        updated_at: new Date().toISOString(),
      })
      .eq('id', entitlement.id)
      .eq('user_id', user.id)
    if (updateError) throw updateError

    return json({
      paymentSessionId: cashfree.payment_session_id,
      cashfreeMode: Deno.env.get('CASHFREE_ENV') === 'production' ? 'production' : 'sandbox',
      entitlementId: entitlement.id,
      scansGrantedAfterVerification: SCANS_PER_PACK,
    })
  } catch (error) {
    console.error('create-phase2-payment error:', error)
    return json({ error: error instanceof Error ? error.message : 'Could not start Phase 2 checkout' }, 400)
  }
})
