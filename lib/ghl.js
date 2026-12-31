// Sends leads, buyers and redemptions into GoHighLevel (GHL), one sub-account per city.
//
// Setup, per city (Vercel > Settings > Environment Variables):
//   GHL_TOKEN_DENVER, GHL_TOKEN_NASHVILLE, GHL_TOKEN_PHOENIX
//   = the Private Integration key from that city's GHL (Settings > Private Integrations).
// A city with no key is skipped quietly, so this can go live one city at a time.
//
// In each city's GHL this expects (created Nov 19, 2026 in Denver):
//   - a pipeline named "Buyers" with the stages listed in STAGE_ORDER below
//   - the contact fields in FIELD below (looked up by their field key, so the ids don't matter)
//
// Nothing here may ever break a checkout, a redemption or a coupon claim: every call is wrapped,
// failures are logged as 'ghl_error' events, and the caller carries on.
import { CITIES, EVENTS, SITE_URL, eventOf } from './config.js';
import { restaurantById, loadLineups } from './restaurants.js';
import { query, logEvent } from './db.js';

const API = 'https://services.leadconnectorhq.com';
const VERSION = '2021-07-28';

// Public sub-account ids (not secret)
export const GHL_LOCATIONS = {
  denver: 'gctapaTmJkPC2kmepKF4',
  nashville: 'uAUhsVtOHRE4OjStkzFi',
  phoenix: 'ErEDyfTjrbtK5y8IzSVT',
};

const PIPELINE_NAME = 'Buyers';

// Stage order: an automatic update only ever moves a card forward in this list.
const STAGE_ORDER = [
  'New Lead', 'Passport Offer Sent', 'Coupon Redeemed', 'Engaged', 'Started Checkout',
  'Purchased', 'Redeeming', 'Event Ended', 'Next Event Invite Sent', 'Interested',
];
// "Not Now" is a parking spot: any automatic move takes a card out of it.
// "Refunded" is left alone except by a new purchase.
// Opting out of texts/email is not a stage: GHL's Do Not Disturb + the Text Opt-In field hold it,
// so an opted-out contact who buys still moves to Purchased like anyone else.
const PARKED = 'Not Now';
const REFUNDED = 'Refunded';

// Contact fields, by GHL field key
const FIELD = {
  leadSource: 'contact.lead_source',
  freeCouponLink: 'contact.free_coupon_link',
  freeCouponRestaurant: 'contact.free_coupon_restaurant',
  passportLink: 'contact.passport_link',
  textOptIn: 'contact.text_optin',
  textOptInSource: 'contact.text_optin_source',
  eventsBought: 'contact.events_bought',
  lastPurchaseDate: 'contact.last_purchase_date',
  lastAmountPaid: 'contact.last_amount_paid',
  lastPromoCode: 'contact.last_promo_code',
  lastStripeOrderId: 'contact.last_stripe_order_id',
  refunded: 'contact.refunded',
  redemptionCount: 'contact.redemption_count',
  lastRestaurantRedeemed: 'contact.last_restaurant_redeemed',
  lastRedemptionDate: 'contact.last_redemption_date',
  redemptionLog: 'contact.redemption_log',
};

export function ghlEnabled(cityId) {
  return Boolean(GHL_LOCATIONS[cityId] && process.env[`GHL_TOKEN_${String(cityId).toUpperCase()}`]);
}

// GHL gets 8 seconds to answer by default (a visitor can be waiting on these calls).
// Sending a customer text gets longer: see SEND_TEXT_TIMEOUT_MS.
async function call(cityId, method, path, body, { timeoutMs = 8000 } = {}) {
  const token = process.env[`GHL_TOKEN_${String(cityId).toUpperCase()}`];
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Version: VERSION,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`GHL ${method} ${path.split('?')[0]} -> ${res.status}: ${JSON.stringify(json).slice(0, 300)}`);
  return json;
}

