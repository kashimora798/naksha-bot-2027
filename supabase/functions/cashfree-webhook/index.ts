import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// Cashfree base URL — set CASHFREE_ENV=production for live, anything else = sandbox.
const CASHFREE_BASE = (Deno.env.get('CASHFREE_ENV') === 'production')
  ? 'https://api.cashfree.com/pg'
  : 'https://sandbox.cashfree.com/pg'
const SECRET = Deno.env.get('CASHFREE_SECRET_KEY') ?? ''
const APP_ID = Deno.env.get('CASHFREE_APP_ID') ?? ''
const MAX_WEBHOOK_AGE_MS = 5 * 60 * 1000 // ±5 minute replay window

// Reject stale or future-dated webhook timestamps to prevent replay attacks.
function isTimestampFresh(timestamp: string): boolean {
  if (!/^\d{10,16}$/.test(timestamp.trim())) return false
  const numeric = Number(timestamp.trim())
  if (!Number.isFinite(numeric)) return false
  // Cashfree sends ms (13 digits); accept seconds (10 digits) as well.
  const tsMs = numeric < 1e12 ? numeric * 1000 : numeric
  return Math.abs(Date.now() - tsMs) <= MAX_WEBHOOK_AGE_MS
}

// Cashfree signs webhooks as base64( HMAC-SHA256( timestamp + rawBody, secretKey ) ),
// sent in x-webhook-signature with x-webhook-timestamp. Verify before trusting ANY
// field — otherwise an attacker can POST a fake PAYMENT_SUCCESS and unlock for free.
async function verifySignature(timestamp: string, rawBody: string, signature: string): Promise<boolean> {
  if (!SECRET || !timestamp || !signature) return false
  if (!isTimestampFresh(timestamp)) return false
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  )
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(timestamp + rawBody))
  const expected = btoa(String.fromCharCode(...new Uint8Array(mac)))
  // constant-time compare
  if (expected.length !== signature.length) return false
  let diff = 0
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i)
  return diff === 0
}

interface ConfirmedOrder {
  paid: boolean
  amountPaise: number
  currency: string
  cfOrderId: string | null
}

// Defense in depth: independently confirm with Cashfree that the order is PAID
// and extract the authoritative paid amount & currency.
async function fetchConfirmedOrder(orderId: string): Promise<ConfirmedOrder | null> {
  try {
    const res = await fetch(`${CASHFREE_BASE}/orders/${encodeURIComponent(orderId)}`, {
      headers: {
        'x-client-id': APP_ID,
        'x-client-secret': SECRET,
        'x-api-version': '2025-01-01',
      },
    })
    if (!res.ok) return null
    const data = await res.json()
    return {
      paid: data?.order_status === 'PAID',
      amountPaise: Math.round(Number(data?.order_amount || 0) * 100),
      currency: String(data?.order_currency || '').toUpperCase(),
      cfOrderId: data?.cf_order_id ? String(data.cf_order_id) : null,
    }
  } catch {
    return null
  }
}

