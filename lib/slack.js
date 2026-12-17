// Slack alerts for leads and purchases. Each channel has its own incoming-webhook URL in Vercel:
//   SLACK_LEADS_WEBHOOK      -> leads channel     (spin-wheel coupon claims + "tell me when" email sign-ups)
//   SLACK_PURCHASES_WEBHOOK  -> purchases channel (every paid passport)
//   SLACK_ALERTS_WEBHOOK     -> #site-alerts      (something on the site needs fixing, e.g. the sheet feed is down)
//   SLACK_REPLIES_WEBHOOK    -> customer replies (texts back to a customer line that need a person; falls back to
//                               the leads channel until it's set)
//   SLACK_FEEDBACK_WEBHOOK   -> #lead-feedback   (every reply to the lead feedback text: picks, follow-up answers,
//                               written replies)
//   SLACK_RESTAURANTS_WEBHOOK -> #restaurants    (every restaurant sign-up / "save your spot" form)
//   SLACK_RESTAURANT_TEXTS_WEBHOOK -> #restaurant-texts (every text to a city's restaurant line; never #customer-replies)
//   SLACK_REDEMPTIONS_WEBHOOK -> #redemptions  (every coupon a restaurant redeems, with that person's count this event)
// Each message says where it came from. No URL set = no post. If a post fails, the site carries on as normal.
import { logEvent } from './db.js';

export async function post(envName, text) {
  const url = process.env[envName];
  if (!url) return 'off';
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return 'sent';
  } catch (e) {
    try { await logEvent('slack_error', { channel: envName, error: String(e.message || e) }); } catch {}
    return 'failed';
  }
}

const last4 = (phone) => (phone ? `•••${String(phone).replace(/\D/g, '').slice(-4)}` : 'no phone');
const money = (cents) => `$${(Number(cents || 0) / 100).toFixed(2).replace(/\.00$/, '')}`;
// Traffic tag from the link (?src= or ?utm_source=), e.g. "fb-ad", "ig", "dm"
const via = (source) => {
  if (!source) return '';
  const [site, ...rest] = String(source).split('|');
  const ad = rest.find((x) => x.startsWith('a'));
  return ` (via ${site || 'link'}${ad ? ` · ad ${ad.slice(1)}` : ''})`;
};

// Every lead, whatever brought it in. `from` says which part of the site it came from.
export function slackLead({ from, name, phone, email, textOk, city, restaurant, source, test = false }) {
  const t = test ? ' _(test)_' : '';
  const who = name ? `${name} (${last4(phone)})` : (email || 'Someone');
  const what = restaurant ? ` won *${restaurant.name}*` : ' signed up';
  return post('SLACK_LEADS_WEBHOOK',
    `:dart: *New lead – ${city.name}*${t}\n${who}${what}` +
    `\nFrom: ${from}${via(source)}${textOk === undefined ? '' : ` · texts OK: ${textOk ? 'yes' : 'no'}`}`);
}

// Every restaurant sign-up form (the same submissions that email Carol). Repeats are already filtered out.
export function slackRestaurantSignup(v, { spot }) {
  const contact = [v.primaryName, v.primaryPhone, v.primaryEmail].filter(Boolean).join(' · ');
  const lines = [
    `:fork_and_knife: *${spot ? 'Spot reserved' : 'New restaurant sign-up'}${v.location ? ` – ${v.location}` : ''}*`,
    `*${v.restaurantName}*${v.event ? ` · ${v.event}` : ''}`,
    contact ? `Contact: ${contact}${v.primaryMethod ? ` (best way: ${v.primaryMethod})` : ''}` : '',
    v.couponDetails ? `Deal / notes: ${v.couponDetails.slice(0, 300)}` : '',
    v.instagram ? `Instagram: ${v.instagram}` : '',
    v.googleMapsUrl ? `<${v.googleMapsUrl}|Google Maps>` : (v.address ? `Address: ${v.address}` : ''),
  ];
  return post('SLACK_RESTAURANTS_WEBHOOK', lines.filter(Boolean).join('\n'));
}

// Every paid passport, whatever page it was bought from.
export function slackPurchase({ name, city, quantity, amountCents, promoCode, fromSpin, source, isTest }) {
  const t = isTest ? ' _(Stripe test mode)_' : '';
  const books = quantity > 1 ? `${quantity} passports` : '1 passport';
  return post('SLACK_PURCHASES_WEBHOOK',
    `:moneybag: *New purchase – ${city.name}*${t}\n${name || 'Someone'} bought ${books} for *${money(amountCents)}*` +
    `\nFrom: ${fromSpin ? 'Spin wheel offer' : 'Website checkout'}${via(source)}${promoCode && !fromSpin ? ` · code ${promoCode}` : ''}`);
}