// Pipeline + stage ids and field ids, looked up once per warm function and reused
const setupCache = {};
async function setup(cityId) {
  if (setupCache[cityId]) return setupCache[cityId];
  const loc = GHL_LOCATIONS[cityId];
  const [pipes, fields] = await Promise.all([
    call(cityId, 'GET', `/opportunities/pipelines?locationId=${loc}`),
    call(cityId, 'GET', `/locations/${loc}/customFields`),
  ]);
  const pipeline = (pipes.pipelines || []).find((p) => p.name.trim().toLowerCase() === PIPELINE_NAME.toLowerCase());
  if (!pipeline) throw new Error(`No "${PIPELINE_NAME}" pipeline in GHL ${cityId}`);
  const stages = Object.fromEntries((pipeline.stages || []).map((s) => [s.name.trim(), s.id]));
  const fieldIds = Object.fromEntries((fields.customFields || []).map((f) => [f.fieldKey, f.id]));
  setupCache[cityId] = { loc, pipelineId: pipeline.id, stages, fieldIds };
  return setupCache[cityId];
}

function customFields(s, values) {
  return Object.entries(values)
    .filter(([k, v]) => v !== undefined && v !== null && s.fieldIds[FIELD[k]])
    .map(([k, v]) => ({ id: s.fieldIds[FIELD[k]], key: FIELD[k].replace('contact.', ''), fieldValue: v }));
}

function splitName(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  return { firstName: parts[0] || undefined, lastName: parts.slice(1).join(' ') || undefined };
}

// US numbers to +1XXXXXXXXXX so GHL matches the same person across forms
export function normalizePhone(p) {
  const d = String(p || '').replace(/\D/g, '');
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d.startsWith('1')) return `+${d}`;
  return d ? `+${d}` : null;
}

async function upsertContact(cityId, s, { name, email, phone, source, fields }) {
  const body = {
    locationId: s.loc,
    ...splitName(name),
    email: email || undefined,
    phone: normalizePhone(phone) || undefined,
    source: source || 'getbitebook.com',
    customFields: customFields(s, fields || {}),
  };
  if (!body.email && !body.phone) throw new Error('No email or phone to match on');
  const r = await call(cityId, 'POST', '/contacts/upsert', body);
  return r.contact?.id;
}

async function addTags(cityId, contactId, tags) {
  const list = [...new Set(tags.filter(Boolean))];
  if (list.length) await call(cityId, 'POST', `/contacts/${contactId}/tags`, { tags: list });
}

async function removeTags(cityId, contactId, tags) {
  if (tags.length) await call(cityId, 'DELETE', `/contacts/${contactId}/tags`, { tags });
}

// Put the contact's card in `stageName`, but only move forward (see STAGE_ORDER notes above)
async function moveCard(cityId, s, contactId, stageName, { name, value, force = false } = {}) {
  const stageId = s.stages[stageName];
  if (!stageId) throw new Error(`No "${stageName}" stage in GHL ${cityId} ${PIPELINE_NAME}`);
  const found = await call(cityId, 'GET',
    `/opportunities/search?location_id=${s.loc}&pipeline_id=${s.pipelineId}&contact_id=${contactId}&limit=1`);
  const current = (found.opportunities || [])[0];
  if (current) {
    const currentName = Object.keys(s.stages).find((n) => s.stages[n] === current.pipelineStageId) || '';
    if (currentName === REFUNDED && stageName !== 'Purchased') return 'refunded';
    const from = STAGE_ORDER.indexOf(currentName);
    const to = STAGE_ORDER.indexOf(stageName);
    if (!force && currentName !== PARKED && currentName !== REFUNDED && from >= to) return 'kept';
  }
  await call(cityId, 'POST', '/opportunities/upsert', {
    locationId: s.loc,
    pipelineId: s.pipelineId,
    contactId,
    ...(current ? { id: current.id } : { name: name || 'BiteBook contact' }),
    pipelineStageId: stageId,
    status: 'open',
    ...(value !== undefined ? { monetaryValue: value } : {}),
  });
  return 'moved';
}

// The last GHL error per kind, so reports can say why something failed (safely() itself returns a bare 'error')
const lastErrors = {};
export const lastGhlError = (kind) => lastErrors[kind] || '';