serve(async (req) => {
  try {
    const rawBody = await req.text()
    const signature = req.headers.get('x-webhook-signature') ?? ''
    const timestamp = req.headers.get('x-webhook-timestamp') ?? ''

    if (!(await verifySignature(timestamp, rawBody, signature))) {
      console.error('Webhook signature/timestamp verification FAILED — rejecting')
      return new Response('invalid signature', { status: 401 })
    }

    const payload = JSON.parse(rawBody)
    const orderId = typeof payload?.data?.order?.order_id === 'string'
      ? payload.data.order.order_id.trim()
      : ''

    if (orderId) {
      const supabaseAdmin = createClient(
        Deno.env.get('SUPABASE_URL') ?? '',
        Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
      )

      if (payload?.type === 'PAYMENT_SUCCESS_WEBHOOK') {
        const confirmed = await fetchConfirmedOrder(orderId)
        if (!confirmed || !confirmed.paid) {
          console.error('Order not PAID on confirm:', orderId)
          return new Response('not paid', { status: 202 })
        }

        const isDonation = orderId.startsWith('don_')
        const isLive = orderId.startsWith('live_')
        const isLiveRegen = orderId.startsWith('lrg_')
        const isRegen = orderId.startsWith('reg_')
        const isPhase2 = orderId.startsWith('p2_')
        const cfPaymentId = payload?.data?.payment?.cf_payment_id
          ? String(payload.data.payment.cf_payment_id)
          : confirmed.cfOrderId

        if (isPhase2) {
          // Atomic, idempotent settlement supporting unlimited top-up packs,
          // strict amount/currency validation, and payment_events ledger entry.
          const { error: settleError } = await supabaseAdmin.rpc('settle_phase2_order', {
            p_order_id: orderId,
            p_paid_amount_paise: confirmed.amountPaise,
            p_paid_currency: confirmed.currency,
            p_cf_payment_id: cfPaymentId,
          })
          if (settleError) {
            console.error('settle_phase2_order failed for', orderId, settleError)
            return new Response('settlement error', { status: 500 })
          }
        } else if (isDonation) {
          const { data: don, error: donLookupError } = await supabaseAdmin
            .from('donations')
            .select('id, amount, payment_status, is_paid')
            .eq('payment_id', orderId)
            .maybeSingle()
          if (donLookupError) throw donLookupError
          if (don && don.payment_status !== 'paid' && !don.is_paid) {
            const expectedPaise = Math.round(Number(don.amount || 0) * 100)
            if (confirmed.currency !== 'INR' || (expectedPaise > 0 && confirmed.amountPaise !== expectedPaise)) {
              console.error('Donation amount/currency mismatch:', { orderId, expectedPaise, confirmed })
              return new Response('amount mismatch', { status: 400 })
            }
            const { error: updErr } = await supabaseAdmin
              .from('donations')
              .update({ is_paid: true, payment_status: 'paid' })
              .eq('id', don.id)
            if (updErr) throw updErr
            await supabaseAdmin.rpc('record_payment_event', {
              p_source_type: 'donation',
              p_source_id: don.id,
              p_amount_paise: confirmed.amountPaise,
              p_payment_id: orderId,
              p_payment_method: 'cashfree',
              p_note: 'Donation confirmed via webhook',
            })
          }
        } else if (isLive) {
          const { data: liveExp, error: liveLookupError } = await supabaseAdmin
            .from('live_exports')
            .select('session_id, payment_status')
            .eq('payment_id', orderId)
            .maybeSingle()
          if (liveLookupError) throw liveLookupError

          if (liveExp && liveExp.payment_status !== 'paid') {
            const { error: updErr } = await supabaseAdmin
              .from('live_exports')
              .update({ payment_status: 'paid', regen_allowance: 6 })
              .eq('session_id', liveExp.session_id)
            if (updErr) throw updErr
            await supabaseAdmin.rpc('record_payment_event', {
              p_source_type: 'live_session',
              p_source_id: liveExp.session_id,
              p_amount_paise: confirmed.amountPaise,
              p_payment_id: orderId,
              p_payment_method: 'cashfree',
              p_note: 'Live export unlock via webhook',
            })
          }
        } else if (isLiveRegen) {
          const { data: liveExp, error: liveRegenErr } = await supabaseAdmin
            .from('live_exports')
            .select('session_id, payment_id')
            .eq('payment_id', orderId)
            .maybeSingle()
          if (liveRegenErr) throw liveRegenErr

          if (liveExp && !liveExp.payment_id.startsWith('processed_')) {
            const { error: grantErr } = await supabaseAdmin.rpc('grant_live_regen_allowance', {
              sess_id: liveExp.session_id,
              n: 6,
            })
            if (grantErr) throw grantErr
            const { error: markErr } = await supabaseAdmin
              .from('live_exports')
              .update({ payment_id: 'processed_' + orderId })
              .eq('session_id', liveExp.session_id)
            if (markErr) throw markErr
            await supabaseAdmin.rpc('record_payment_event', {
              p_source_type: 'live_session',
              p_source_id: liveExp.session_id,
              p_amount_paise: confirmed.amountPaise,
              p_payment_id: orderId,
              p_payment_method: 'cashfree',
              p_note: 'Live regen pack via webhook',
            })
          }
        } else if (isRegen) {
          // Project AI regeneration pack (reg_* orders) — previously unhandled in webhook.
          const { data: proj, error: regenLookupErr } = await supabaseAdmin
            .from('projects')
            .select('id, payment_id')
            .eq('payment_id', orderId)
            .maybeSingle()
          if (regenLookupErr) throw regenLookupErr

          if (proj && !proj.payment_id.startsWith('processed_')) {
            const { error: grantErr } = await supabaseAdmin.rpc('grant_regen_allowance', {
              proj_id: proj.id,
              n: 5,
            })
            if (grantErr) throw grantErr
            const { error: markErr } = await supabaseAdmin
              .from('projects')
              .update({ payment_id: 'processed_' + orderId })
              .eq('id', proj.id)
            if (markErr) throw markErr
            await supabaseAdmin.rpc('record_payment_event', {
              p_source_type: 'map',
              p_source_id: proj.id,
              p_amount_paise: confirmed.amountPaise,
              p_payment_id: orderId,
              p_payment_method: 'cashfree',
              p_note: 'Project regen pack via webhook',
            })
          }
        } else {
          // Standard Phase 1 map unlock (ord_* orders).
          const { data: proj, error: projLookupErr } = await supabaseAdmin
            .from('projects')
            .select('id, payment_status')
            .eq('payment_id', orderId)
            .maybeSingle()
          if (projLookupErr) throw projLookupErr

          if (proj && proj.payment_status !== 'paid') {
            const { error: updErr } = await supabaseAdmin
              .from('projects')
              .update({ payment_status: 'paid' })
              .eq('id', proj.id)
            if (updErr) throw updErr
            const { error: grantErr } = await supabaseAdmin.rpc('grant_regen_allowance', {
              proj_id: proj.id,
              n: 5,
            })
            if (grantErr) throw grantErr
            await supabaseAdmin.rpc('record_payment_event', {
              p_source_type: 'map',
              p_source_id: proj.id,
              p_amount_paise: confirmed.amountPaise,
              p_payment_id: orderId,
              p_payment_method: 'cashfree',
              p_note: 'Phase 1 map unlock via webhook',
            })
          }
        }
      } else if (payload?.type === 'PAYMENT_FAILED_WEBHOOK') {
        if (orderId.startsWith('don_')) {
          await supabaseAdmin
            .from('donations')
            .update({ payment_status: 'failed' })
            .eq('payment_id', orderId)
            .neq('payment_status', 'paid')
            .eq('is_paid', false)
        } else if (orderId.startsWith('p2_')) {
          await supabaseAdmin.rpc('mark_phase2_order_terminal', {
            p_order_id: orderId,
            p_status: 'failed',
          })
        }
      } else if (payload?.type === 'ORDER_EXPIRED_WEBHOOK' || payload?.type === 'PAYMENT_USER_DROPPED_WEBHOOK') {
        const terminalStatus = payload.type === 'ORDER_EXPIRED_WEBHOOK' ? 'expired' : 'abandoned'
        if (orderId.startsWith('don_')) {
          await supabaseAdmin
            .from('donations')
            .update({ payment_status: terminalStatus })
            .eq('payment_id', orderId)
            .neq('payment_status', 'paid')
            .eq('is_paid', false)
        } else if (orderId.startsWith('p2_')) {
          await supabaseAdmin.rpc('mark_phase2_order_terminal', {
            p_order_id: orderId,
            p_status: terminalStatus,
          })
        }
      }
    }

    return new Response('ok', { status: 200 })
  } catch (error) {
    console.error('Webhook Error:', error)
    return new Response('error', { status: 500 })
  }
})