// Site problems. Each kind of alert posts at most once an hour (per server instance).
// Repeats in that hour are counted and mentioned in the next alert of the same kind.
const lastAlert = {};
const skipped = {};
export function slackAlert(kind, text) {
  const now = Date.now();
  if (lastAlert[kind] && now - lastAlert[kind] < 60 * 60 * 1000) { skipped[kind] = (skipped[kind] || 0) + 1; return Promise.resolve('throttled'); }
  lastAlert[kind] = now;
  const more = skipped[kind] ? `\n_(+${skipped[kind]} more of these since the last alert)_` : '';
  skipped[kind] = 0;
  return post('SLACK_ALERTS_WEBHOOK', `:rotating_light: *Site alert*\n${text}${more}`);
}

// Plain-English names for the error events the site logs (lib/db.js logEvent sends every *_error / *_failed here)
const WHAT = {
  db_error: 'The database is not responding. Sales, coupons and sign-ups may be failing.',
  checkout_error: 'Checkout failed to open for a customer (Stripe).',
  stripe_webhook_error: 'A Stripe payment came in but the site could not finish the order. Stripe will retry; check the order in the dashboard.',
  stripe_bad_metadata: 'A Stripe payment came in without its event/city info, so no passport was made. Check it in Stripe.',
  stripe_email_failed: 'A buyer paid but their confirmation/passport email failed to send.',
  email_failed: 'An email to a customer failed to send.',
  free_coupon_error: 'The spin wheel failed for a visitor (spin or claim).',
  ghl_error: 'Sending a contact to GoHighLevel failed (the sale/coupon itself still went through).',
  nurture_backlog_failed: 'More follow-ups were due today than the noon run and both catch-up runs could send. The rest go out tomorrow (a day late). Time to add another run or split by city.',
  meta_capi_failed: 'Sending a purchase to Meta (Conversions API) failed. Ad reporting may be missing a sale.',
  webhook_error: 'A Square payment notice failed to process. Square will retry.',
  nightly_error: 'The nightly job (passport emails/reminders) failed.',
  checkout_reminder_failed: 'An abandoned-checkout reminder email failed to send.',
  restaurant_welcome_error: 'A restaurant welcome email failed to send.',
  signup_notify_error: 'A restaurant sign-up notification failed.',
  held_order_alert_failed: 'The held-order alert email failed to send.',
  unknown_items: 'A Square order had items the site did not recognize.',
  page_error: 'A page on the website crashed for a visitor.',
  passport_page_error: 'A passport PDF failed to load for a customer.',
  coupon_page_error: 'A coupon page failed to load for a customer.',
};

export function alertForEvent(kind, detail) {
  const what = WHAT[kind] || `Something failed on the site (${kind}).`;
  const d = detail && typeof detail === 'object'
    ? Object.entries(detail).filter(([k]) => !/email|phone|name/i.test(k)).map(([k, v]) => `${k}: ${String(typeof v === 'object' ? JSON.stringify(v) : v).slice(0, 160)}`).join(' · ')
    : '';
  return slackAlert(kind, `${what}${d ? `\n\`${d.slice(0, 400)}\`` : ''}`);
}
export function slackAlertCleared(kind, text) {
  if (!lastAlert[kind]) return Promise.resolve('none');
  delete lastAlert[kind];
  return post('SLACK_ALERTS_WEBHOOK', `:white_check_mark: *Fixed*\n${text}`);
}

// A customer texted the customer line and nothing automatic answered: Sam or Will replies by hand in GHL
const GHL_LOC = { denver: 'gctapaTmJkPC2kmepKF4', nashville: 'uAUhsVtOHRE4OjStkzFi', phoenix: 'ErEDyfTjrbtK5y8IzSVT' };
const TEXT_NAMES = { cpn: 'the coupon text', sms1: 'Text 1', list: 'the list text', sms2: 'Text 2', sms_more: 'the more-spots text', fb: 'the feedback text', fb_q: 'the feedback follow-up', fb_thx: 'the feedback thank-you', v2_more: 'the new-spots text', v2_eve: 'the starts-tomorrow text', v2_day: 'the starts-today text', v2_unused: 'the still-waiting text', v2_rate: 'the how-was-it text', v2_hi: 'the sell + review text', v2_lo: 'the what-could-be-better text', v2_thx: 'the thank-you', v2_sell: 'the after-redeeming sell text', legit_free: 'the free-book text', legit_fu: 'the "why not legit?" text', legit_fu2: 'the "what would feel real?" text', legit_more: 'the "what was it?" text', legit_thx: 'the free-book thank-you', coupon_again: 'their coupon link (after replying COUPON)', cpn_backup: 'the coupon backup text', email_ask: 'the "what\'s a good email?" text', email_thx: 'the coupon-emailed thank-you', book_txt: 'the coupon book text' };
export function slackReply({ cityId, phone, body, name, contactId, lastText, bought, why }) {
  const city = cityId ? cityId.charAt(0).toUpperCase() + cityId.slice(1) : '?';
  const who = `${name || 'Someone'} (${last4(phone)})`;
  const ctx = [lastText ? `last got ${TEXT_NAMES[lastText] || lastText}` : 'not a spin winner we follow up with', bought ? 'already bought' : '',
    why === 'skipped_not_after_text1' ? 'said yes but already got the list (or it was before Text 1)' : ''].filter(Boolean).join(' · ');
  const link = contactId && GHL_LOC[cityId] ? `\n<https://app.gohighlevel.com/v2/location/${GHL_LOC[cityId]}/contacts/detail/${contactId}|Reply in GHL →>` : '';
  const text = `:speech_balloon: *${city}*: ${who} texted:\n> ${String(body || '(no text)').slice(0, 500).replace(/\n/g, '\n> ')}\n_${ctx}_${link}`;
  return post(process.env.SLACK_REPLIES_WEBHOOK ? 'SLACK_REPLIES_WEBHOOK' : 'SLACK_LEADS_WEBHOOK', text);
}