async function safely(kind, cityId, detail, fn) {
  if (!ghlEnabled(cityId)) return 'skipped';
  try {
    const s = await setup(cityId);
    const r = await fn(s);
    await logEvent('ghl_sync', { kind, city: cityId, ...detail, result: r || 'ok' });
    return r || 'ok';
  } catch (e) {
    console.error('GHL', kind, e);
    lastErrors[kind] = String(e.message || e).slice(0, 200);
    await logEvent('ghl_error', { kind, city: cityId, ...detail, error: String(e.message || e).slice(0, 400) });
    return 'error';
  }
}

// e.g. "bought: wing month 2026" (the year the event starts). New events get their tag automatically.
export const eventTag = (ev) => `bought: ${ev.name.toLowerCase()} ${ev.startDate.slice(0, 4)}`;
const dateOnly = (d) => new Date(d).toISOString().slice(0, 10);

// Everything the site knows about this person's purchases and redemptions, from the database
async function historyFor(email) {
  await loadLineups(); // wheel + coupons from the backend sheet (lib/restaurants.js)
  if (!email) return { events: [], redemptions: [] };
  const events = await query(
    `SELECT DISTINCT COALESCE(p.event, 'burger') AS event FROM passports p
     WHERE lower(p.email) = lower($1) AND COALESCE(p.source, '') <> 'free' AND to_jsonb(p)->>'voided_at' IS NULL`, [email]).catch(() => []);
  const redemptions = await query(
    `SELECT c.restaurant_id, c.redeemed_at FROM coupons c JOIN passports p ON p.id = c.passport_id
     WHERE lower(p.email) = lower($1) AND c.redeemed_at IS NOT NULL ORDER BY c.redeemed_at`, [email]).catch(() => []);
  return { events: events.map((r) => r.event), redemptions };
}

function redemptionFields(redemptions, cityId) {
  if (!redemptions.length) return {};
  const last = redemptions[redemptions.length - 1];
  const fmt = (d) => new Intl.DateTimeFormat('en-US', { timeZone: CITIES[cityId].tz, month: 'short', day: 'numeric' }).format(new Date(d));
  return {
    redemptionCount: redemptions.length,
    lastRestaurantRedeemed: restaurantById(last.restaurant_id)?.name || last.restaurant_id,
    lastRedemptionDate: dateOnly(last.redeemed_at),
    redemptionLog: redemptions.map((r) => `${fmt(r.redeemed_at)} - ${restaurantById(r.restaurant_id)?.name || r.restaurant_id}`).join('\n'),
  };
}

// 1) Free coupon claimed on the spinner page -> New Lead
export function syncFreeCoupon({ cityId, name, email, phone, textOptIn, passportId, restaurant, ev, retest = false, source = '' }) {
  return safely('free_coupon', cityId, { passport: passportId }, async (s) => {
    const contactId = await upsertContact(cityId, s, {
      name, email, phone, source: 'BiteBook spinner',
      fields: {
        leadSource: 'free coupon',
        freeCouponLink: `${SITE_URL}/book/${passportId}`,
        freeCouponRestaurant: restaurant.name,
        ...(textOptIn ? { textOptIn: 'yes', textOptInSource: 'coupon form' } : {}),
      },
    });
    // Test numbers (SPIN_TEST_PHONES): clear the coupon tags first, so re-adding them fires the GHL workflows again
    if (retest) await removeTags(cityId, contactId, ['lead: free coupon', 'text opt-in: yes', 'text opt-in asked']);
    // 'text opt-in: yes' now means "OK to text" (opt-out policy). Added first: the GHL free-coupon
    // workflow fires on 'lead: free coupon' and branches on it, so it must already be on the contact.
    if (textOptIn) await addTags(cityId, contactId, ['text opt-in: yes']);
    // Which ad brought them in (from the ad's link: "fb|a<ad id>|c<campaign id>"), so leads and sales can be traced per ad
    const src = String(source || '');
    const adId = (src.match(/\|a(\d+)/) || [])[1];
    const site = src.split('|')[0];
    await addTags(cityId, contactId, ['lead', 'lead: free coupon', site ? `src: ${site}` : null, adId ? `ad: ${adId}` : null]);
    return moveCard(cityId, s, contactId, 'New Lead', { name: `${name || email} (${ev.name} free coupon)` });
  });
}

