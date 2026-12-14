// Stripe API helpers (plain fetch, no extra packages). Needs STRIPE_SECRET_KEY.
// Webhooks are verified with STRIPE_WEBHOOK_SECRET.
import { createHmac, timingSafeEqual } from 'node:crypto';

const BASE = 'https://api.stripe.com/v1';

// Turn { a: { b: [ { c: 1 } ] } } into Stripe's form encoding: a[b][0][c]=1
function encode(obj, prefix = '', out = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((item, i) => (typeof item === 'object' ? encode(item, `${key}[${i}]`, out) : out.push([`${key}[${i}]`, String(item)])));
    else if (typeof v === 'object') encode(v, key, out);
    else out.push([key, String(v)]);
  }
  return out;
}

async function stripe(path, { method = 'GET', body, query, idempotencyKey } = {}) {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error('STRIPE_SECRET_KEY is not set');
  const qs = query ? '?' + new URLSearchParams(encode(query)).toString() : '';
  const headers = { Authorization: `Bearer ${key}` };
  if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  const res = await fetch(BASE + path + qs, {
    method, headers, body: body ? new URLSearchParams(encode(body)).toString() : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Stripe ${method} ${path} failed (${res.status}): ${json?.error?.message || JSON.stringify(json).slice(0, 300)}`);
  return json;
}

export const isTestKey = () => String(process.env.STRIPE_SECRET_KEY || '').startsWith('sk_test_');

export const createCheckoutSession = (params) => stripe('/checkout/sessions', { method: 'POST', body: params });
export const getCheckoutSession = (id) =>
  stripe(`/checkout/sessions/${encodeURIComponent(id)}`, { query: { expand: ['total_details.breakdown', 'payment_intent.latest_charge'] } });
export const listCharges = (query) => stripe('/charges', { query });
// A promotion code by its exact code, active or used up (one-use codes turn inactive once used). Returns it, or null.
export async function promotionCodeByCode(code) {
  const v = String(code || '').trim();
  if (!v) return null;
  return (await stripe('/promotion_codes', { query: { code: v, limit: 1 } }))?.data?.[0] || null;
}
// Create a promotion code on an existing coupon (e.g. a one-use free-book code for one lead)
export const createPromotionCode = ({ code, coupon, maxRedemptions = 1, expiresAt, metadata = {}, idempotencyKey }) =>
  stripe('/promotion_codes', {
    method: 'POST', idempotencyKey,
    body: { code, promotion: { type: 'coupon', coupon }, max_redemptions: maxRedemptions, ...(expiresAt ? { expires_at: expiresAt } : {}), metadata },
  });
// A coupon by id, or null if there isn't one
export async function couponById(id) {
  try { return await stripe(`/coupons/${encodeURIComponent(id)}`); } catch (e) { if (/\(404\)/.test(String(e.message))) return null; throw e; }
}
export const createCoupon = ({ id, name, percentOff, metadata = {} }) =>
  stripe('/coupons', { method: 'POST', idempotencyKey: `coupon-${id}`, body: { id, name, percent_off: percentOff, duration: 'once', metadata } });
export const getPaymentIntent = (id) => stripe(`/payment_intents/${encodeURIComponent(id)}`);
export const createRefund = ({ paymentIntent, amount, reason, idempotencyKey }) =>
  stripe('/refunds', { method: 'POST', body: { payment_intent: paymentIntent, amount, metadata: { reason } }, idempotencyKey });

// The promo code a buyer typed, if any (needs the session fetched with total_details.breakdown expanded)
export async function promoCodeFor(session) {
  const d = session?.total_details?.breakdown?.discounts?.[0]?.discount;
  const pc = d?.promotion_code;
  if (!pc) return null;
  if (typeof pc === 'object') return pc.code || pc.id;
  try { return (await stripe(`/promotion_codes/${encodeURIComponent(pc)}`)).code || pc; } catch { return pc; }
}

// Verify the Stripe-Signature header on a webhook (rejects anything older than 5 minutes)
export function verifyWebhook(rawBody, header, secret = process.env.STRIPE_WEBHOOK_SECRET, toleranceSec = 300) {
  if (!secret) throw new Error('STRIPE_WEBHOOK_SECRET is not set');
  const parts = Object.fromEntries(String(header || '').split(',').map((kv) => kv.split('=')).filter((a) => a.length === 2).map(([k, v]) => [k.trim(), v]));
  const sigs = String(header || '').split(',').filter((kv) => kv.trim().startsWith('v1=')).map((kv) => kv.trim().slice(3));
  const t = Number(parts.t);
  if (!t || !sigs.length) return false;
  if (Math.abs(Date.now() / 1000 - t) > toleranceSec) return false;
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return sigs.some((s) => s.length === expected.length && timingSafeEqual(Buffer.from(s), Buffer.from(expected)));
}

// Look up an active promotion code by what the buyer typed (case-insensitive). Returns its id, or null.
export async function findPromotionCode(code) {
  const c = String(code || '').trim();
  if (!c || !/^[A-Za-z0-9-]{2,40}$/.test(c)) return null;
  let pc = null;
  for (const v of [...new Set([c.toUpperCase(), c])]) {
    pc = (await stripe('/promotion_codes', { query: { code: v, active: 'true', limit: 1 } }))?.data?.[0];
    if (pc) break;
  }
  if (!pc) return null;
  if (pc.expires_at && pc.expires_at * 1000 < Date.now()) return null;
  if (pc.max_redemptions && pc.times_redeemed >= pc.max_redemptions) return null;
  return pc.id;
}

// Same lookup, plus what the code takes off: { id, amountOff (cents) | null, percentOff | null }.
// Newer Stripe API versions only give the coupon id on the promotion code, so the coupon is fetched.
export async function promotionCodeDetails(code) {
  const id = await findPromotionCode(code);
  if (!id) return null;
  const pc = await stripe(`/promotion_codes/${encodeURIComponent(id)}`);
  let coupon = pc?.coupon || pc?.promotion?.coupon || null;
  if (typeof coupon === 'string') coupon = await stripe(`/coupons/${encodeURIComponent(coupon)}`);
  return { id, amountOff: coupon?.amount_off ?? null, percentOff: coupon?.percent_off ?? null };
}

export const getSessionLineItems = (id) =>
  stripe(`/checkout/sessions/${encodeURIComponent(id)}/line_items`, { query: { limit: 20 } });