// A text to a city's restaurant line -> #restaurant-texts (a record of every restaurant text; Will answers in GHL)
export function slackRestaurantText({ cityId, phone, body, name, contactId }) {
  const city = cityId ? cityId.charAt(0).toUpperCase() + cityId.slice(1) : '?';
  const who = `${name || 'Someone'} (${last4(phone)})`;
  const link = contactId && GHL_LOC[cityId] ? `\n<https://app.gohighlevel.com/v2/location/${GHL_LOC[cityId]}/contacts/detail/${contactId}|Open in GHL →>` : '';
  return post('SLACK_RESTAURANT_TEXTS_WEBHOOK', `:fork_and_knife: *${city}*: ${who} texted the restaurant line:\n> ${String(body || '(no text)').slice(0, 500).replace(/\n/g, '\n> ')}${link}`);
}

// One reply to the lead feedback text -> #lead-feedback. `lines` are already worded (picks, answer, or their words).
export function slackFeedback({ cityId, phone, name, contactId, lines }) {
  const city = cityId ? cityId.charAt(0).toUpperCase() + cityId.slice(1) : '?';
  const link = contactId && GHL_LOC[cityId] ? `\n<https://app.gohighlevel.com/v2/location/${GHL_LOC[cityId]}/contacts/detail/${contactId}|Open in GHL →>` : '';
  return post('SLACK_FEEDBACK_WEBHOOK', `:speech_balloon: *Feedback – ${city}*\n${name || 'Someone'} (${last4(phone)})\n${lines.join('\n')}${link}`);
}

// Every coupon a restaurant redeems -> #redemptions. `count` = this person's redemptions this event in this city
// (all their coupons, matched by phone, else by passport). `total` = coupons they hold for this event there.
const ordinal = (n) => { const v = n % 100; return n + (['th', 'st', 'nd', 'rd'][(v - 20) % 10] || ['th', 'st', 'nd', 'rd'][v] || 'th'); };
// `passportId` gets a short ref on the post so a reply in its thread can go to this person (lib/slack-reply.js).
export async function slackRedemption({ cityName, eventName, name, phone, restaurant, count, total, kind, passportId = '', test = false }) {
  const t = test ? ' _(test)_' : '';
  const first = String(name || '').trim().split(/\s+/)[0] || 'Someone';
  const of = total > 1 ? ` of ${total}` : '';
  let ref = '';
  try { if (passportId) ref = await (await import('./slack-reply.js')).replyRef(passportId); } catch (e) { console.error('reply ref', e); }
  const reply = ref ? `\n_${process.env.SLACK_REPLY_BOT_TOKEN ? 'Reply in this thread to message them' : 'Message them in GHL'} · ref ${ref}_` : '';
  return post('SLACK_REDEMPTIONS_WEBHOOK',
    `:ticket: *Redeemed – ${cityName}*${t}\n${first} (${last4(phone)}) used *${restaurant}*` +
    `\n${ordinal(count)} redemption this ${eventName}${of ? ` (${count}${of} coupons)` : ''} · ${kind}${reply}`);
}