// 2) Purchase (Stripe) -> Purchased
export function syncPurchase({ cityId, ev, name, email, phone, orderId, amountCents, promoCode, textOptIn, passports, isTest, extraTags = [] }) {
  return safely('purchase', cityId, { order: orderId }, async (s) => {
    const h = await historyFor(email);
    const events = [...new Set([...h.events, ev.id])].map((id) => EVENTS[id]?.name || id);
    const contactId = await upsertContact(cityId, s, {
      name, email, phone, source: 'BiteBook checkout',
      fields: {
        eventsBought: events.join(', '),
        lastPurchaseDate: dateOnly(Date.now()),
        lastAmountPaid: Number(amountCents || 0) / 100,
        lastPromoCode: promoCode || '',
        lastStripeOrderId: orderId,
        refunded: 'no',
        passportLink: passports?.[0] ? `${SITE_URL}/book/${passports[0].id}` : undefined,
        ...(textOptIn ? { textOptIn: 'yes', textOptInSource: 'checkout' } : {}),
        ...redemptionFields(h.redemptions, cityId),
      },
    });
    await addTags(cityId, contactId, [
      'customer', eventTag(ev), promoCode ? `code: ${promoCode.toLowerCase()}` : null,
      h.events.some((e) => e !== ev.id) ? 'repeat buyer' : null,
      textOptIn ? 'text opt-in: yes' : null, isTest ? 'test' : null,
      // e.g. Instagram DM buyers: 'diner', 'src: ig-dm', 'dm-list: follower', 'dm-code: nf1k7p2x'
      ...extraTags,
    ]);
    await removeTags(cityId, contactId, ['checkout abandoned']).catch(() => {});
    return moveCard(cityId, s, contactId, 'Purchased', {
      name: `${name || email} (${ev.name})`, value: Number(amountCents || 0) / 100, force: true,
    });
  });
}

// 3) Checkout started but not paid (Stripe expired the session) -> Started Checkout
export function syncAbandoned({ cityId, ev, name, email, phone, textOptIn }) {
  return safely('abandoned', cityId, { event: ev.id }, async (s) => {
    const contactId = await upsertContact(cityId, s, {
      name, email, phone, source: 'BiteBook checkout',
      fields: { ...(textOptIn ? { textOptIn: 'yes', textOptInSource: 'checkout' } : {}) },
    });
    await addTags(cityId, contactId, ['lead', 'checkout abandoned', textOptIn ? 'text opt-in: yes' : null]);
    return moveCard(cityId, s, contactId, 'Started Checkout', { name: `${name || email} (${ev.name} checkout)` });
  });
}

// 4) A coupon was redeemed (restaurant tapped Redeem) -> Coupon Redeemed (free coupon) or Redeeming (bought book)
//    The "new redemption" tag is removed and re-added so the feedback workflow fires every time.
export function syncRedemption({ passport, restaurantId }) {
  const cityId = passport.city;
  return safely('redemption', cityId, { passport: passport.id, restaurant: restaurantId }, async (s) => {
    const h = await historyFor(passport.email);
    const free = passport.source === 'free';
    const contactId = await upsertContact(cityId, s, {
      name: passport.name, email: passport.email, phone: passport.phone,
      fields: redemptionFields(h.redemptions, cityId),
    });
    await removeTags(cityId, contactId, ['new redemption']).catch(() => {});
    // New follow-up flow on (NURTURE_V2_FROM set): spin leads get the site's "How was it?" text instead of GHL's
    // feedback workflow, so they don't get the "new redemption" tag (buyers still do)
    const siteTexts = free && Number.isFinite(Date.parse(process.env.NURTURE_V2_FROM || ''));
    await addTags(cityId, contactId, [siteTexts ? null : 'new redemption', free ? 'free coupon redeemed' : null]);
    const ev = eventOf(passport);
    return moveCard(cityId, s, contactId, free ? 'Coupon Redeemed' : 'Redeeming', { name: `${passport.name || passport.email} (${ev.name})` });
  });
}

// 5) "Email me new restaurants" sign-up on a sales page -> New Lead (email only)
export function syncSignup({ cityId, ev, email }) {
  return safely('signup', cityId, { event: ev.id }, async (s) => {
    const contactId = await upsertContact(cityId, s, { email, source: 'BiteBook website signup', fields: { leadSource: 'website signup' } });
    await addTags(cityId, contactId, ['lead', 'lead: website signup']);
    return moveCard(cityId, s, contactId, 'New Lead', { name: `${email} (${ev.name} signup)` });
  });
}

// Each city's customer text line (the original GHL number; the newer numbers are the restaurant lines).
export const CUSTOMER_LINES = {
  denver: '+19832772002',
  nashville: '+16292768078',
  phoenix: '+16233236259',
};

// How long the site waits for GHL to answer when it sends a customer text. If we give up while GHL is still
// working, the text may go out anyway but gets recorded as failed, and the next daily run sends it again
// (a double text). 15 seconds instead of the usual 8 makes that much rarer. Nobody waits on this call:
// follow-up texts go from the daily run, and the coupon text goes after the visitor's page has answered.
// Kept at 15 (not more) so the coupon text still fits the spin page's 30-second limit.
const SEND_TEXT_TIMEOUT_MS = 15000;

// Text one customer from their city's customer line. Finds (or creates) the GHL contact by phone/email first,
// so the text shows up in that contact's GHL conversation. GHL refuses contacts who replied STOP (Do Not Disturb).
// Returns 'sent', 'skipped' or 'error' (never throws).
// attachments: an image URL (or a list of them) to send as a picture text (MMS), e.g. the coupon text's photo
// ref: what the text is about (a coupon id), saved with GHL's message id in sms_log so the delivery check
// (lib/nurture.js checkDeliveries) can see later whether the carrier delivered it.
export function sendCustomerSms({ cityId, name, email, phone, message, attachments = null, kind = 'sms', ref = null }) {
  return safely(kind, cityId, { phone: String(phone || '').slice(-4) }, async (s) => {
    let contactId;
    try {
      contactId = await upsertContact(cityId, s, { name, email, phone, source: 'BiteBook spinner' });
    } catch (e) {
      // A typo'd email (e.g. "jess@gmail") makes GHL reject the whole contact: match on the phone alone instead
      if (!/email must be an email/i.test(String(e.message))) throw e;
      contactId = await upsertContact(cityId, s, { name, phone, source: 'BiteBook spinner' });
    }
    if (!contactId) throw new Error('No GHL contact for this phone');
    // Pictures are off (Dec 13, 2026): carriers blocked about 1 in 3 picture texts (error 30007) vs almost none
    // of the same texts without one. Every customer text goes as plain SMS; set SMS_PICTURES=1 to turn them back on.
    const media = process.env.SMS_PICTURES === '1' ? [].concat(attachments || []).filter(Boolean) : [];
    try {
      const sent = await call(cityId, 'POST', '/conversations/messages', {
        type: 'SMS', contactId, message, fromNumber: CUSTOMER_LINES[cityId], ...(media.length ? { attachments: media } : {}),
      }, { timeoutMs: SEND_TEXT_TIMEOUT_MS });
      const messageId = sent?.messageId || sent?.message?.id || sent?.id;
      if (messageId) await logSms({ messageId, cityId, phone, kind, ref }).catch(() => {});
    } catch (e) {
      // They texted STOP (or GHL has them on Do Not Disturb): not a failure, and never retried
      if (/DND is active|has unsubscribed/i.test(String(e.message))) return 'skipped_dnd';
      throw e;
    }
    return 'sent';
  });
}

// Each city's restaurant text line (the newer GHL number in each sub-account; Will answers these in GHL).
export const RESTAURANT_LINES = {
  denver: '+19705368637',
  nashville: '+16292630555',
  phoenix: '+19283961720',
};

// Text one restaurant contact from their city's restaurant line (lib/confirm.js: "your deal is confirmed").
// One-to-one, so no "BiteBook:" opener and no STOP line (Will, Dec 2). Replies land in #restaurant-texts.
// Returns 'sent', 'skipped' (no GHL key for the city), 'skipped_dnd' or 'error' (never throws).
// On 'error' the text may still have gone out (GHL can answer late), so callers must not send it again.
export function sendRestaurantSms({ cityId, name, email, phone, message, kind = 'restaurant_sms' }) {
  return safely(kind, cityId, { phone: String(phone || '').slice(-4) }, async (s) => {
    if (!RESTAURANT_LINES[cityId]) throw new Error(`No restaurant line for ${cityId}`);
    let contactId;
    try {
      contactId = await upsertContact(cityId, s, { name, email, phone, source: 'BiteBook restaurant sign-up' });
    } catch (e) {
      if (!/email must be an email/i.test(String(e.message))) throw e;
      contactId = await upsertContact(cityId, s, { name, phone, source: 'BiteBook restaurant sign-up' });
    }
    if (!contactId) throw new Error('No GHL contact for this phone');
    try {
      await call(cityId, 'POST', '/conversations/messages', { type: 'SMS', contactId, message, fromNumber: RESTAURANT_LINES[cityId] },
        { timeoutMs: SEND_TEXT_TIMEOUT_MS });
    } catch (e) {
      if (/DND is active|has unsubscribed/i.test(String(e.message))) return 'skipped_dnd';
      throw e;
    }
    return 'sent';
  });
}

// They opted out by text: SMS Do Not Disturb on for their GHL contact (found by phone if the reply didn't say which).
// on = false: they texted START, Do Not Disturb off again.
export function setSmsDnd({ cityId, contactId, phone, on = true }) {
  return safely(on ? 'sms_dnd' : 'sms_dnd_off', cityId, { phone: String(phone || '').slice(-4) }, async (s) => {
    const id = contactId || await upsertContact(cityId, s, { phone, source: 'BiteBook spinner' });
    if (!id) throw new Error('No GHL contact for this phone');
    // GHL's contact update rejects dndSettings (422 "property sms should not exist", Dec 17), so only the
    // overall Do Not Disturb switch is sent. Our customer emails go through Resend, not GHL, so this doesn't stop them.
    await call(cityId, 'PUT', `/contacts/${id}`, { dnd: !!on });
    return on ? 'dnd_on' : 'dnd_off';
  });
}

// Every customer text GHL accepted, with its GHL message id. GHL says "sent" right away; whether the carrier
// delivered it (or blocked it: error 30007) only shows up later, so checkDeliveries reads it back.
let smsLogReady = false;
async function logSms({ messageId, cityId, phone, kind, ref }) {
  if (!smsLogReady) {
    await query(`CREATE TABLE IF NOT EXISTS sms_log (message_id text PRIMARY KEY, city text, phone10 text, kind text, ref text,
      sent_at timestamptz NOT NULL DEFAULT now(), status text, error text, checked_at timestamptz)`);
    smsLogReady = true;
  }
  await query('INSERT INTO sms_log (message_id, city, phone10, kind, ref) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING',
    [messageId, cityId, String(phone || '').replace(/\D/g, '').slice(-10), kind, ref]);
}
// One text's delivery result from GHL: { status: 'delivered' | 'undelivered' | 'failed' | 'sent' | ..., error }
export async function messageStatus(cityId, messageId) {
  const r = await call(cityId, 'GET', `/conversations/messages/${encodeURIComponent(messageId)}`);
  const m = r?.message || r || {};
  return { status: String(m.status || ''), error: String(m.error || m.meta?.error || '') };
}

// True if GHL has this contact on any pipeline other than the customer one (e.g. "Wing Month 2026", the
// restaurant outreach board): a restaurant. Used to keep restaurant texts out of #customer-replies.
export async function isRestaurantContact(cityId, contactId) {
  if (!contactId || !ghlEnabled(cityId)) return false;
  try {
    const s = await setup(cityId);
    const r = await call(cityId, 'GET', `/opportunities/search?location_id=${s.loc}&contact_id=${encodeURIComponent(contactId)}&limit=20`);
    return (r.opportunities || []).some((o) => o.pipelineId && o.pipelineId !== s.pipelineId);
  } catch { return false; }
}

// Which of the city's numbers a contact's latest text came in on: 'customer' (the customer line),
// 'restaurant' (any other GHL number in the city = a restaurant line) or '' (can't tell).
// GHL's "customer replied" workflow fires for both lines and doesn't say which, so this reads the
// contact's conversation (same field the unanswered check uses). Tries twice, since GHL's search can lag
// a brand-new message by a moment.
export async function textedLine(cityId, contactId) {
  if (!contactId || !ghlEnabled(cityId)) return '';
  const line = String(CUSTOMER_LINES[cityId] || '').replace(/\D/g, '').slice(-10);
  if (!line) return '';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const loc = GHL_LOCATIONS[cityId];
      const r = await call(cityId, 'GET', `/conversations/search?locationId=${loc}&contactId=${encodeURIComponent(contactId)}&sortBy=last_message_date&sort=desc&limit=10`);
      const sms = (r.conversations || []).filter((c) => c.lastMessageType === 'TYPE_SMS' && c.lastMessageDirection !== 'outbound')
        .sort((a, b) => Number(b.lastMessageDate || 0) - Number(a.lastMessageDate || 0))[0];
      const to = String(sms?.lastChannelAccount?.[0]?.value || '').replace(/\D/g, '').slice(-10);
      if (to) return to === line ? 'customer' : 'restaurant';
    } catch { /* fall through to retry / unknown */ }
    if (attempt === 0) await new Promise((ok) => setTimeout(ok, 2000));
  }
  return '';
}

// Conversations in a city where the customer spoke last (newest first), plus what's needed to filter them
export async function inboundConversations(cityId, limit = 100) {
  if (!ghlEnabled(cityId)) return null;
  const s = await setup(cityId);
  const r = await call(cityId, 'GET', `/conversations/search?locationId=${s.loc}&lastMessageDirection=inbound&sortBy=last_message_date&sort=desc&limit=${limit}`);
  return { loc: s.loc, buyersPipelineId: s.pipelineId, conversations: r.conversations || [] };
}

// The newest Instagram/Facebook comment GHL logged for a contact: { body, postUrl, platform } or null.
// GHL's comment workflows don't pass the comment text, but GHL does save the comment as a message
// (TYPE_INSTAGRAM_COMMENT / TYPE_FACEBOOK_COMMENT) on the contact's conversation. A brand-new conversation
// can take a few seconds to show up in search, so this retries, but stops after ~15 s (the route's limit is 30 s).
export async function latestCommentForContact(cityId, contactId, { tries = 4, waitMs = 3000, budgetMs = 15000 } = {}) {
  if (!ghlEnabled(cityId) || !contactId) return null;
  const loc = GHL_LOCATIONS[cityId];
  const start = Date.now();
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise((r) => setTimeout(r, waitMs));
    if (Date.now() - start > budgetMs) break;
    const r = await call(cityId, 'GET', `/conversations/search?locationId=${loc}&contactId=${encodeURIComponent(contactId)}`).catch(() => null);
    for (const conv of r?.conversations || []) {
      const msgs = await conversationMessages(cityId, conv.id).catch(() => []);
      const c = msgs
        .filter((m) => /COMMENT/.test(String(m.messageType || '')) && m.direction === 'inbound' && String(m.body || '').trim())
        .sort((a, b) => new Date(b.dateAdded) - new Date(a.dateAdded))[0];
      // Only a recent one (last 2 hours), so an old comment is never shown as the new one
      if (c && Date.now() - new Date(c.dateAdded).getTime() < 2 * 3600000) {
        return {
          body: String(c.body).trim(),
          postUrl: c.meta?.ig?.postUrl || c.meta?.fb?.postUrl || c.meta?.postUrl || '',
          platform: /FACEBOOK/.test(c.messageType) ? 'facebook' : 'instagram',
        };
      }
    }
  }
  return null;
}

// Up to 100 messages of a conversation (newest first, as GHL returns them)
export async function conversationMessages(cityId, conversationId) {
  if (!ghlEnabled(cityId)) return [];
  const r = await call(cityId, 'GET', `/conversations/${encodeURIComponent(conversationId)}/messages?limit=100`);
  return r.messages?.messages || r.messages || [];
}
