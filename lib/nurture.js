// Follow-ups for spin-wheel winners who haven't bought the passport yet (Nov 28, 2026).
// Copy and timing are the master copy in the project doc messaging/MESSAGING-CADENCES.md (WING-NUR-*).
//
//   cpn  coupon text, right after the claim (picture text with their restaurant's photo; see SITE_COUPON_TEXT)
//   em1  right after the claim (sent from the spin claim itself; the daily run catches anyone it missed)
//   sms1 about 2 days after the claim: a question, no link ("…I can send you the full list if you want"). Anyone who texts back
//        gets the list + link right away (handleSmsReply, from a GHL "customer replied" workflow)
//   em2  about 4 days after the claim ("photo menu" email)
//   sms2 about 7 days after the claim: the offer, as a picture text (lib/sms-pictures.js)
//   fb   about 9 days after the claim (2+ days after sms2), once: "What kept you from grabbing the coupon book?"
//        with 5 numbered answers (Sam + Will, Dec 7). A number reply gets one follow-up question (fb_q), their
//        written answer gets a thank-you (fb_thx); everything is saved in feedback_answers (handleFeedbackReply).
//        The "more restaurants" email and text come after it.
// Only the first text (the coupon text) carries "Reply STOP to opt out." (Sam, Dec 2).
//
// Runs once a day from Vercel Cron (/api/nightly?job=nurture, 17:00 UTC = noon ET, 11 CT, 10 MT/AZ), so texts
// always land in the late morning everywhere (Tennessee bars marketing texts 8pm-8am). One step per person per run.
// Stops for anyone who bought a passport for the event (same email or phone), opted out of email, or replied STOP
// (GHL refuses those texts). Every send is recorded in nurture_sends so nothing goes twice.
import { couponSlug } from './passports.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { EVENTS, CITIES, SITE_URL, FROM_EMAIL, SUPPORT_EMAIL, POSTAL_ADDRESS, CLUB_SCHOOLS, CLUB_PAYOUT_CENTS, eventWindow, spinPriceCents, fullPriceCents, wasCents, normallyText, foodPlural, bookSendTime, bookSendLabel } from './config.js';
import { dealReply, referralReply, referralLink, addToList, comingNext, makeCode } from './next-deal.js';
import { esc } from './html.js';
import { query, logEvent } from './db.js';
import { liveLineup, sheetPhotos } from './sheet.js';
import { restaurantById, restaurantsFor, loadLineups } from './restaurants.js';
import { sendCustomerSms } from './ghl.js';
import { wingPhoto } from './shop/pages.js';
import { offerPicture } from './sms-pictures.js';

const WWW = 'https://www.getbitebook.com';
// minHours: since the claim. gapHours: since the previous step, so people who joined before this went live
// still get the messages spread out, not on back-to-back days.
const STEPS = [
  { id: 'em1', minHours: 0, gapHours: 0 },
  { id: 'sms1', minHours: 36, gapHours: 36 }, // ~2 days: the run is daily at noon ET, so this lands on day 2
  { id: 'em2', minHours: 84, gapHours: 44 }, // ~4 days
  { id: 'sms2', minHours: 156, gapHours: 68 }, // ~7 days
];
// "We've added even more restaurants" (Will, Dec 2): one extra email, once, when at least MORE_MIN restaurants
// joined the lineup after we first saw this lead (nurture_lineup keeps that first lineup). Only after the 7-day
// messages are done, at least 2 days after Text 2; the text about it comes 2+ days after the email.
const MORE = { id: 'em_more', min: 3, gapHours: 44 };
// ...and a short text about it 2+ days later (if they have a phone and allow texts)
const MORE_SMS = { id: 'sms_more', gapHours: 44 };
// Feedback text (Sam + Will, Dec 7; PR #125): 2+ days after Text 2, before the "more restaurants" messages. Leads who already
// got those still get it once (2+ days after their last message). Only for leads with a phone who allow texts.
const FB = { id: 'fb', gapHours: 44 };
// sms_dead_at: the number can't get texts (landline, disconnected, or carriers blocked 2 texts in a row; Dec 14)
const canText = (p) => !!p.phone && String(p.text_ok) !== '0' && !p.sms_dead_at;
const money = (cents) => `$${(Number(cents || 0) / 100).toFixed(Number(cents) % 100 ? 2 : 0)}`;
const first = (n) => { const s = String(n || '').trim().split(/\s+/)[0]; return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'there'; };
const digits10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);

async function ensureTables() {
  await query('ALTER TABLE passports ADD COLUMN IF NOT EXISTS sms_dead_at timestamptz');
  await query(`CREATE TABLE IF NOT EXISTS nurture_sends (
    passport_id text NOT NULL, step text NOT NULL, channel text NOT NULL, result text,
    sent_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (passport_id, step))`);
  await query(`CREATE TABLE IF NOT EXISTS sms_stops (
    passport_id text NOT NULL, step text, at timestamptz NOT NULL DEFAULT now())`);
  await query(`CREATE TABLE IF NOT EXISTS nurture_lineup (
    passport_id text PRIMARY KEY, keys text NOT NULL, at timestamptz NOT NULL DEFAULT now())`);
  await query(`CREATE TABLE IF NOT EXISTS email_optouts (email text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now())`);
  // Every text reply from a spin winner, tied to the last follow-up text they got (for the dashboard's reply counts)
  await query(`CREATE TABLE IF NOT EXISTS sms_replies (
    passport_id text NOT NULL, step text, kind text NOT NULL, at timestamptz NOT NULL DEFAULT now())`);
  // Answers to the feedback text: picks = the numbers they chose ("2,3"), answer = their written reply after the follow-up
  await query(`CREATE TABLE IF NOT EXISTS feedback_answers (
    passport_id text PRIMARY KEY, city text, event text, picks text, picks_raw text, picks_at timestamptz,
    answer text, answer_at timestamptz)`);
  // "Wasn't sure it was legit" flow (Dec 2026): their free-book code and every answer to the follow-up questions
  await query(`CREATE TABLE IF NOT EXISTS legit_feedback (
    passport_id text PRIMARY KEY, city text, event text, free_code text, offered_at timestamptz,
    why text, fu_pick int, fu2_pick int, detail text, updated_at timestamptz)`);
  // After-redeeming texts (new flow): their 1-5 rating of the restaurant and, for 1-3, what could've been better
  await query(`CREATE TABLE IF NOT EXISTS redeem_feedback (
    passport_id text PRIMARY KEY, city text, event text, restaurant text, rating int, rating_raw text, rating_at timestamptz,
    answer text, answer_at timestamptz)`);
}

// ---------------------------------------------------------------- unsubscribe links
// The link carries the coupon (passport) id and a signature, never the email address itself.
const secret = () => process.env.ADMIN_KEY || 'bitebook';
export const unsubToken = (passportId) => createHmac('sha256', secret()).update(`unsub:${passportId}`).digest('hex').slice(0, 24);
export const unsubLink = (p) => `${WWW}/api/shop?op=unsub&p=${encodeURIComponent(p.id)}&t=${unsubToken(p.id)}`;

export async function unsubscribe(passportId, token) {
  const id = String(passportId || '').slice(0, 80);
  const want = unsubToken(id);
  if (!id || String(token || '').length !== want.length || !timingSafeEqual(Buffer.from(String(token)), Buffer.from(want))) return false;
  await ensureTables();
  const rows = await query('SELECT email FROM passports WHERE id = $1 LIMIT 1', [id]);
  if (!rows[0]?.email) return false;
  await query('INSERT INTO email_optouts (email) VALUES (lower($1)) ON CONFLICT DO NOTHING', [rows[0].email]);
  await logEvent('email_optout', { passport: id });
  return true;
}

// ---------------------------------------------------------------- content
async function cityFacts(city, ev) {
  const live = await liveLineup({ cityName: city.name, eventName: ev.name }).catch(() => null);
  // Each restaurant's Main photo from the BiteBook Restaurant Photos sheet (same live feed as the spin page)
  const photos = await sheetPhotos({ cityName: city.name, eventName: ev.name }).catch(() => null);
  const groups = (live?.groups || []).filter((g) => g.deal);
  const top = [...groups].sort((a, b) => (b.value || 0) - (a.value || 0)).slice(0, 6);
  return {
    count: live?.stats.count || groups.length,
    value: Math.floor((live?.stats.value || 0) / 10) * 10,
    top,
    groups, // every restaurant with a deal, for the photo picks in the emails
    photos,
  };
}

// The city's book page, straight to its payment form (Will's buy page), at the spin-winner price via ?offer=
const checkoutLink = (p, ev, step) => `${WWW}/${ev.slug}/${p.city}?offer=${encodeURIComponent(p.id)}&src=nurture-${step}#buy`;
// Short link for texts (long links cost extra text segments and look spammy): /c/<coupon id>?s=<step>
// redirects to the spin-winner checkout for that coupon's city (api/shop.js op=go).
// Split test (Sam, Dec 7). Round 1, Text 1: A = no picture, B = the won restaurant's photo (same words). Each lead
// is in one arm for good: the last character of their coupon id, even = A, odd = B. The dashboard computes the same
// arm in SQL (ascii(right(id, 1)) % 2), and each arm's link is tagged s=sms1a / s=sms1b so visits and sales split too.
export const SPLIT_START = Date.parse('2026-12-07T18:00:00Z');
export function splitArm(p, step, now = Date.now()) {
  if (step !== 'sms1' || now < SPLIT_START || !p?.id) return null;
  return String(p.id).charCodeAt(String(p.id).length - 1) % 2 ? 'b' : 'a';
}
// Texts use plain, readable links (Dec 13, 2026). Phoenix, Dec 6-13: carriers blocked (error 30007) ~21% of plain
// texts with a /c/<coupon id> link and ~18% with a /book/<coupon id> link, vs ~6% with getbitebook.com/wings/phoenix
// and 0% with no link. HighLevel warns at 15% and can pause texting. So follow-up texts link to the city's book page
// at the spin price via ?sc=1 (the spin-card price, same as the winner price, no 10-minute window; Will, Dec 8);
// src keeps sales counted per message (nurture-<step>). Only the Google review link still uses /c/ (it needs the
// restaurant they won). Emails keep the personal links (checkoutLink / passportLink).
// Dec 14: no query string or #anchor in the texted link. getbitebook.com/wings/<city>/t/<step> redirects (vercel.json)
// to /wings/<city>?sc=1&src=nurture-<step>#buy, the same page and price as before. /t/list goes to #all (the list).
const shortLink = (p, ev, step) => step === 'review'
  ? `getbitebook.com/c/${encodeURIComponent(p.id)}?s=${step}`
  : `getbitebook.com/${ev.slug}/${p.city}/t/${step}`;
const couponLink = (p) => `getbitebook.com/coupon/${couponSlug(p)}`;
// Reminder texts carry no link: the coupon link is in the coupon text and the coupon email, and replying COUPON
// texts it again (handleSmsReply -> sendCouponAgain).
// Only mentions email when we have one (about half of leads skip it) (Sam, Dec 14)
const couponAsk = () => `Reply COUPON for the link.`; // shorter, same as the one-week-left text (Sam, Dec 15)

// ---------------------------------------------------------------- email look (Dec 1, 2026)
// Brand look from the spin page: cream card, thick ink borders, gold coupon ticket, red button.
// Photos: the same picker as the spin page (wingPhoto + the photo sheet feed), so every restaurant shows its Main
// photo (or its placeholder) here exactly as on the spin page. Email apps can't crop, so sheet photos are asked for
// ready-cropped from our photo route: /img/p/<Drive file id>?c=s (240x240) or ?c=h (600x360), see api/shop.js.
const C = { ink: '#1c140f', paper: '#f8efdd', cream: '#fffaf0', gold: '#f2ac1d', tomato: '#e0442a', teal: '#127e73', soft: '#5e5246' };
// Follow-up emails come from Sam, and replies land in his inbox (Sam, Dec 4). Receipts and coupons stay on info@.
const NURTURE_FROM = 'Sam at BiteBook <sam@getbitebook.com>';
const NURTURE_REPLY_TO = 'sam@getbitebook.com';
const SANS = 'font-family:Helvetica,Arial,sans-serif';
const MONO = "font-family:'Courier New',Courier,monospace";
// Photos load from this deployment on preview builds (new files only reach www after merging), else from www
const IMG_BASE = process.env.VERCEL_ENV === 'preview' && process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : WWW;
const nkey = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');

// { src, cropped, key } for a restaurant's photo at size 's' (240x240) or 'h' (600x360), or null if none at all
export function emailPhoto(cityId, r, size = 's', photos = null) {
  const ph = wingPhoto(cityId, r, photos);
  if (!ph?.img) return null;
  if (ph.img.startsWith('/img/p/')) return { src: `${IMG_BASE}${ph.img}${ph.img.includes('?') ? '&' : '?'}c=${size}`, cropped: true, key: ph.img };
  return { src: `${IMG_BASE}${ph.img}`, cropped: false, key: ph.img }; // backup photos saved in the site: shown uncropped
}

// Other restaurants to show: each with its Main photo from the photo sheet (own photo or placeholder), each
// image only once (placeholders repeat across restaurants), best-known spots first (most Google reviews), then
// biggest deals. Never the restaurant they won, and never the photo already shown at the top of the email.
function pickOthers(facts, cityId, restaurant, n, skipKeys = [], { fullRows = true } = {}) {
  const won = [restaurant.name, restaurant.sheetName].map(nkey).filter(Boolean);
  const pool = (facts.groups || facts.top || [])
    .filter((g) => !won.some((k) => [g.name, g.sheetName].map(nkey).includes(k)))
    .map((g) => ({ g, ph: wingPhoto(cityId, g, facts.photos) }))
    .filter(({ ph }) => ph?.own) // Main photo or its placeholder; never the city fallback photo
    .sort((a, b) => (b.g.reviews || 0) - (a.g.reviews || 0) || (b.g.value || 0) - (a.g.value || 0)); // best-known spots first (Google reviews)
  const seen = new Set(skipKeys);
  const picked = [];
  for (const { g, ph } of pool) {
    if (picked.length >= n) break;
    if (ph?.img && seen.has(ph.img)) continue;
    if (ph?.img) seen.add(ph.img);
    picked.push(g);
  }
  // Photo rows are 3 wide: drop a half-filled last row (but keep at least what we have if under 3)
  if (!fullRows) return picked;
  return picked.length > 3 ? picked.slice(0, picked.length - (picked.length % 3)) : picked;
}

const img = (ph, alt, w, h) => ph
  ? `<img src="${ph.src}" width="${w}"${ph.cropped ? ` height="${h}"` : ''} alt="${esc(alt)}" style="display:block;width:100%;max-width:${w}px;height:auto;border:0">`
  : `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td height="${h}" style="height:${h}px;background:${C.gold}"></td></tr></table>`;

// The price sits on its own line above the button; the button never shows a price (playbook rule 6)
const priceLine = (html) => `<div style="text-align:center;font-size:20px;font-weight:800;margin-bottom:12px;${SANS}">${html}</div>`;
const BUY = 'Get my coupon book →';
const button = (href, text) => `<a class="btn" href="${href}" style="display:block;white-space:nowrap;background:${C.tomato};color:#ffffff;text-decoration:none;font-weight:800;font-size:19px;text-align:center;padding:16px;border:2.5px solid ${C.ink};border-radius:12px;${SANS}">${text}</a>`;

function shell({ label, body, footer, preheader = '', signoff = true }) {
  // Light colors only: stops iPhone Mail's dark mode from turning the cream card brown (Sam, Dec 4)
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light"><style>:root{color-scheme:light only;supported-color-schemes:light}@media (max-width:440px){.h1{font-size:23px!important}.badge{font-size:20px!important}.btn{font-size:18px!important;padding:15px 8px!important}}@media (max-width:360px){.h1{font-size:19px!important}.badge{font-size:17px!important}.btn{font-size:15px!important}}</style></head><body style="margin:0;background:#000000;${SANS};color:${C.ink}">
${preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;font-size:1px;line-height:1px">${esc(preheader)}${'&#847;&zwnj;&nbsp;&#8199;&#65279;'.repeat(150)}</div>` : ''}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#000000"><tr><td align="center" style="padding:20px 10px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border:2.5px solid ${C.ink};border-radius:14px;overflow:hidden">
  <tr><td style="background:${C.ink};padding:12px 20px;${SANS}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
    <td valign="middle" style="line-height:0"><img src="${IMG_BASE}/img/bitebook-logo-email.png" width="172" height="32" alt="BiteBook" style="display:block;border:0;color:${C.cream};font-size:21px;font-weight:800"></td>
    <td align="right" valign="middle" style="color:${C.gold};${MONO};font-size:12px;letter-spacing:2px;font-weight:700">${esc(label)}</td></tr></table></td></tr>
  ${body}
  ${signoff ? `<tr><td style="padding:0 20px 20px;font-size:17px;font-weight:700;${SANS}">– Sam</td></tr>` : ''}
  <tr><td style="padding:12px 20px;font-size:11px;line-height:1.5;color:${C.soft};border-top:1px solid #e6d9bf;${SANS}">${footer}</td></tr>
</table></td></tr></table></body></html>`;
}
const footerFor = (p) => `BiteBook · ${esc(POSTAL_ADDRESS)} · Questions? Just reply.<br><a href="${unsubLink(p)}" style="color:${C.soft}">Unsubscribe from BiteBook emails</a>`;
const passportLink = (p, ev, step) => `${WWW}/${ev.slug}/${p.city}?offer=${encodeURIComponent(p.id)}&src=nurture-${step}-more#all`;
const isLive = (p, ev) => Date.now() >= eventWindow(p.city, ev.id).start.getTime();
// Days to kickoff (or, once it's on, days left), in the city's time zone: "Wing Month kicks off in 13 days"
export function countdown(p, ev, now = Date.now()) {
  const { start, end } = eventWindow(p.city, ev.id);
  const days = (t) => Math.max(Math.ceil((t - now) / 86400000), 0);
  if (now < start.getTime()) {
    const d = days(start.getTime());
    return { live: false, days: d, line: d <= 1 ? `${ev.name} kicks off tomorrow` : `${ev.name} kicks off in ${d} days` };
  }
  const d = days(end.getTime());
  return { live: true, days: d, line: d <= 1 ? `${ev.name} ends tonight` : `${ev.name} ends in ${d} days` };
}
const shortDates = (ev) => String(ev.datesLabel || '').replace(/,\s*\d{4}/g, ''); // "Dec 15 – Jan 15"
// When a coupon is good, in customer texts and emails: "Dec 15 – Jan 15" before the event, "through Jan 15" once
// it has started (Sam, Dec 14). The coupon itself (PDF) always shows the full dates.
const goodDates = (p, ev) => (p?.city && Date.now() >= eventWindow(p.city, ev.id).start.getTime()
  ? `through ${(String(ev.datesLabel || '').split(/\s*[–-]\s*/)[1] || '').replace(/,\s*\d{4}/, '')}` : shortDates(ev));
const heroRow = (ph, alt) => ph ? `<tr><td style="line-height:0;border-bottom:2.5px solid ${C.ink}">${img(ph, alt, 476, 286)}</td></tr>` : '';
// Rows of 3 square photos with the restaurant name under each
const photoGrid = (p, list, photos) => {
  const cell = (g) => `<td width="33%" valign="top" style="padding:0 3px 10px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:2px solid ${C.ink}"><tr><td style="line-height:0">${img(emailPhoto(p.city, g, 's', photos), g.name, 140, 140)}</td></tr></table>
    <div style="font-size:12px;font-weight:700;line-height:1.25;margin-top:5px;${SANS}">${esc(g.name)}</div></td>`;
  const rows = [];
  for (let i = 0; i < list.length; i += 3) rows.push(`<tr>${[0, 1, 2].map((j) => (list[i + j] ? cell(list[i + j]) : '<td width="33%"></td>')).join('')}</tr>`);
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows.join('')}</table>`;
};

// em1 (right after the claim): big photo of what they won, their coupon, then the coupon book offer with 6 photos
export function couponEmail({ p, ev, city, restaurant, facts }) {
  const price = money(spinPriceCents(ev));
  const full = money(fullPriceCents(ev));
  const deal = restaurant.short || restaurant.deal;
  const hero = emailPhoto(p.city, restaurant, 'h', facts.photos);
  const others = pickOthers(facts, p.city, restaurant, 6, hero ? [hero.key] : []);
  const rest = Math.max(facts.count - 1 - others.length, 0);
  const subject = `Your free coupon: ${restaurant.name} ${ev.emoji}`;
  const valueLine = `${facts.value >= 50 ? `${money(facts.value * 100)}+ in ${esc(ev.food)} deals` : `All ${facts.count} deals`}. Yours for ${wasCents(ev, spinPriceCents(ev)) ? `<s style="color:${C.soft};font-weight:400">${full}</s>&nbsp;` : ''}<span style="color:${C.tomato}">${price}</span>.`;
  const html = shell({
    label: 'YOU WON!',
    preheader: `Plus ${facts.count - 1} more ${ev.food} deals near you.`,
    body: `${heroRow(hero, restaurant.name)}
  <tr><td style="padding:16px 20px 4px;${SANS}">
    <div style="font-size:18px;font-weight:700;margin-bottom:10px">Nice spin, ${esc(first(p.name))}. Here's your coupon:</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.gold};border:2.5px dashed ${C.ink};border-radius:12px"><tr>
      <td valign="middle" style="padding:12px 14px;${SANS}">
        <div style="${MONO};font-size:11px;letter-spacing:2px;font-weight:700">${esc(first(p.name).toUpperCase())}'S FREE COUPON</div>
        <div style="font-size:22px;font-weight:800;line-height:1.15;margin-top:3px">${esc(deal)}</div>
        <div style="font-weight:700;margin-top:2px">${esc(restaurant.name)}</div>
        <div style="${MONO};font-size:12px;margin-top:4px">GOOD ${esc(goodDates(p, ev).toUpperCase())}</div></td>
      <td width="96" align="right" valign="middle" style="padding:12px 14px 12px 0"><a href="${SITE_URL}/book/${p.id}" style="display:inline-block;background:${C.ink};color:${C.cream};text-decoration:none;font-weight:700;font-size:14px;padding:10px 12px;${SANS}">Open&nbsp;it&nbsp;→</a></td></tr></table>
    <div style="font-size:13px;color:${C.soft};margin-top:8px;text-align:center">Show the QR code at the counter.</div>
  </td></tr>
  ${others.length ? `<tr><td style="padding:24px 20px 4px;text-align:center;${SANS}">
    <div class="h1" style="font-size:26px;font-weight:800;line-height:1.15">Your ${esc(restaurant.name)} deal is just 1 of ${facts.count}.</div>
    <div style="font-size:14px;color:${C.soft};margin-top:8px">One coupon book · ${esc(goodDates(p, ev))}</div>
  </td></tr>
  <tr><td style="padding:14px 17px 0">${photoGrid(p, others, facts.photos)}
    ${rest ? `<div style="text-align:center;font-size:14px;${SANS}"><a href="${passportLink(p, ev, 'em1')}" style="color:${C.ink};font-weight:700">+ ${rest} more spots →</a></div>` : ''}</td></tr>
  <tr><td style="padding:18px 20px 22px;${SANS}">${priceLine(valueLine)}${button(checkoutLink(p, ev, 'em1'), BUY)}
    <div style="text-align:center;font-size:13px;color:${C.soft};margin-top:10px">Full refund if it's not for you.</div></td></tr>` : ''}`,
    footer: footerFor(p),
  });
  const text = `Nice spin, ${first(p.name)}. Here's your coupon:\n\n${deal}\n${restaurant.name}\n${restaurant.address || ''}\nGood ${goodDates(p, ev)}\n\nOpen your coupon: ${SITE_URL}/book/${p.id}\n\n`
    + (others.length ? `Your ${restaurant.name} deal is just 1 of ${facts.count}:\n`
      + others.map((g) => `- ${g.name}: ${g.deal}`).join('\n') + (rest ? `\n+ ${rest} more spots` : '')
      + `\n\n${facts.value >= 50 ? `${money(facts.value * 100)}+ in ${ev.food} deals` : `All ${facts.count} deals`}. Yours for ${price}${normallyText(ev, spinPriceCents(ev))}.\nGet my coupon book: ${checkoutLink(p, ev, 'em1')}\nFull refund if it's not for you.\n\n` : '')
    + `– Sam\n\nBiteBook · ${POSTAL_ADDRESS}\nUnsubscribe: ${unsubLink(p)}`;
  return { subject, html, text };
}

// em2 (Format C, "photo menu", ~4 days later): their restaurant up top, then 3 picked spots as photo cards
export function menuEmail({ p, ev, city, restaurant, facts }) {
  const price = money(spinPriceCents(ev));
  const hero = emailPhoto(p.city, restaurant, 'h', facts.photos);
  // Different spots from email 1 (which showed the top 6): the next 3 when there are enough photos
  const pool = pickOthers(facts, p.city, restaurant, 9, hero ? [hero.key] : []);
  const picks = pool.length >= 9 ? pool.slice(6, 9) : pool.slice(-3);
  const rest = Math.max(facts.count - 1 - picks.length, 0);
  const cd = countdown(p, ev);
  const eyebrow = cd.live ? `ON NOW · THROUGH ${shortDates(ev).split('–').pop().trim().toUpperCase()}` : `STARTS ${shortDates(ev).split('–')[0].trim().toUpperCase()}`;
  const card = (g) => `<tr><td style="padding:6px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:2px solid ${C.ink};background:#ffffff;border-radius:10px;overflow:hidden"><tr>
      <td width="110" valign="top" style="line-height:0;border-right:2px solid ${C.ink}">${img(emailPhoto(p.city, g, 's', facts.photos), g.name, 110, 110)}</td>
      <td valign="middle" style="padding:8px 12px;${SANS}"><div style="font-weight:800;font-size:16px;line-height:1.2">${esc(g.name)}</div>
        <div style="color:${C.tomato};font-weight:700;font-size:15px;line-height:1.3;margin-top:2px">${esc(g.deal)}</div>
        ${g.area ? `<div style="font-size:12px;color:${C.soft};margin-top:2px">${esc(g.area)}</div>` : ''}</td></tr></table></td></tr>`;
  // e.g. "Welton Street Cafe, Beau Jo's + 29 more deals for $20": the two best-known spots (most Google reviews,
  // never the one they won); the count is the live number of deals from the backend sheet (refreshed every 5 min)
  const subject = pool.length >= 2 && facts.count > 2
    ? `${pool[0].name}, ${pool[1].name} + ${facts.count - 2} more deals for ${price}`
    : `All ${facts.count} ${ev.food} deals for ${price}`;
  const html = shell({
    label: ev.name.toUpperCase(),
    preheader: `${picks.length} spots near you worth a try.`,
    body: `${heroRow(hero, restaurant.name)}
  <tr><td style="padding:16px 20px 0;${SANS}">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${hero ? C.cream : C.gold};border:2.5px solid ${C.ink}"><tr><td style="padding:10px 12px;${SANS}">
      <div style="${MONO};font-size:11px;letter-spacing:2px;color:${C.teal};font-weight:700">${esc(eyebrow)}</div>
      <div style="font-size:21px;font-weight:800;line-height:1.15;margin-top:2px">${esc(first(p.name))}, remember your free ${esc(ev.food)} deal at ${esc(restaurant.name)}?</div>
      <div style="font-size:17px;line-height:1.3;margin-top:4px">Here's where to go next.</div>
    </td></tr></table>
  </td></tr>
  <tr><td style="padding:16px 20px 4px;${SANS}"><div style="font-size:17px;font-weight:800">Plan your next 3 stops:</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${picks.map(card).join('')}</table>
    ${rest ? `<div style="font-size:14px;color:${C.soft};margin-top:6px">…and <a href="${passportLink(p, ev, 'em2')}" style="color:${C.ink};font-weight:700">${rest} more spots</a> in the book.</div>` : ''}</td></tr>
  <tr><td style="padding:18px 20px 22px;${SANS}">${priceLine(`All ${facts.count} deals for ${wasCents(ev, spinPriceCents(ev)) ? `<s style="color:${C.soft};font-weight:400">${money(fullPriceCents(ev))}</s>&nbsp;` : ''}<span style="color:${C.tomato}">${price}</span>.`)}${button(checkoutLink(p, ev, 'em2'), BUY)}
    ${countdownRow(cd)}
    <div style="text-align:center;font-size:13px;color:${C.soft};margin-top:8px">Full refund if it's not for you.</div></td></tr>`,
    footer: footerFor(p),
  });
  const text = `${first(p.name)}, remember your free ${ev.food} deal at ${restaurant.name}? Here's where to go next.\n\nPlan your next 3 stops:\n`
    + picks.map((g) => `- ${g.name}: ${g.deal}${g.area ? ` (${g.area})` : ''}`).join('\n') + (rest ? `\n...and ${rest} more spots in the book.` : '')
    + `\n\nAll ${facts.count} deals for ${price}${normallyText(ev, spinPriceCents(ev))}.\nGet my coupon book: ${checkoutLink(p, ev, 'em2')}\n${cd.line}.\nFull refund if it's not for you.\n\n– Sam\n\nBiteBook · ${POSTAL_ADDRESS}\nUnsubscribe: ${unsubLink(p)}`;
  return { subject, html, text };
}

// The urgency line under a checkout button: time left + limited books (there is a real cap per city)
// One reason per message, so it's quick to take in: the countdown (email 2) or limited books (more-spots email)
const countdownRow = (cd) => `<div style="text-align:center;margin-top:12px;font-weight:800;font-size:16px;color:${C.tomato};${SANS}">⏳ ${esc(cd.line)}</div>`;
const limitedRow = () => `<div style="text-align:center;margin-top:12px;font-weight:800;font-size:15px;white-space:nowrap;color:${C.tomato};${SANS}">🔥 Limited books available. Going fast.</div>`;

// "We've added even more restaurants": the new spots as photo cards, the new total, and the offer
export function moreEmail({ p, ev, city, restaurant, facts, newSpots }) {
  const price = money(spinPriceCents(ev));
  const cd = countdown(p, ev);
  const shown = newSpots.slice(0, 3);
  const others = newSpots.length - shown.length;
  const food = ev.food;
  const card = (g) => `<tr><td style="padding:6px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:2px solid ${C.ink};background:#ffffff;border-radius:10px;overflow:hidden"><tr>
      <td width="110" valign="top" style="line-height:0;border-right:2px solid ${C.ink}">${img(emailPhoto(p.city, g, 's', facts.photos), g.name, 110, 110)}</td>
      <td valign="middle" style="padding:8px 12px;${SANS}"><div style="${MONO};font-size:10px;letter-spacing:2px;color:${C.teal};font-weight:700">NEW</div><div style="font-weight:800;font-size:16px;line-height:1.2">${esc(g.name)}</div>
        <div style="color:${C.tomato};font-weight:700;font-size:15px;line-height:1.3;margin-top:2px">${esc(g.deal)}</div>
        ${g.area ? `<div style="font-size:12px;color:${C.soft};margin-top:2px">${esc(g.area)}</div>` : ''}</td></tr></table></td></tr>`;
  const subject = `${first(p.name)}, ${newSpots.length} more ${food} spot${newSpots.length > 1 ? 's' : ''} just joined`;
  const html = shell({
    label: ev.name.toUpperCase(),
    preheader: `That's ${facts.count} local deals now.`,
    body: `<tr><td style="padding:18px 20px 0;${SANS}">
    <div class="h1" style="font-size:26px;font-weight:800;line-height:1.15">${esc(ev.name)} just got bigger, ${esc(first(p.name))} ${ev.emoji}</div>
    <div style="font-size:16px;margin-top:6px">${newSpots.length} new spot${newSpots.length > 1 ? 's are' : ' is'} in. That's <b>${facts.count} local deals</b> in one book now.</div>
  </td></tr>
  <tr><td style="padding:8px 20px 4px;${SANS}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${shown.map(card).join('')}</table>
    ${others > 0 ? `<div style="font-size:14px;color:${C.soft};margin-top:6px">…plus <a href="${passportLink(p, ev, 'em_more')}" style="color:${C.ink};font-weight:700">${others} more new spot${others > 1 ? 's' : ''}</a>.</div>` : ''}</td></tr>
  <tr><td style="padding:18px 20px 22px;${SANS}">${priceLine(`Still ${price} for you${wasCents(ev, spinPriceCents(ev)) ? ` <span style="font-weight:400;color:${C.soft}">(normally ${money(fullPriceCents(ev))})</span>` : ''}`)}${button(checkoutLink(p, ev, 'em_more'), BUY)}
    ${limitedRow()}
    <div style="text-align:center;font-size:13px;color:${C.soft};margin-top:8px">Full refund if it's not for you.</div></td></tr>`,
    footer: footerFor(p),
  });
  const text = `${ev.name} just got bigger, ${first(p.name)} ${ev.emoji}\n${newSpots.length} new spot${newSpots.length > 1 ? 's are' : ' is'} in. That's ${facts.count} local deals in one book now. New:\n`
    + shown.map((g) => `- ${g.name}: ${g.deal}${g.area ? ` (${g.area})` : ''}`).join('\n') + (others > 0 ? `\n...plus ${others} more new spot${others > 1 ? 's' : ''}.` : '')
    + `\n\nStill ${price} for you${normallyText(ev, spinPriceCents(ev))}.\nGet my coupon book: ${checkoutLink(p, ev, 'em_more')}\n🔥 Limited books available. Going fast.\nFull refund if it's not for you.\n\n– Sam\n\nBiteBook · ${POSTAL_ADDRESS}\nUnsubscribe: ${unsubLink(p)}`;
  return { subject, html, text };
}
// The text the day after: "Jessica, 4 more spots just joined Wing Month 🍗 / Sexy Pizza, AFC Wings + 2 more / Now 35 deals for $20:"
export function moreText({ p, ev, facts, newSpots }) {
  const n = newSpots.map((g) => g.name);
  const names = n.length === 1 ? n[0] : n.length === 2 ? `${n[0]} and ${n[1]}` : `${n[0]}, ${n[1]} and ${n.length - 2} more`;
  return `${first(p.name)}, ${ev.name} just got bigger ${ev.emoji}\n\n${names} ${n.length === 1 ? 'is' : 'are'} in. That's ${facts.count} local spots now.\n\nStill ${money(spinPriceCents(ev))} for you:\n${shortLink(p, ev, 'sms_more')}`;
}
// Restaurants in today's lineup that weren't in `keys` (the lineup when we first saw this lead), best-known first
const lineupKeys = (facts) => (facts.groups || []).map((g) => nkey(g.name));
function newSpotsSince(facts, keys) {
  const had = new Set(keys || []);
  return (facts.groups || []).filter((g) => !had.has(nkey(g.name)))
    .sort((a, b) => (b.reviews || 0) - (a.reviews || 0) || (b.value || 0) - (a.value || 0));
}

// The coupon text goes out from GHL's "Buyers 1 – Free coupon text" workflow until that workflow is switched off in
// all three cities; then set this to true and the site sends the new picture version instead (never both).
export const SITE_COUPON_TEXT = true;

export function smsText(step, { p, ev, restaurant, facts, hasPicture = true }) {
  const price = money(spinPriceCents(ev));
  if (step === 'cpn') {
    // No "You won" / prize wording (Dec 13): carriers filter sweepstakes-style texts
    // Names their restaurant, reads like a receipt, not a prize (Sam, Dec 14: option A)
    // Leads with an email (required from Dec 15): no link, it points to the email; replying COUPON texts the link
    // (Sam, Dec 15). Texts without links almost never get blocked (Dec 14: 0.4% vs 15% with a link).
    if (p.email) return `Hey ${first(p.name)}, your ${restaurant.name} coupon just landed in your email! ${restaurant.short || restaurant.deal}.\n\nWant the link by text too? Just reply COUPON. Text STOP to opt out.\n\n– Sam at BiteBook`;
    return `Hi ${first(p.name)}, here's your ${restaurant.name} coupon from BiteBook.\n\n${restaurant.short || restaurant.deal}, good ${goodDates(p, ev)}. Show this at the counter:\n${couponLink(p)}\n\nReply STOP to opt out.`;
  }
  if (step === FB.id) {
    const over = Date.now() >= eventWindow(p.city, ev.id).end.getTime();
    return `Hey ${first(p.name)}, it's Sam from BiteBook. ${over ? `${ev.name} just wrapped up. ` : ''}Quick question to help us improve.\n\nWhat kept you from grabbing the coupon book?\n1) Price\n2) Not enough spots near me\n3) Wasn't sure it was legit\n4) I'd want more than ${foodPlural(ev)}\n5) Something else\n\nJust reply with a number (or two) 👍`;
  }
  if (step === 'sms1') {
    // Back to a link in Text 1 (Sam, Dec 7): the reply-first version got 1 yes in ~300 texts; the Nov 29 – Dec 2
    // version with a link got ~1 visit per 8 texts. Same structure, Sam's voice.
    const saved = countdown(p, ev).live ? `${ev.name} is on now, and your ${restaurant.name} deal is ready to use.` : `Your ${restaurant.name} deal is saved for ${ev.name} (starts ${ev.startLabel.replace(/^\w+,\s*/, '').replace(/,?\s*\d{4}$/, '')}).`;
    return `Hey ${first(p.name)}, it's Sam from BiteBook.\n\n${saved}\n\nWant all ${facts.count} deals for ${price}?\n${shortLink(p, ev, `sms1${splitArm(p, 'sms1') || ''}`)}`;
  }
  const cd = countdown(p, ev);
  const opener = cd.live ? `${ev.name} is on now, ${first(p.name)} ${ev.emoji}` : cd.days <= 1 ? `${ev.name} starts tomorrow, ${first(p.name)} ${ev.emoji}` : `${ev.name} starts in ${cd.days} days, ${first(p.name)} ${ev.emoji}`;
  // The picture above says "<N>+ deals", so the text points at it; without the picture it says the count itself
  const middle = hasPicture ? `Your ${restaurant.name} deal is just one of them.` : `Your ${restaurant.name} deal plus ${facts.count - 1} more local spots, all in one book.`;
  return `${opener}\n\n${middle}\n\n${price} for you:\n${shortLink(p, ev, 'sms2')}\n\n– Sam`;
}

// The answer to anyone who texts back after text 1: a link to their city's coupon book page (every deal on a list
// and a map, with checkout on the same page), opened at their spin-winner price (/c/<id>?s=list, api/shop.js).
export function listText({ p, ev, facts }) {
  // "$310+ in deals", no food word (Sam, Dec 7)
  const deals = facts.value >= 50 ? `${money(facts.value * 100)}+ in deals` : `All ${facts.count} deals`;
  return `Here you go, ${first(p.name)} 👇\n${shortLink(p, ev, 'list')}\n\n${deals}. Yours for ${money(spinPriceCents(ev))}${normallyText(ev, spinPriceCents(ev))}.`;
}

// ---------------------------------------------------------------- feedback text replies (Dec 7)
const FB_ASK = {
  1: ['Thanks, that helps.', "What price would've been an easy yes?"],
  2: ['Got it.', 'Which restaurant near you would you want in it?'],
  3: ['Fair.', "What would've made you trust it more?"],
  4: ['Makes sense.', 'What kind of food would you want in it?'],
  5: ['Got it.', 'What held you back?'],
};
export const FB_LABELS = { 1: 'Price', 2: 'Not enough spots near me', 3: "Wasn't sure it was legit", 4: "I'd want more than wings", 5: 'Something else' };
const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5 };
// The numbers 1-5 in a short reply ("2", "2 and 3", "#4", "two"), in order, each once. Longer messages, and ones
// with other numbers in them ("$15"), are written answers, not picks.
export function feedbackPicks(body) {
  const t = String(body || '').toLowerCase().trim();
  if (!t || t.length > 120) return [];
  const found = [];
  // Spelled-out numbers only when that's the whole reply ("two", "two and three"), since "for one" is everyday talk
  const words = /^(one|two|three|four|five|and|or|&|,|\s)+[.!]*$/.test(t);
  for (const m of t.matchAll(words ? /\b(one|two|three|four|five)\b/g : /(?<![\d$.])([1-5])(?![\d%])(?!\.\d)/g)) {
    const n = words ? WORDS[m[1]] : Number(m[1]);
    if (!found.includes(n)) found.push(n);
  }
  return found.sort((a, b) => a - b);
}
// One pick: its own question. Two: both questions in one text. Three or more: which one mattered most.
export function feedbackQuestion(picks) {
  if (picks.length === 1) return FB_ASK[picks[0]].join(' ');
  if (picks.length === 2) {
    const q2 = FB_ASK[picks[1]][1];
    return `Got it. ${FB_ASK[picks[0]][1]} And ${q2.charAt(0).toLowerCase()}${q2.slice(1)}`;
  }
  return 'Thanks, that helps. Which one mattered most?';
}
export const feedbackThanks = (p) => `Thanks ${first(p.name)}, that really helps. – Sam`;

// ---------------------------------------------------------------- new follow-up flow (Sam, Dec 8)
// Off until NURTURE_V2_FROM (an ISO time, e.g. 2026-12-09T17:00:00Z) is set in Vercel. Then:
// - Leads who claim from that time on get the new flow instead of Text 1 / email 2 / Text 2 / feedback / more emails:
//     coupon text + coupon email (as now) -> v2_more once, when 3+ spots joined since they spun (before the event)
//     -> v2_eve the day before -> v2_day on the first day -> v2_unused on day 5 (swap offer) -> v2_week one week left (not redeemed)
//     -> after redeeming: v2_rate (hourly job, a few hours later), then v2_hi (4-5: sell + review link) or v2_lo
//        (1-3: "what could've made it better?" -> v2_thx), or v2_sell the next day if they never answer
//     -> fb (the feedback text) the day after the event ends, if they didn't buy.
// - Leads who claimed before it stay on the old cycle and also get v2_eve, v2_day, v2_unused and the redeem texts.
// Everything stops when they buy or reply STOP. At most one follow-up text a day (the coupon text aside).
export const v2From = () => { const t = Date.parse(process.env.NURTURE_V2_FROM || ''); return Number.isFinite(t) ? t : null; };
export const isV2Lead = (p) => { const t = v2From(); return t !== null && new Date(p.created_at).getTime() >= t; };
const RATE_STEPS = ['v2_rate', 'v2_lo'];
const LEGIT_STEPS = ['legit_free', 'legit_fu', 'legit_fu2', 'legit_more'];
const FEEDBACK_STEPS = ['fb', 'fb_q', 'fb_thx', 'fb_deal', 'fb_ref', 'v2_rate', 'v2_lo', 'v2_thx', ...LEGIT_STEPS, 'legit_thx'];
const endLabel = (ev) => (String(ev.datesLabel || '').split(/\s*[–-]\s*/)[1] || '').replace(/,\s*\d{4}/, '');
const andList = (n) => (n.length <= 1 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`);

// Swap offer moved (Sam, Dec 18): Wing Month's swap text and email wait until Tue Dec 22 (was day 5 = Sat Dec 19),
// so there's time to settle the wording first. Texts still follow the usual sending hours (from ~11am local).
const SWAP_FROM = { wings: Date.parse('2026-12-22T15:00:00Z') };
// Tuesday Dec 22 send goes out in 4 batches, all that day (Sam, Dec 21), at local time in each city.
// Each lead lands in one batch at random. The nurture cron runs 17:00-23:50 UTC, so the last slot is 4pm local.
const SWAP_DAY = { wings: '2026-12-22' };
const SWAP_SLOTS = [[11, 0], [12, 30], [14, 30], [16, 0]];
// Everyone who claimed by the end of Saturday Dec 19 (local) gets Tuesday's text (Sam, Dec 21); later claims keep the 72-hour rule
const SWAP_CUTOFF = { wings: '2026-12-20' };
export function claimedBySwapCutoff(p) {
  const day = SWAP_CUTOFF[p.event]; const tz = CITIES[p.city]?.tz;
  if (!day || !tz || !p.created_at) return false;
  const mid = Date.parse(`${day}T00:00:00Z`);
  return new Date(p.created_at).getTime() < mid - tzOffsetMin(tz, new Date(mid)) * 60000;
}
function tzOffsetMin(tz, at) {
  const n = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'shortOffset' }).formatToParts(at).find((x) => x.type === 'timeZoneName')?.value || 'GMT';
  const m = n.match(/GMT([+-])(\d+)(?::(\d+))?/); return m ? (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +(m[3] || 0)) : 0;
}
export function swapBatch(p) { return createHmac('sha256', 'swap-batch-v1').update(String(p.id)).digest()[0] % SWAP_SLOTS.length; }
// On the swap day, a lead's text waits for their batch time; on other days nothing extra applies
// Catch-up runs pass the day's start time as `now`, so batch times are checked against the real clock too (Dec 23 fix:
// batches 2-4 never opened on Dec 22 and all went out Dec 23 at once)
export function swapSlotOpen(p, asOfNow = Date.now()) {
  const now = Math.max(asOfNow, Date.now());
  const day = SWAP_DAY[p.event]; const tz = CITIES[p.city]?.tz;
  if (!day || !tz) return true;
  const [h, m] = SWAP_SLOTS[swapBatch(p)];
  const local = Date.parse(`${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`);
  const at = local - tzOffsetMin(tz, new Date(local)) * 60000;
  const dayEnd = Date.parse(`${day}T23:59:59Z`) - tzOffsetMin(tz, new Date(local)) * 60000;
  return now > dayEnd || now >= at;
}
const SWAP_HOLD = new Proxy({}, { get: (_, ev) => SWAP_FROM[ev] ? Date.now() < SWAP_FROM[ev] : false });

// Swap offer wordings (Dec 21). No first name up front (Will). Same lead always gets the same one.
const SWAP_TEXTS = {
  A: (r) => `Haven't made it to ${r} yet? No worries. Reply SWAP and pick a spot you'll actually go to.\n\n– Sam at BiteBook`,
  B: (r) => `That ${r} deal not your vibe? Reply SWAP and trade it for any other wing spot in town.\n\n– Sam at BiteBook`,
  D: (r) => `Is ${r} too far away? Reply SWAP and pick something closer.\n\n– Sam at BiteBook`,
  // D with their swap link instead of "Reply SWAP" (Sam, Dec 23). Goes out a few a day as newer leads come due.
  DL: (r, p, ev) => `Is ${r} too far away? Pick a spot closer to you.\ngetbitebook.com/pick/${ev.slug}/${p.city}?swap=${couponSlug(p)}\n\n– Sam at BiteBook`,
};
// D won the Dec 22-23 test (4.5% replies vs 2.8% B, 1.9% A), so every swap text is D from Dec 23 (Sam). A and B kept for the record.
export function swapVariant(p) { return 'DL'; } // D with the link from Dec 23 (Sam)

export function v2Text(step, { p, ev, restaurant, facts, newSpots = [] }) {
  const f = first(p.name);
  const price = money(spinPriceCents(ev));
  const full = money(fullPriceCents(ev));
  const more = Math.max((facts.count || 1) - 1, 1);
  switch (step) {
    case 'v2_more': // Sam picked "B2" (Dec 8)
      return `Guess who just joined ${ev.name}, ${f}? ${ev.emoji}\n\n${andList(newSpots.slice(0, 3).map((g) => g.name))}.\n\nAll ${facts.count} spots for ${price}${normallyText(ev, spinPriceCents(ev))}:\n${shortLink(p, ev, 'v2_more')}`;
    case 'v2_eve':
      return `${ev.name} starts tomorrow, ${f} ${ev.emoji}\n\nYour ${restaurant.name} deal is good ${shortDates(ev)}.\n\n${couponAsk(p)}\n\n– Sam at BiteBook`;
    case 'v2_day':
      // Friendly nudge, no second COUPON ask (the day-before text has it) (Sam, Dec 17)
      return `${ev.name} is on, ${f}! ${ev.emoji} ${restaurant.name} is ready when you are.\n\n– Sam at BiteBook`;
    case 'v2_unused':
      // Offer a swap (Will, Dec 15): reply SWAP -> a link to pick another spot; their coupon switches to it
      // Three wordings, one per lead at random (Sam + Will, Dec 21); the variant is logged so we can see which gets the most SWAP replies
      return SWAP_TEXTS[swapVariant(p)](restaurant.name, p, ev);
    case 'v2_week':
      return `Hi ${f}, it's Sam from BiteBook. One week left to use your ${restaurant.name} deal! Good through ${endLabel(ev)}. Reply COUPON for the link.`;
    case 'v2_rate':
      // After their free visit: straight to the offer, no 1-5 question, no first name (Sam, Dec 21)
      return `Glad you made it to ${restaurant.name}! ${ev.emoji} Want to try ${more} more spots like it? Get them all for ${price}.\n\n${shortLink(p, ev, 'v2_rate')}\n\n– Sam at BiteBook`;
    case 'v2_hi':
      // Sell the book, no review ask (Will, Dec 15)
      return `Love that, ${f}! 🙌 You've got ${more} more spots like it in the coupon book, all for ${price}${normallyText(ev, spinPriceCents(ev))}.\n\n${shortLink(p, ev, 'v2_hi')}`;
    case 'v2_lo':
      return "Sorry it wasn't great. What could've made it better?";
    case 'v2_thx':
      return feedbackThanks(p);
    case 'v2_sell':
      return `Hey ${f}, it's Sam. Glad you got to try ${restaurant.name} ${ev.emoji}\n\nYou've got ${more} more spots like it in the coupon book, all for ${price}${normallyText(ev, spinPriceCents(ev))}:\n${shortLink(p, ev, 'v2_sell')}`;
    default:
      return '';
  }
}
// Google "write a review" page for a restaurant (its saved Google listing), else a Google search for it
export function reviewUrl(r) {
  if (r?.placeId) return `https://search.google.com/local/writereview?placeid=${encodeURIComponent(r.placeId)}`;
  return `https://www.google.com/search?q=${encodeURIComponent(`${r?.name || ''} ${r?.address || ''}`.trim())}`;
}
// "5", "5/5", "4 stars", "a 5!", "five": the 1-5 rating in a short reply, else null
const RATE_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5 };
export function ratingOf(body) {
  const t = String(body || '').toLowerCase().trim();
  if (!t || t.length > 60) return null;
  const nums = [...t.matchAll(/(?<![\d$.])([1-5])(?![\d%])/g)].map((m) => Number(m[1]));
  if (nums.length === 1 || (nums.length === 2 && nums[1] === 5 && /\/|out of/.test(t))) return nums[0];
  const w = t.match(/\b(one|two|three|four|five)\b/);
  return nums.length === 0 && w ? RATE_WORDS[w[1]] : null;
}

// Picture attached to each text (null = plain text): the coupon text gets their restaurant's photo, text 2 the offer picture
function smsPicture(step, { p, ev, restaurant, facts }) {
  if (step === 'cpn' || (step === 'sms1' && splitArm(p, 'sms1') === 'b')) {
    const ph = wingPhoto(p.city, restaurant, facts.photos);
    if (!ph?.img) return null;
    return ph.img.startsWith('/img/p/') ? `${IMG_BASE}${ph.img}${ph.img.includes('?') ? '&' : '?'}c=c` : `${IMG_BASE}${ph.img}`;
  }
  if (step === 'sms2') return `${IMG_BASE}/img/offer/${p.city}?e=${encodeURIComponent(ev.id)}&v=${new Date().toISOString().slice(0, 10)}`;
  return null;
}

// A picture link is only attached if it really loads (checked once per link per run), so a broken picture never
// stops the text itself from going out.
const picOk = new Map();
async function usablePicture(url) {
  if (!url) return null;
  if (!picOk.has(url)) {
    picOk.set(url, fetch(url, { signal: AbortSignal.timeout(20000) })
      .then((r) => r.ok && String(r.headers.get('content-type') || '').startsWith('image/'))
      .catch(() => false));
  }
  if (await picOk.get(url)) return url;
  await logEvent('nurture_picture_failed', { url: url.slice(0, 160) }).catch(() => {});
  return null;
}

// Text 2's picture for a city (api/shop.js op=offerpic): the four best-known spots with photos + count and price
export async function offerPictureFor(cityId, eventId) {
  const ev = EVENTS[eventId];
  const city = CITIES[cityId];
  if (!ev || !city) return null;
  await loadLineups();
  const facts = await cityFacts(city, ev);
  // The four background photos are picked once per city + event (best-known spots with photos) and then kept, so
  // the picture looks the same every time; only the count and prices follow the sheet (Sam, Dec 2).
  await query(`CREATE TABLE IF NOT EXISTS offer_photos (city text, event text, imgs jsonb NOT NULL, picked_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (city, event))`);
  let imgs = (await query('SELECT imgs FROM offer_photos WHERE city = $1 AND event = $2', [cityId, eventId]))[0]?.imgs;
  if (typeof imgs === 'string') imgs = JSON.parse(imgs);
  if (!Array.isArray(imgs) || imgs.length < 4) {
    imgs = pickOthers(facts, cityId, { name: '' }, 4, [], { fullRows: false })
      .map((g) => wingPhoto(cityId, g, facts.photos)?.img).filter(Boolean);
    if (imgs.length === 4) {
      await query(`INSERT INTO offer_photos (city, event, imgs) VALUES ($1, $2, $3::jsonb) ON CONFLICT (city, event) DO NOTHING`, [cityId, eventId, JSON.stringify(imgs)]);
    }
  }
  const tiles = (await Promise.all(imgs.map(async (img) => {
    if (!img) return null;
    const url = img.startsWith('/img/p/') ? `${IMG_BASE}${img}${img.includes('?') ? '&' : '?'}c=m` : `${IMG_BASE}${img}`;
    const r = await fetch(url, { signal: AbortSignal.timeout(15000) }).catch(() => null);
    return r && r.ok ? Buffer.from(await r.arrayBuffer()) : null;
  }))).filter(Boolean);
  if (tiles.length < 4) return null;
  return offerPicture({ tiles, count: facts.count, food: ev.food, full: wasCents(ev, spinPriceCents(ev)) ? money(fullPriceCents(ev)) : '', price: money(spinPriceCents(ev)) });
}

async function sendEmail({ p, to, subject, html, text }, retried = false) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY is not set');
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: NURTURE_FROM, to: [to], reply_to: NURTURE_REPLY_TO, subject, html, text,
      headers: { 'List-Unsubscribe': `<${unsubLink(p)}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    }),
  });
  const json = await res.json().catch(() => ({}));
  // Resend allows 10 requests/second for the whole account. If we hit it, wait and try once more.
  if (res.status === 429 && !retried) {
    await new Promise((r) => setTimeout(r, 1500));
    return sendEmail({ p, to, subject, html, text }, true);
  }
  if (!res.ok) throw new Error(`Resend failed (${res.status}): ${JSON.stringify(json).slice(0, 300)}`);
  return 'sent';
}

// ---------------------------------------------------------------- sending one step
async function alreadyBought(p) {
  const rows = await query(
    `SELECT 1 FROM passports q WHERE COALESCE(q.source, '') <> 'free' AND q.event = $1 AND q.is_test = 0
       AND to_jsonb(q)->>'voided_at' IS NULL
       AND ((q.email IS NOT NULL AND lower(q.email) = lower($2)) OR (length($3) = 10 AND right(regexp_replace(COALESCE(q.phone, ''), '\\D', '', 'g'), 10) = $3))
     LIMIT 1`, [p.event, p.email || '', digits10(p.phone)]);
  return rows.length > 0;
}
async function optedOut(email) {
  if (!email) return true;
  const rows = await query('SELECT 1 FROM email_optouts WHERE email = lower($1) LIMIT 1', [email]);
  return rows.length > 0;
}

export async function sendStep(p, step, { facts: givenFacts, newSpots = [] } = {}) {
  const ev = EVENTS[p.event];
  const city = CITIES[p.city];
  const restaurant = restaurantById(p.free_restaurant);
  if (!ev || !city || !restaurant) return 'skipped_missing';
  const facts = givenFacts || await cityFacts(city, ev);
  const isEmail = step.startsWith('em');
  let result;
  if (isEmail) {
    if (!p.email) result = 'skipped_no_email';
    else if (await optedOut(p.email)) result = 'skipped_optout';
    else {
      const msg = step === 'em1' ? couponEmail({ p, ev, city, restaurant, facts })
        : step === MORE.id ? moreEmail({ p, ev, city, restaurant, facts, newSpots })
        : menuEmail({ p, ev, city, restaurant, facts });
      result = await sendEmail({ p, to: p.email, ...msg }).catch((e) => `error: ${String(e.message || e).slice(0, 150)}`);
    }
  } else if (!p.phone || String(p.text_ok) === '0') {
    result = 'skipped_no_phone';
  } else {
    const ctx = { p, ev, restaurant, facts };
    const pic = await usablePicture(smsPicture(step, ctx));
    result = await sendCustomerSms({ cityId: p.city, name: p.name, email: p.email, phone: p.phone, message: step.startsWith('v2_') ? v2Text(step, { ...ctx, newSpots }) : step === MORE_SMS.id ? moreText({ ...ctx, newSpots }) : smsText(step, { ...ctx, hasPicture: !!pic }), attachments: pic, kind: `nurture_${step}`, ref: p.id });
  }
  // Errors are recorded too, so a broken step doesn't retry forever (the daily email shows the counts).
  // Exception: a "too many requests" (429) error is temporary, so the next run tries that person again
  // (see isRetryable) and this row gets overwritten with the new result.
  await query(`INSERT INTO nurture_sends (passport_id, step, channel, result) VALUES ($1, $2, $3, $4)
    ON CONFLICT (passport_id, step) DO UPDATE SET result = EXCLUDED.result, sent_at = now()
      WHERE nurture_sends.result LIKE '%(429)%' OR nurture_sends.result = 'error'`, [p.id, step, isEmail ? 'email' : 'sms', String(result).slice(0, 200)]);
  await logEvent(String(result).startsWith('error') ? 'nurture_failed' : 'nurture_sent', { passport: p.id, step, ...(step === 'v2_unused' ? { variant: swapVariant(p), batch: swapBatch(p) + 1 } : {}), result: String(result).slice(0, 120) });
  return result;
}

// Temporary failures get tried again on the next run: email rate limits (429), and failed texts from the
// last 7 days (GHL returns a bare 'error'; on Nov 29 every text failed because the GHL keys lacked the
// texting permission). The daily report shows repeat failures, so nothing loops silently.
const isRetryable = (result, sentAt) => {
  const r = String(result || '');
  if (r.includes('(429)')) return true;
  return r === 'error' && sentAt && Date.now() - new Date(sentAt).getTime() < 7 * 86400000;
};

// Right after a claim (called from the spin page). Never throws.
export async function sendCouponEmailNow(p) {
  try { await ensureTables(); return await sendStep(p, 'em1'); } catch (e) {
    await logEvent('nurture_failed', { passport: p?.id, step: 'em1', error: String(e.message || e).slice(0, 200) }).catch(() => {});
    return 'error';
  }
}

// Coupon text right after a claim (called from the spin page after GHL has the contact). Never throws.
export async function sendCouponTextNow(p) {
  if (!SITE_COUPON_TEXT) return 'skipped_ghl_workflow';
  try { await ensureTables(); return await sendStep(p, 'cpn'); } catch (e) {
    await logEvent('nurture_failed', { passport: p?.id, step: 'cpn', error: String(e.message || e).slice(0, 200) }).catch(() => {});
    return 'error';
  }
}

// A lead texted back (GHL "customer replied" workflow -> /api/shop?op=smsreply). If they're a spin winner who got
// text 1 in the last 10 days and haven't bought, send the list + link once. "No", "stop" and the like get nothing.
// Replies to the customer line (GHL "Customer replied - BiteBook site" workflow, every city):
// - STOP etc. (the bare keyword or a longer opt-out like "STOP to opt out"): Do Not Disturb on in GHL, off the
//   text list here, recorded per text for the daily report.
// - A clear yes to text 1 ("yes", "yeah", "sure", "send it", 👍…): the list + map text, once.
// - Anything else (a question, "who is this", a no, a yes after they already got the list…): posted to Slack
//   for Sam and Will to answer by hand in GHL. Nothing automatic goes back.
const YES = /^\s*(y|ya|yah|yas|yes+|yeah+|yea|yep|yup|sure|ok|okay|k|please|pls|plz|absolutely|definitely|of course|i do|send( it| me| the list| list)?|show me|list|liked|loved|emphasized)\b/i;
const YES_EMOJI = /^\s*(👍|👌|🙌|🔥|✅|❤️|😍|🍗)+\s*$/u;
const STOP_EXACT = /^\s*(stop|stopall|unsubscribe|cancel|end|quit)\s*[.!]*\s*$/i;
// Opt-outs with more words than the keyword (Sam, Dec 17): "STOP to opt out.", "Stop texting me", "please unsubscribe",
// "remove me from this list". Carriers and GHL only act on the bare keyword, so these used to go unnoticed and the
// texts kept coming (Paul, Phoenix, replied "STOP to opt out." Nov 30). "Can I stop by today?" isn't one.
const STOP_LOOSE = /^\W*(stop|stopall|unsubscribe|quit)\b(?!\s+by\b)|\b(unsubscribe|opt[\s-]?out|stop (texting|messaging|sending|contacting|text|message)|remove me|take me off|(do not|don'?t|dont) (text|message|contact) me)\b/i;
// Sam, Dec 17
const STOP_CONFIRM = `You're unsubscribed from BiteBook texts. Reply START anytime to get them again.`;
const START_CONFIRM = `You're back on BiteBook texts. Reply STOP anytime to opt out.`;
const START = /^\s*(start|unstop|resume)\s*[.!]*\s*$/i;
const STOP = { test: (body) => STOP_EXACT.test(String(body || '')) || STOP_LOOSE.test(String(body || '').trim()) };
export const isYes = (body) => {
  const t = String(body || '').trim();
  return t.length <= 40 && (YES.test(t) || YES_EMOJI.test(t));
};

export async function handleSmsReply({ cityId, phone, body = '', name = '', contactId = '' }) {
  if (!CITIES[cityId]) return 'skipped_city';
  // Texts to a restaurant line (not the customer line) go to #restaurant-texts only: no customer handling,
  // nothing sent back. If GHL can't tell which line, it's handled as a customer text as before.
  const { textedLine } = await import('./ghl.js');
  if (await textedLine(cityId, contactId) === 'restaurant') {
    const { isReaction } = await import('./inbox.js');
    if (isReaction(body)) return 'restaurant_reaction';
    const { slackRestaurantText } = await import('./slack.js');
    const posted = await slackRestaurantText({ cityId, phone, body, name, contactId }).catch(() => 'failed');
    return `restaurant_line_${posted}`;
  }
  await countReply(cityId, phone, body).catch((e) => logEvent('reply_count_failed', { error: String(e.message || e).slice(0, 200) }));
  if (START.test(String(body))) return resumeTexts({ cityId, phone, contactId, name });
  if (STOP.test(String(body))) {
    const { setSmsDnd, sendCustomerSms: send } = await import('./ghl.js');
    // The bare keyword: the carrier/GHL already sends its own opt-out confirmation. A longer opt-out gets ours,
    // sent before Do Not Disturb goes on (after that GHL refuses any text).
    if (!STOP_EXACT.test(String(body))) {
      await send({ cityId, name, phone, kind: 'stop_confirm', message: STOP_CONFIRM })
        .catch((e) => logEvent('stop_confirm_failed', { city: cityId, error: String(e.message || e).slice(0, 200) }));
    }
    // GHL only puts the bare keyword on Do Not Disturb, so turn it on for any opt-out: every customer text
    // (leads and buyers, automatic or typed in GHL) then stops for this number.
    await setSmsDnd({ cityId, contactId, phone }).catch((e) => logEvent('stop_dnd_failed', { city: cityId, error: String(e.message || e).slice(0, 200) }));
    return recordStop(cityId, phone);
  }
  // Phone reactions: a like/love on Text 1's question counts as a yes; any other reaction needs no answer
  const { isReaction } = await import('./inbox.js');
  const reaction = isReaction(body);
  // Their email address, after we asked for it because links to their number get blocked
  if (!reaction) {
    const er = await handleEmailReply({ cityId, phone, body }).catch((e) => `error: ${String(e.message || e).slice(0, 120)}`);
    if (er === 'coupon_emailed') return er;
  }
  // "EMAIL" (asked for in the backup text after a blocked book link): email their coupon book again.
  // Checked early, so a buyer who is also mid-way through a spin-lead question flow isn't answered as feedback.
  if (!reaction && isEmailAsk(body)) {
    const again = await emailBookAgain({ cityId, phone }).catch((e) => `error: ${String(e.message || e).slice(0, 120)}`);
    if (again === 'sent') return 'book_emailed_again';
  }
  // Our own keywords work whenever they're sent (Sam, Dec 22): a reply that's only SWAP, COUPON or BOOK gets its link
  // even if our last text was a rating or feedback question, instead of being saved as the answer to it.
  // A plain yes to the swap text ("Is Peckish too far away?") counts as SWAP (Barry, Denver, Dec 22).
  if (!reaction) {
    const kw = await handleKeywordReply({ cityId, phone, body }).catch((e) => `error: ${String(e.message || e).slice(0, 120)}`);
    if (kw !== 'not_keyword' && !String(kw).startsWith('error')) return kw;
  }
  // Buyers' replies to their after-redeeming text (Sam, Dec 15)
  if (!reaction) {
    const br = await handleBuyerRateReply({ cityId, phone, body, contactId }).catch((e) => `error: ${String(e.message || e).slice(0, 120)}`);
    if (br !== 'not_rate') return br;
  }
  // Replies to the after-redeeming rating text (new flow)
  const rate = reaction ? 'not_rate' : await handleRateReply({ cityId, phone, body, contactId }).catch((e) => `error: ${String(e.message || e).slice(0, 120)}`);
  if (rate !== 'not_rate' && !String(rate).startsWith('slack') && !String(rate).startsWith('error')) return rate;
  // Replies in the "wasn't sure it was legit" flow (free book, then the follow-up questions)
  if (!reaction && rate === 'not_rate') {
    const legit = await handleLegitReply({ cityId, phone, body, contactId }).catch((e) => `error: ${String(e.message || e).slice(0, 120)}`);
    if (legit !== 'not_legit' && !String(legit).startsWith('error')) return `legit_${legit}`;
  }
  // Replies to the feedback text (numbers -> follow-up question, then their answer -> thank-you)
  const fb = rate !== 'not_rate' || reaction ? 'not_feedback' : await handleFeedbackReply({ cityId, phone, body, contactId }).catch((e) => `error: ${String(e.message || e).slice(0, 120)}`);
  if (fb !== 'not_feedback' && !String(fb).startsWith('slack') && !String(fb).startsWith('error')) return fb;
  // "BOOK" (asked for in the text after a coupon book purchase): text the book link(s)
  if (!reaction && isBookAsk(body)) {
    const books = await sendBooksByText({ cityId, phone }).catch((e) => `error: ${String(e.message || e).slice(0, 120)}`);
    if (books === 'sent') return 'books_by_text_sent';
  }
  // "SWAP" (asked for in the day-8 text): text a link to pick another spot for their coupon
  if (!reaction && isSwapAsk(body)) {
    const sw = await sendSwapLink({ cityId, phone }).catch((e) => `error: ${String(e.message || e).slice(0, 120)}`);
    if (sw === 'sent' || sw === 'coupon_again_sent') return `swap_${sw}`;
  }
  // "COUPON" (asked for in the reminder texts): text their coupon link again
  if (!reaction && isCouponAsk(body)) {
    const again = await sendCouponAgain({ cityId, phone }).catch((e) => `error: ${String(e.message || e).slice(0, 120)}`);
    if (again === 'sent') return 'coupon_again_sent';
  }
  const likedQuestion = reaction && /^\s*(liked|loved|emphasized)\b/i.test(body) && /full list/i.test(body);
  if (reaction && !likedQuestion) return 'skipped_reaction';
  // A reply to the feedback text without a number never gets the list (an "ok" there isn't a yes to Text 1)
  const result = rate !== 'not_rate' ? `rating_${rate}` : fb !== 'not_feedback' ? `feedback_${fb}` : (likedQuestion || isYes(body)) ? await sendListReply({ cityId, phone }) : 'not_a_yes';
  if (result === 'sent' || result === 'ok') return result;
  // Not answered automatically: tell Sam and Will, unless it's a restaurant (Will handles those in GHL)
  const lead = await leadByPhone(cityId, phone).catch(() => null);
  if (!lead && contactId) {
    const { isRestaurantContact } = await import('./ghl.js');
    if (await isRestaurantContact(cityId, contactId)) return 'skipped_restaurant';
  }
  if (lead && FEEDBACK_STEPS.includes(lead.last_step)) {
    await feedbackToSlack(lead, cityId, contactId, [`Replied: "${String(body || '').trim().slice(0, 500)}"`]);
    return 'feedback_posted';
  }
  if ((await refPayoutReply({ cityId, phone, body }).catch(() => 'no')) === 'posted') return 'ref_payout_reply';
  const { slackReply } = await import('./slack.js');
  await slackReply({ cityId, phone, body, name: name || lead?.name, contactId, lastText: lead?.last_step, bought: lead ? await alreadyBought(lead).catch(() => false) : false, why: result });
  return `slack_${result}`;
}

// Counts the reply against the last follow-up text the lead got. Only spin winners: restaurants and others aren't leads.
async function countReply(cityId, phone, body) {
  const lead = await leadByPhone(cityId, phone);
  if (!lead) return;
  const { isReaction } = await import('./inbox.js');
  const kind = STOP.test(String(body)) ? 'stop' : isReaction(body) ? 'reaction' : isYes(body) ? 'yes' : 'other';
  await query('INSERT INTO sms_replies (passport_id, step, kind) VALUES ($1, $2, $3)', [lead.id, lead.last_step || null, kind]);
}

// The feedback text's replies. Returns 'not_feedback' if this reply isn't about it (normal handling goes on).
// - Last text was the feedback text (within 14 days) and the reply has 1-5 in it: save the picks, send the
//   matching follow-up question once (fb_q). A reply with no number goes to Slack as usual (saved as their answer).
// - Last text was the follow-up question: save their answer, send the thank-you once (fb_thx).
// Every reply to a feedback or rating text goes to #lead-feedback only, never to customer replies (Sam, Dec 8),
// including replies after the thank-you and from leads who have since bought.
const pickWords = (picks) => picks.map((n) => `${n}: ${FB_LABELS[n]}`).join(', ');
async function feedbackToSlack(lead, cityId, contactId, lines) {
  const { slackFeedback } = await import('./slack.js');
  await slackFeedback({ cityId, phone: lead.phone, name: lead.name, contactId, lines }).catch(() => {});
}
// The reply to a feedback pick (Sam, Dec 14). Returns { step, text, note }.
async function nextDealReply(lead, cityId, picks) {
  const ev = EVENTS[lead.event];
  const food = foodPlural(ev);
  if (picks.length === 1 && picks[0] === 2) {
    const link = await referralLink(lead);
    return { step: 'fb_ref', text: referralReply({ name: lead.name, link }), note: `sent referral link ${link}` };
  }
  if (picks.length === 1 && picks[0] === 5) return { step: 'fb_q', text: feedbackQuestion([5]) };
  await addToList({ city: cityId, phone: lead.phone, name: lead.name, email: lead.email, passportId: lead.id, fromEvent: lead.event, source: 'feedback', picks: picks.join(',') });
  // "Wasn't sure it was legit" while their event's book is still on sale: 50% off that book now (Sam, Dec 14)
  if (picks.length === 1 && picks[0] === 3) {
    const now50 = await legitHalfOffNow(lead, cityId).catch(() => null);
    if (now50) return { step: 'fb_deal', text: now50.text, note: `50% off ${ev.name} now, code ${now50.code}` };
  }
  const kind = picks.length > 1 ? 'price' : picks[0] === 3 ? 'legit' : picks[0] === 4 ? 'more' : 'price';
  return { step: 'fb_deal', text: dealReply(kind, { name: lead.name, food, names: comingNext(cityId, { except: lead.event }) }), note: 'on the 50% next-deal list' };
}
// A one-use 50% code for the book they're being asked about, if it's still on sale (null otherwise)
async function legitHalfOffNow(lead, cityId) {
  const ev = EVENTS[lead.event];
  if (!ev?.onSale || !ev.slug) return null;
  const end = eventWindow(cityId, ev.id).end;
  if (Date.now() >= end.getTime()) return null;
  const code = await makeCode({ name: lead.name, city: cityId, uses: 1, cutoff: end, metadata: { passport_id: lead.id, event: ev.id, why: 'legit-now' }, key: `legit-50-${lead.id}` });
  return { code, text: `Fair enough, ${first(lead.name)}. To make it easy to try us out, here's 50% off the ${ev.name} coupon book:\ngetbitebook.com/${ev.slug}/${cityId}?code=${code}\n\n– Sam` };
}
async function handleFeedbackReply({ cityId, phone, body, contactId = '' }) {
  const lead = await leadByPhone(cityId, phone);
  if (!lead || !['fb', 'fb_q'].includes(lead.last_step)) return 'not_feedback';
  const sentFb = (await query(`SELECT sent_at FROM nurture_sends WHERE passport_id = $1 AND step = 'fb'`, [lead.id]))[0];
  if (!sentFb || Date.now() - new Date(sentFb.sent_at).getTime() > 14 * 86400000) return 'not_feedback';
  if (await alreadyBought(lead)) return 'not_feedback';
  const text = String(body || '').trim().slice(0, 1000);
  const row = (await query('SELECT * FROM feedback_answers WHERE passport_id = $1', [lead.id]))[0];
  const send = async (step, message) => {
    const result = await sendCustomerSms({ cityId, name: lead.name, email: lead.email, phone: lead.phone, message, kind: `nurture_${step}` });
    await query(`INSERT INTO nurture_sends (passport_id, step, channel, result) VALUES ($1, $2, 'sms', $3) ON CONFLICT (passport_id, step) DO NOTHING`, [lead.id, step, String(result).slice(0, 200)]);
    await logEvent(String(result).startsWith('error') ? 'nurture_failed' : 'nurture_sent', { passport: lead.id, step, result: String(result).slice(0, 120) });
    return result;
  };
  if (lead.last_step === 'fb' && !row?.picks) {
    const picks = feedbackPicks(text);
    if (!picks.length) {
      // No number: keep what they wrote as their answer, and let a person see it (could be a question)
      await query(`INSERT INTO feedback_answers (passport_id, city, event, answer, answer_at) VALUES ($1, $2, $3, $4, now())
        ON CONFLICT (passport_id) DO UPDATE SET answer = COALESCE(feedback_answers.answer || E'\n', '') || EXCLUDED.answer, answer_at = now()`, [lead.id, cityId, lead.event, text]);
      await feedbackToSlack(lead, cityId, contactId, [`Wrote back (no number): "${text.slice(0, 500)}"`]);
      // Wrote that it didn't seem legit: the 50% off "legit" reply (Sam, Dec 14; was the free book)
      if (LEGIT_WORDS.test(text)) { const reply = await nextDealReply(lead, cityId, [3]); return send(reply.step, reply.text); }
      return 'saved_no_number';
    }
    await query(`INSERT INTO feedback_answers (passport_id, city, event, picks, picks_raw, picks_at) VALUES ($1, $2, $3, $4, $5, now())
      ON CONFLICT (passport_id) DO UPDATE SET picks = EXCLUDED.picks, picks_raw = EXCLUDED.picks_raw, picks_at = now()`, [lead.id, cityId, lead.event, picks.join(','), text]);
    await logEvent('feedback_picks', { passport: lead.id, city: cityId, picks: picks.join(',') });
    // "50% off our next coupon book" (Sam, Dec 14; lib/next-deal.js). 1, 3, 4 or several numbers: a 50%-off reply
    // and they're on the next-deal list. 5 alone: "What held you back?", then the 50% thank-you. 2 alone: referral link.
    const reply = await nextDealReply(lead, cityId, picks);
    await feedbackToSlack(lead, cityId, contactId, [`Picked *${pickWords(picks)}*${reply.note ? ` (${reply.note})` : ''}`]);
    return send(reply.step, reply.text);
  }
  if (lead.last_step === 'fb_q') {
    await query(`UPDATE feedback_answers SET answer = COALESCE(answer || E'\n', '') || $2, answer_at = now() WHERE passport_id = $1`, [lead.id, text]);
    await logEvent('feedback_answer', { passport: lead.id, city: cityId });
    const picks = String(row?.picks || '').split(',').filter(Boolean).map(Number);
    await feedbackToSlack(lead, cityId, contactId, [`${picks.length ? `Picked ${pickWords(picks)}. ` : ''}Answered the follow-up: "${text.slice(0, 500)}"`]);
    // After "What held you back?" (or an older follow-up question): the 50% off thank-you and the next-deal list,
    // unless their only pick was 2 (not enough spots), who get the plain thank-you
    if (picks.length && picks.every((n) => n === 2)) return send('fb_thx', feedbackThanks(lead));
    await addToList({ city: cityId, phone: lead.phone, name: lead.name, email: lead.email, passportId: lead.id, fromEvent: lead.event, source: 'feedback', picks: picks.join(',') });
    return send('fb_thx', dealReply('thanks', { name: lead.name, names: comingNext(cityId, { except: lead.event }) }));
  }
  return 'not_feedback';
}

async function leadByPhone(cityId, phone) {
  const ten = digits10(phone);
  if (ten.length !== 10) return null;
  await ensureTables();
  const rows = await query(
    `SELECT p.*, (SELECT n.step FROM nurture_sends n WHERE n.passport_id = p.id AND n.channel = 'sms' ORDER BY n.sent_at DESC LIMIT 1) AS last_step
       FROM passports p WHERE p.source = 'free' AND p.city = $1 AND right(regexp_replace(COALESCE(p.phone, ''), '\\D', '', 'g'), 10) = $2
      ORDER BY p.created_at DESC LIMIT 1`, [cityId, ten]);
  return rows[0] || null;
}

// A reply that asks for the coupon ("coupon", "Coupon please", "send my coupon"): at most 160 characters
// Asks only; anything else or a problem ("my coupon didn't work") still goes to a person in Slack.
// Tightened (Sam, Dec 22): every word has to belong in a request, so "Love the coupons!" and "The coupon was great"
// no longer get a link.
const ASK_WORDS = new Set('a an the my our your that this it me i id you u to for of and hi hey hello yes yeah yep ok okay sure please pls plz thanks thank send sent resend text txt get have want need like would can could may again now link links code one new free bitebook sam wing wings'.split(' '));
const asksFor = (body, word) => {
  const words = String(body || '').toLowerCase().replace(/['’]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  // "like" and "thanks" alone aren't asking: "I like the coupon", "Thanks for the coupon"
  if (/\b(like|thanks|thank)\b/.test(words.join(' ')) && !/\b(please|pls|plz|send|resend|text|txt|get|need|want|would|id)\b/.test(words.join(' '))) return false;
  return words.length <= 10 && words.some((w) => word.test(w)) && words.every((w) => word.test(w) || ASK_WORDS.has(w));
};
const isCouponAsk = (body) => asksFor(body, /^coupons?$/) || isCouponWord(String(body || '').trim());
// A one-word reply that's a Spanish spelling or typo of COUPON ("Cupon", "Cupón", "cupones", "copon", "Ciulon").
// Only when that word is the whole reply (emoji and punctuation aside); "coupons near Salome?" goes to a person.
// Sam, Dec 16: Spanish speakers were replying "Cupon" and getting no link.
const COUPON_WORDS = ['coupon', 'coupons', 'cupon', 'cupones', 'cupons'];
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
function isCouponWord(body) {
  const w = String(body || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z\s]/g, ' ').trim();
  if (!/^[ckq][a-z]{3,8}$/.test(w)) return false; // one word, starts like "coupon"
  return COUPON_WORDS.some((c) => editDistance(w, c) <= (w.length <= 5 ? 1 : 2));
}
// Texts the spin winner their coupon link again (they replied COUPON to a reminder). Any number of times:
// it's a reply they asked for. Returns 'sent', 'skipped_*' or an error string.
async function sendCouponAgain({ cityId, phone }) {
  const lead = await leadByPhone(cityId, phone);
  if (!lead) return 'skipped_no_lead';
  const ev = EVENTS[lead.event];
  if (!ev) return 'skipped_event';
  await loadLineups();
  // Every coupon claimed with this number (some people spin twice), newest first
  const all = (await couponsForPhone(cityId, phone)).filter((p) => p.event === lead.event);
  const list = all.length ? all : [lead];
  // Just the link (Sam, Dec 14): the coupon page itself shows when it's good. Three words in front of it,
  // since a text that's only a link looks more like spam to carriers.
  const message = list.length === 1
    ? `Here's your coupon, valid ${goodDates(lead, ev)}:\n${couponLink(list[0])}`
    : `Here are your coupons, valid ${goodDates(lead, ev)}:\n${list.map((p) => `${restaurantById(p.free_restaurant)?.name || 'Coupon'}: ${couponLink(p)}`).join('\n')}`;
  const result = await sendCustomerSms({ cityId, name: lead.name, email: lead.email, phone: lead.phone, message, kind: 'nurture_coupon_again', ref: lead.id });
  await logEvent(String(result).startsWith('error') ? 'nurture_failed' : 'nurture_sent', { passport: lead.id, step: 'coupon_again', result: String(result).slice(0, 120) });
  return result;
}

// SWAP reply (Dec 15). Their newest coupon this event, if unused and never swapped: a link to the pick page in swap mode.
// Already swapped: just their coupon link again. Used, or anything odd: not answered here (goes to Slack).
// "Swap", "can I swap please", or a short "Swap for Kickin Chicken" (they pick on the page). Not "Swap didn't work".
const isSwapAsk = (body) => { const t = String(body || '').trim(); return asksFor(t, /^swap$/) || (t.length <= 40 && /^\W*swap\s+(it\s+)?(for|to|with)\b/i.test(t) && !/n['’]?t\b|\bnot\b|work|\?/i.test(t)); };
// The whole reply is the keyword, give or take "yes" and "please". A sentence that only mentions one isn't.
const onlyKeyword = (body) => (String(body || '').trim().match(/^\W*(?:(?:yes|yeah|yep|ok|okay)\W+)?(swap|coupons?|book)(?:\W+(?:please|pls|plz))?\W*$/i)?.[1] || '').toLowerCase().replace(/^coupons$/, 'coupon');
// A yes and nothing else that changes it: "Yes", "yeah", "yes please", "Yes it is", "yes too far". Not "Yes I went Friday".
const PLAIN_YES = /^\W*(?:y|ya|yah|yes+|yeah+|yea|yep|yup|sure|ok|okay|please)(?:\W+(?:please|pls|plz|it is|it'?s|it’s|way|too far(?: away)?|far|sure))*\W*$/i;
const isPlainYes = (body) => { const t = String(body || '').trim(); return !!t && (PLAIN_YES.test(t) || /^(👍|👌|✅)[\u{1F3FB}-\u{1F3FF}\uFE0F]?$/u.test(t)); };
async function handleKeywordReply({ cityId, phone, body }) {
  const word = onlyKeyword(body) || (isCouponWord(body) ? 'coupon' : '');
  if (word === 'book') return (await sendBooksByText({ cityId, phone })) === 'sent' ? 'books_by_text_sent' : 'not_keyword';
  if (word === 'coupon') return (await sendCouponAgain({ cityId, phone })) === 'sent' ? 'coupon_again_sent' : 'not_keyword';
  if (word !== 'swap') {
    if (!isPlainYes(body)) return 'not_keyword';
    // Only while the swap offer is the last text they got, and only if they don't have the swap link yet:
    // an "ok" after we send the link isn't another ask
    const lead = await leadByPhone(cityId, phone);
    if (lead?.last_step !== 'v2_unused' || to_has(lead, 'swapped_at')) return 'not_keyword';
    if (await swapLinkSent(cityId, phone, '30 days')) return 'not_keyword';
  }
  const sw = await sendSwapLink({ cityId, phone });
  return sw === 'sent' || sw === 'coupon_again_sent' ? `swap_${sw}` : 'not_keyword';
}
const swapLinkSent = async (cityId, phone, within) => !!(await query(`SELECT 1 FROM sms_log WHERE kind = 'nurture_swap_link' AND city = $1 AND phone10 = $2
  AND sent_at > now() - $3::interval LIMIT 1`, [cityId, digits10(phone), within]).catch(() => []))[0];
async function sendSwapLink({ cityId, phone }) {
  const lead = await leadByPhone(cityId, phone);
  if (!lead) return 'skipped_no_lead';
  const ev = EVENTS[lead.event];
  if (!ev || Date.now() >= eventWindow(lead.city, ev.id).end.getTime()) return 'skipped_event';
  const p = (await couponsForPhone(cityId, phone)).find((x) => x.event === lead.event) || lead;
  if (to_has(p, 'swapped_at')) return (await sendCouponAgain({ cityId, phone })) === 'sent' ? 'coupon_again_sent' : 'skipped';
  const used = await query(`SELECT 1 FROM coupons WHERE passport_id = $1 AND redeemed_at IS NOT NULL LIMIT 1`, [p.id]);
  if (used.length) return 'skipped_used';
  // "Yes" and "Swap" sent seconds apart: one link, not two
  if (await swapLinkSent(cityId, phone, '2 minutes')) return 'sent';
  const message = `Here you go! Tap a new spot and your coupon switches to it.\ngetbitebook.com/pick/${ev.slug}/${p.city}?swap=${couponSlug(p)}`;
  const result = await sendCustomerSms({ cityId, name: p.name, email: p.email, phone: p.phone, message, kind: 'nurture_swap_link', ref: p.id });
  await logEvent(String(result).startsWith('error') ? 'nurture_failed' : 'nurture_sent', { passport: p.id, step: 'swap_link', result: String(result).slice(0, 120) });
  return String(result).startsWith('error') ? result : 'sent';
}
const to_has = (p, k) => p && p[k] != null && p[k] !== '';

// Free coupons claimed with this phone number in this city (not voided, not test), newest first
async function couponsForPhone(cityId, phone) {
  return query(`SELECT * FROM passports WHERE source = 'free' AND is_test = 0 AND to_jsonb(passports)->>'voided_at' IS NULL AND city = $1
    AND right(regexp_replace(COALESCE(phone, ''), '\\D', '', 'g'), 10) = $2 ORDER BY created_at DESC`, [cityId, digits10(phone)]);
}

// ---------------------------------------------------------------- coupon by email when links are blocked (Sam, Dec 14)
// They replied COUPON and the carrier blocked our text with the link too: links to that number don't get through.
// One text with no link asks for their email (or, if we already have one, says we emailed it there again).
// When they reply with an email address: it's saved on their coupons, each coupon email goes out, and a short
// no-link thank-you confirms it. Anything else they write goes to #customer-replies as usual.
const EMAIL_IN_TEXT = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const maskEmail = (e) => String(e).replace(/^(.)[^@]*(@.*)$/, '$1•••$2');
async function sendEmailAsks() {
  const rows = await query(`SELECT p.*, l.phone10 AS log_phone FROM sms_log l JOIN passports p ON p.id = l.ref
    WHERE l.kind = 'nurture_coupon_again' AND l.error LIKE '%30007%' AND l.sent_at > now() - interval '3 days'
      AND NOT EXISTS (SELECT 1 FROM nurture_sends n JOIN passports q ON q.id = n.passport_id WHERE n.step = 'email_ask'
        AND q.city = p.city AND right(regexp_replace(COALESCE(q.phone, ''), '\\D', '', 'g'), 10) = l.phone10)
    ORDER BY l.sent_at LIMIT 30`).catch(() => []);
  const out = [];
  const seen = new Set();
  for (const p of rows) {
    const key = `${p.city}|${p.log_phone}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!textingHours(p.city)) continue;
    const claim = await query(`INSERT INTO nurture_sends (passport_id, step, channel, result) VALUES ($1, 'email_ask', 'sms', 'sending') ON CONFLICT DO NOTHING RETURNING passport_id`, [p.id]);
    if (!claim.length) continue;
    const coupons = await couponsForPhone(p.city, p.phone);
    // An email we already have for this number, from any coupon in any city (e.g. a Nashville claim with an email)
    const email = coupons.map((c) => c.email).find(Boolean) || (await query(`SELECT email FROM passports WHERE email IS NOT NULL AND email <> ''
      AND right(regexp_replace(COALESCE(phone, ''), '\\D', '', 'g'), 10) = $1 ORDER BY created_at DESC LIMIT 1`, [digits10(p.phone)]))[0]?.email;
    let result;
    if (!canText(p)) {
      result = 'skipped_cant_text'; // replied STOP or the number is dead: they're off the list, nothing to do
    } else if (email) {
      for (const c of coupons) await sendStep({ ...c, email: c.email || email }, 'em1').catch(() => {});
      result = await sendCustomerSms({ cityId: p.city, name: p.name, email, phone: p.phone, kind: 'nurture_email_ask', ref: p.id,
        message: `Sorry ${first(p.name)}, your carrier keeps blocking our texts with links. I just emailed your coupon${coupons.length > 1 ? 's' : ''} to ${maskEmail(email)} instead. – Sam` });
    } else {
      result = await sendCustomerSms({ cityId: p.city, name: p.name, email: '', phone: p.phone, kind: 'nurture_email_ask', ref: p.id,
        message: `Sorry ${first(p.name)}, your carrier keeps blocking our texts with links. What's a good email? I'll send your coupon${coupons.length > 1 ? 's' : ''} there right away. – Sam` });
    }
    await query(`UPDATE nurture_sends SET result = $2, sent_at = now() WHERE passport_id = $1 AND step = 'email_ask'`, [p.id, String(result).slice(0, 300)]);
    await logEvent('coupon_email_ask', { passport: p.id, city: p.city, result: String(result).slice(0, 120) });
    out.push(String(result).slice(0, 30));
  }
  return out;
}

// Their reply to the email ask. Returns 'not_email_reply' when it isn't one (normal handling goes on).
async function handleEmailReply({ cityId, phone, body }) {
  const m = String(body || '').match(EMAIL_IN_TEXT);
  if (!m) return 'not_email_reply';
  const coupons = await couponsForPhone(cityId, phone);
  if (!coupons.length) return 'not_email_reply';
  const ids = coupons.map((c) => c.id);
  const asked = (await query(`SELECT 1 FROM nurture_sends WHERE step = 'email_ask' AND passport_id = ANY($1) AND sent_at > now() - interval '7 days'`, [ids]))[0];
  if (!asked) return 'not_email_reply';
  const email = m[0].toLowerCase().replace(/[.,;:]+$/, '');
  await query(`UPDATE passports SET email = $2 WHERE id = ANY($1) AND (email IS NULL OR email = '')`, [ids, email]);
  const results = [];
  for (const c of coupons) {
    const r = await sendStep({ ...c, email }, 'em1').catch((e) => `error: ${String(e.message || e).slice(0, 80)}`);
    await query(`UPDATE nurture_sends SET result = $2, sent_at = now() WHERE passport_id = $1 AND step = 'em1'`, [c.id, String(r).slice(0, 200)]);
    results.push(String(r));
  }
  await logEvent('coupon_emailed_on_reply', { city: cityId, coupons: ids.length, results: results.map((r) => r.slice(0, 30)).join(',') });
  if (!results.includes('sent')) return 'slack_email_failed'; // goes to #customer-replies so a person sees the address
  const lead = coupons[0];
  const thx = await sendCustomerSms({ cityId, name: lead.name, email, phone: lead.phone, kind: 'nurture_email_thx', ref: lead.id,
    message: `Thanks ${first(lead.name)}! Just sent ${coupons.length > 1 ? 'them' : 'it'} to your inbox.` });
  await query(`INSERT INTO nurture_sends (passport_id, step, channel, result) VALUES ($1, 'email_thx', 'sms', $2) ON CONFLICT (passport_id, step) DO UPDATE SET result = EXCLUDED.result, sent_at = now()`, [lead.id, String(thx).slice(0, 200)]);
  return 'coupon_emailed';
}

// ---------------------------------------------------------------- coupon book buyers (Sam, Dec 14)
// Right after their coupon book email goes out: one text saying it's in their email, offering it by text too.
// Phone: the one on the order, else the phone from their spin claim (same email). Once per order. Replying BOOK
// texts the link to each of their books (getbitebook.com/coupon/<name>-<code>).
export async function sendBookText(passports) {
  const p = passports?.[0];
  if (!p || p.source === 'free' || Number(p.is_test) === 1) return 'skipped';
  const ev = EVENTS[p.event];
  if (!ev || !CITIES[p.city]) return 'skipped_event';
  let phone = digits10(p.phone);
  let textOk = String(p.text_ok) !== '0';
  if (phone.length !== 10 && p.email) {
    const lead = (await query(`SELECT phone, text_ok FROM passports WHERE source = 'free' AND lower(email) = lower($1) AND COALESCE(phone, '') <> ''
      ORDER BY created_at DESC LIMIT 1`, [p.email]))[0];
    if (lead) { phone = digits10(lead.phone); textOk = String(lead.text_ok) !== '0'; }
  }
  if (phone.length !== 10 || !textOk) return 'skipped_no_phone';
  if (!textingHours(p.city)) return 'skipped_quiet_hours'; // the 15-minute job sends it once texting hours start
  await ensureTables();
  const claim = await query(`INSERT INTO nurture_sends (passport_id, step, channel, result) VALUES ($1, 'book_txt', 'sms', 'sending')
    ON CONFLICT DO NOTHING RETURNING passport_id`, [p.id]);
  if (!claim.length) return 'skipped_already';
  const book = passports.length > 1 ? `${passports.length} ${ev.name} coupon books` : `the ${ev.name} coupon book`;
  const many = passports.length > 1;
  const win = eventWindow(p.city, ev.id);
  const toStart = win.start.getTime() - Date.now();
  const when = toStart <= 0 ? `${ev.name} has started` : toStart <= 86400000 ? `${ev.name} starts tomorrow` : `${ev.name} starts ${String(ev.datesLabel || '').split(/\s*[–-]\s*/)[0].replace(/,\s*\d{4}/, '')}`;
  const message = `Hi ${first(p.name)}, it's Sam from BiteBook. Thanks for getting ${book}!\n\n${when}, and your book${many ? 's are' : ' is'} in your email.\n\nWant the link${many ? 's' : ''} by text? Reply BOOK.`; // (Will, Dec 15)
  const result = await sendCustomerSms({ cityId: p.city, name: p.name, email: p.email, phone, message, kind: 'book_txt' });
  await query(`UPDATE nurture_sends SET result = $2, sent_at = now() WHERE passport_id = $1 AND step = 'book_txt'`, [p.id, String(result).slice(0, 300)]);
  return result;
}
const isBookAsk = (body) => asksFor(body, /^(books?|coupons?)$/) && /\bbooks?\b/i.test(String(body));
// Reply BOOK: text the link to every coupon book they bought for a current event (matched by the book text's phone)
async function sendBooksByText({ cityId, phone }) {
  const ten = digits10(phone);
  if (ten.length !== 10) return 'skipped_phone';
  // Every buyer text (book text, reminders) asks for BOOK: find their order by phone (order phone, else spin-claim phone)
  const buyers = await query(`SELECT p.* FROM passports p WHERE p.source <> 'free' AND p.free_restaurant IS NULL AND p.city = $1
    AND to_jsonb(p)->>'voided_at' IS NULL AND p.created_at > now() - interval '120 days' ORDER BY p.created_at DESC`, [cityId]);
  const order = [];
  for (const p of buyers) {
    const ev = EVENTS[p.event];
    if (!ev || Date.now() >= eventWindow(p.city, ev.id).end.getTime()) continue;
    let ph = digits10(p.phone);
    if (ph !== ten && p.email) ph = digits10((await query(`SELECT phone FROM passports WHERE source = 'free' AND lower(email) = lower($1) AND COALESCE(phone, '') <> '' ORDER BY created_at DESC LIMIT 1`, [p.email]))[0]?.phone);
    if (ph === ten) { order.push(p); break; }
  }
  if (!order.length) return 'skipped_no_book';
  const books = await query(`SELECT * FROM passports WHERE order_id = $1 AND voided_at IS NULL ORDER BY book_index`, [order[0].order_id]);
  const links = books.map((b) => `getbitebook.com/coupon/${couponSlug(b)}`);
  const message = `Here's your coupon book${links.length > 1 ? 's' : ''}, ${first(order[0].name)}:\n${links.join('\n')}`;
  const result = await sendCustomerSms({ cityId, name: order[0].name, email: order[0].email, phone: ten, message, kind: 'book_by_text', ref: order[0].id });
  await logEvent(String(result).startsWith('error') ? 'nurture_failed' : 'nurture_sent', { passport: order[0].id, step: 'book_by_text', result: String(result).slice(0, 120) });
  return result;
}

// ---------------------------------------------------------------- blocked book links (Sam, Dec 14)
// They replied BOOK and the carrier blocked our text with the book link: one text with no link (no web or email
// address either: carriers can read a domain as a link) saying the book is in their email; reply EMAIL resends it.
// If that backup text is blocked too, checkDeliveries posts it to #customer-replies for a person.
const BOOK_BACKUP = (name) => `Hi ${first(name)}, it's Sam from BiteBook. Your phone carrier blocked our text with your book link. Your coupon book is also in your email. Reply EMAIL and we'll send it again.`;
const numberDead = async (phone10) => !!(await query(`SELECT 1 FROM passports WHERE sms_dead_at IS NOT NULL
  AND right(regexp_replace(COALESCE(phone, ''), '\\D', '', 'g'), 10) = $1 LIMIT 1`, [phone10]))[0];
async function sendBookLinkBackups() {
  const rows = await query(`SELECT p.*, l.phone10 AS log_phone FROM sms_log l JOIN passports p ON p.id = l.ref
    WHERE l.kind = 'book_by_text' AND l.error LIKE '%30007%' AND l.sent_at > now() - interval '3 days'
      AND NOT EXISTS (SELECT 1 FROM nurture_sends n WHERE n.passport_id = p.id AND n.step = 'book_backup')
    ORDER BY l.sent_at LIMIT 30`).catch(() => []);
  const out = [];
  for (const p of rows) {
    if (String(p.text_ok) === '0' || !textingHours(p.city)) continue;
    if (await numberDead(p.log_phone)) continue; // landline, or the carrier blocked 2 texts in a row: no more texts
    const claim = await query(`INSERT INTO nurture_sends (passport_id, step, channel, result) VALUES ($1, 'book_backup', 'sms', 'sending') ON CONFLICT DO NOTHING RETURNING passport_id`, [p.id]);
    if (!claim.length) continue;
    const result = await sendCustomerSms({ cityId: p.city, name: p.name, email: p.email, phone: p.log_phone, message: BOOK_BACKUP(p.name), kind: 'book_link_backup', ref: p.id });
    await query(`UPDATE nurture_sends SET result = $2, sent_at = now() WHERE passport_id = $1 AND step = 'book_backup'`, [p.id, String(result).slice(0, 300)]);
    await logEvent('book_link_backup', { passport: p.id, city: p.city, result: String(result).slice(0, 120) });
    out.push(String(result).slice(0, 30));
  }
  return out;
}
const isEmailAsk = (body) => { const t = String(body || '').trim(); return t.length <= 25 && /\be-?mail\b/i.test(t) && !/@|n't|\bnot\b|\?/i.test(t); };
// Reply EMAIL (only after the backup text, within 7 days): their coupon book email again, once, then a short thank-you
async function emailBookAgain({ cityId, phone }) {
  const ten = digits10(phone);
  if (ten.length !== 10) return 'skipped_phone';
  const p = (await query(`SELECT p.* FROM sms_log l JOIN passports p ON p.id = l.ref
    WHERE l.kind = 'book_link_backup' AND l.city = $1 AND l.phone10 = $2 AND l.sent_at > now() - interval '7 days'
    ORDER BY l.sent_at DESC LIMIT 1`, [cityId, ten]))[0];
  if (!p) return 'skipped_no_backup';
  const claim = await query(`INSERT INTO nurture_sends (passport_id, step, channel, result) VALUES ($1, 'book_reemail', 'email', 'sending') ON CONFLICT DO NOTHING RETURNING passport_id`, [p.id]);
  if (!claim.length) return 'skipped_already'; // asked twice: a person answers (#customer-replies)
  const { emailOrder } = await import('./delivery.js');
  const r = await emailOrder(p.order_id, { force: true }).catch((e) => ({ status: `error: ${String(e.message || e).slice(0, 80)}` }));
  await query(`UPDATE nurture_sends SET result = $2, sent_at = now() WHERE passport_id = $1 AND step = 'book_reemail'`, [p.id, String(r.status).slice(0, 200)]);
  await logEvent('book_emailed_again', { passport: p.id, city: cityId, result: String(r.status).slice(0, 60) });
  if (r.status !== 'sent') return 'slack_email_failed';
  await sendCustomerSms({ cityId, name: p.name, email: p.email, phone: ten, kind: 'book_reemail_thx', ref: p.id,
    message: `Done ${first(p.name)}! Just sent your coupon book to your email again.` });
  return 'sent';
}

// The list + map text, once per lead, only after text 1 (within 10 days) and only if they haven't bought
async function sendListReply({ cityId, phone }) {
  const ten = digits10(phone);
  if (ten.length !== 10) return 'skipped_phone';
  await ensureTables();
  const rows = await query(
    `SELECT p.* FROM passports p JOIN nurture_sends n ON n.passport_id = p.id AND n.step = 'sms1' AND n.sent_at > now() - interval '10 days'
      WHERE p.source = 'free' AND p.city = $1 AND right(regexp_replace(COALESCE(p.phone, ''), '\\D', '', 'g'), 10) = $2
        AND NOT EXISTS (SELECT 1 FROM nurture_sends l WHERE l.passport_id = p.id AND l.step = 'list')
      ORDER BY p.created_at DESC LIMIT 1`, [cityId, ten]);
  const p = rows[0];
  if (!p) return 'skipped_not_after_text1';
  if (await alreadyBought(p)) return 'skipped_bought';
  const ev = EVENTS[p.event];
  // Load the restaurant lineups first: on a fresh server the restaurant can't be found until they're loaded
  // (Katherine's "Okay" on Dec 7 went to Slack instead of getting the list because of this)
  await loadLineups();
  const restaurant = restaurantById(p.free_restaurant);
  if (!ev || !restaurant) return 'skipped_missing';
  const facts = await cityFacts(CITIES[cityId], ev);
  const result = await sendCustomerSms({ cityId, name: p.name, email: p.email, phone: p.phone, message: listText({ p, ev, restaurant, facts }), kind: 'nurture_list' });
  await query(`INSERT INTO nurture_sends (passport_id, step, channel, result) VALUES ($1, 'list', 'sms', $2) ON CONFLICT (passport_id, step) DO NOTHING`, [p.id, String(result).slice(0, 200)]);
  await logEvent(String(result).startsWith('error') ? 'nurture_failed' : 'nurture_sent', { passport: p.id, step: 'list', result: String(result).slice(0, 120) });
  return result;
}

// Someone texted STOP (GHL already stops texting them): note which of our texts they got last, so the daily
// report shows where we lose the most people.
// They texted START after opting out: Do Not Disturb off in GHL, back on the text list here, one confirmation.
async function resumeTexts({ cityId, phone, contactId, name }) {
  const ten = digits10(phone);
  if (ten.length !== 10) return 'skipped_phone';
  const { setSmsDnd, sendCustomerSms: send } = await import('./ghl.js');
  const off = await setSmsDnd({ cityId, contactId, phone, on: false });
  await query(`UPDATE passports SET text_ok = 1 WHERE source = 'free' AND city = $1 AND right(regexp_replace(COALESCE(phone, ''), '\\D', '', 'g'), 10) = $2`, [cityId, ten]).catch(() => {});
  const sent = await send({ cityId, name, phone, kind: 'start_confirm', message: START_CONFIRM });
  await logEvent('sms_start', { city: cityId, dnd: String(off), confirm: String(sent).slice(0, 60) });
  return 'start_recorded';
}

async function recordStop(cityId, phone) {
  const ten = digits10(phone);
  if (ten.length !== 10) return 'skipped_phone';
  await ensureTables();
  const rows = await query(
    `SELECT p.id, (SELECT n.step FROM nurture_sends n WHERE n.passport_id = p.id AND n.channel = 'sms' ORDER BY n.sent_at DESC LIMIT 1) AS step
       FROM passports p WHERE p.source = 'free' AND p.city = $1 AND right(regexp_replace(COALESCE(p.phone, ''), '\\D', '', 'g'), 10) = $2
      ORDER BY p.created_at DESC LIMIT 1`, [cityId, ten]);
  if (!rows[0]) return 'skipped_not_a_lead';
  const step = rows[0].step || 'cpn'; // nothing of ours yet: the coupon text
  await query('INSERT INTO sms_stops (passport_id, step) VALUES ($1, $2)', [rows[0].id, step]);
  // Off the text list on our side too (every coupon on this number in this city), not only in GHL
  await query(`UPDATE passports SET text_ok = 0 WHERE source = 'free' AND city = $1 AND right(regexp_replace(COALESCE(phone, ''), '\\D', '', 'g'), 10) = $2`, [cityId, ten]);
  await logEvent('nurture_stop', { passport: rows[0].id, step });
  return 'stop_recorded';
}

// STOP replies per text, all time: [{ step, stops, sent }]
async function stopRates() {
  return query(`SELECT n.step, count(*) FILTER (WHERE n.result IN ('sent','ok')) AS sent,
      (SELECT count(*) FROM sms_stops s WHERE s.step = n.step) AS stops
    FROM nurture_sends n WHERE n.channel = 'sms' GROUP BY n.step`).catch(() => []);
}

// ---------------------------------------------------------------- the daily run
// Newest leads first: yesterday's spinners are the warmest, so their 1-day text must not wait behind a backlog.
// The run stops itself before the function time limit (budgetMs) and reports how many are still due, so a big
// backlog spreads over a few days instead of the whole run being cut off with nothing recorded.
// Catch-up runs (asOf set): the same run again 20 and 40 minutes after noon, for anyone the noon run didn't reach
// (1,000-message cap or the time limit). They only send what was already due at noon (asOf = the noon run's time),
// so cadences don't change: someone who becomes due at 12:20 still waits for tomorrow's noon run. Anything sent
// or tried since noon counts as done, so nobody gets two messages in a day and failed texts are not retried
// until the next day (same as before).
// The new flow's next text for this lead today, or null. Event reminders and the redeem texts go to every lead;
// v2_more and the end-of-event feedback text only to leads who claimed after NURTURE_V2_FROM.
const H = 3600000;
const VISIT_OFFER_FROM = Date.parse('2026-12-22T00:00:00Z');
export function v2Due(p, { now, win, done, ageHours, facts, lineup, redeemedAt, rated, lastSmsAt, rateSentAt }) {
  if (!canText(p)) return null;
  const isNew = isV2Lead(p);
  const start = win.start.getTime();
  const end = win.end.getTime();
  if (lastSmsAt && now - lastSmsAt < 20 * H) return null; // one follow-up text a day
  if (now >= end) return isNew && !done.has(FB.id) && now < end + 4 * 24 * H ? { step: FB.id } : null;
  const redeemed = !!redeemedAt;
  if (!redeemed && !done.has('v2_eve') && start > now && start - now <= 30 * H) return { step: 'v2_eve' };
  if (!redeemed && !done.has('v2_day') && now >= start && now < start + 24 * H) return { step: 'v2_day' };
  // One week left (from 7 days before the last day), not redeemed (Sam, Dec 15)
  if (!redeemed && !done.has('v2_week') && now >= end - 8 * 24 * H && ageHours >= 48) return { step: 'v2_week' };
  if (!SWAP_HOLD[p.event] && swapSlotOpen(p, now) && !redeemed && !done.has('v2_unused') && !done.has('v2_week') && now >= start + 4 * 24 * H && now < end - 8 * 24 * H && (ageHours >= 72 || claimedBySwapCutoff(p))) /* day 5, swap offer (Sam, Dec 16) */ return { step: 'v2_unused' };
  // They got the rating question, never answered it: the sell text, once, the next day
  // Only for leads who got the old 1-5 question; the new visit text is already the offer (Dec 21)
  if (done.has('v2_rate') && !rated && !done.has('v2_sell') && rateSentAt && rateSentAt < VISIT_OFFER_FROM && now - rateSentAt >= 18 * H) return { step: 'v2_sell' };
  if (isNew && !done.has('v2_more') && now < start && lineup && facts) {
    const newSpots = newSpotsSince(facts, lineup);
    if (newSpots.length >= MORE.min) return { step: 'v2_more', newSpots };
  }
  return null;
}

export async function runNurture({ limit = 1000, dryRun = false, budgetMs = 270000, channels = ['email', 'sms'], asOf = null, city = null } = {}) {
  const started = Date.now();
  await ensureTables();
  await loadLineups();
  const leads = await query(
    `SELECT p.* FROM passports p
      WHERE p.source = 'free' AND p.is_test = 0 AND to_jsonb(p)->>'voided_at' IS NULL
        AND p.created_at > now() - interval '75 days' AND ($1::text IS NULL OR p.city = $1::text)
      ORDER BY p.created_at DESC`, [city]);
  const sent = {};
  const lastAt = {};
  const asOfMs = asOf ? new Date(asOf).getTime() : null;
  const lastSmsAt = {}; // last text of any kind (coupon text included): the new flow sends at most one a day
  const sentAt = {};
  for (const r of await query('SELECT passport_id, step, channel, sent_at, result FROM nurture_sends')) {
    const sinceNoon = asOfMs && new Date(r.sent_at).getTime() >= asOfMs; // catch-up run: already handled today
    if (!sinceNoon && isRetryable(r.result, r.sent_at)) continue; // temporary failure last time: still due
    (sent[r.passport_id] ||= new Set()).add(r.step);
    const t = new Date(r.sent_at).getTime();
    if (!lastAt[r.passport_id] || t > lastAt[r.passport_id]) lastAt[r.passport_id] = t;
    if (r.channel === 'sms' && (!lastSmsAt[r.passport_id] || t > lastSmsAt[r.passport_id])) lastSmsAt[r.passport_id] = t;
    sentAt[`${r.passport_id}|${r.step}`] = t;
  }
  // One text a day per phone number, not per coupon: someone who claimed two coupons gets one text (Sam, Dec 14)
  // Keyed by number across all cities: the same person can claim in two cities and hear from both lines
  const phoneOf = {};
  for (const r of await query(`SELECT id, phone FROM passports WHERE source = 'free' AND phone IS NOT NULL AND created_at > now() - interval '80 days'`)) {
    const ph = digits10(r.phone); if (ph.length === 10) phoneOf[r.id] = ph;
  }
  const lastSmsByPhone = {};
  for (const [id, t] of Object.entries(lastSmsAt)) { const k = phoneOf[id]; if (k && (!lastSmsByPhone[k] || t > lastSmsByPhone[k])) lastSmsByPhone[k] = t; }
  const lastSmsFor = (p) => Math.max(lastSmsAt[p.id] || 0, lastSmsByPhone[phoneOf[p.id]] || 0) || undefined;
  // New flow (off until NURTURE_V2_FROM is set): who redeemed their free coupon, and who answered the rating text
  const v2 = v2From() !== null;
  const redeemedAt = {};
  const rated = new Set();
  if (v2) {
    for (const r of await query('SELECT passport_id, min(redeemed_at) AS at FROM coupons WHERE redeemed_at IS NOT NULL GROUP BY 1')) redeemedAt[r.passport_id] = new Date(r.at).getTime();
    for (const r of await query('SELECT passport_id FROM redeem_feedback')) rated.add(r.passport_id);
  }
  const out = { checked: leads.length, due: 0, sent: [], skipped: 0, bought: 0, remaining: 0, timedOut: false, waitingForText: 0 };
  const now = asOfMs || Date.now();
  const factsCache = {};
  const factsFor = (p, ev) => (factsCache[`${p.city}|${p.event}`] ||= cityFacts(CITIES[p.city], ev));
  // The lineup when we first saw each lead, for the "we've added more restaurants" email
  const lineups = {};
  for (const r of await query('SELECT passport_id, keys FROM nurture_lineup')) {
    try { lineups[r.passport_id] = JSON.parse(r.keys); } catch { /* ignore a bad row */ }
  }
  const firstSeen = [];
  // Who is due a step right now (cheap checks only)
  const due = [];
  for (const p of leads) {
    const ev = EVENTS[p.event];
    const ch = noTextDay(p.city, new Date(now)) ? channels.filter((c) => c !== 'sms') : channels; // no texts Dec 24-25

    if (!ev || !CITIES[p.city]) { out.skipped++; continue; }
    const win = eventWindow(p.city, ev.id);
    const done = sent[p.id] || new Set();
    const ageHours = (now - new Date(p.created_at).getTime()) / 3600000;
    if (v2) {
      const facts = now < win.end.getTime() ? await factsFor(p, ev) : null;
      const d = v2Due(p, { now, win, done, ageHours, facts, lineup: lineups[p.id], redeemedAt: redeemedAt[p.id], rated: rated.has(p.id),
        lastSmsAt: lastSmsFor(p), rateSentAt: sentAt[`${p.id}|v2_rate`] });
      // "How was it?" after a visit still goes on Dec 24-25 (Sam, Dec 21)
      if (d && (ch.includes('sms') || d.step === 'v2_rate')) { due.push({ p, ev, ...d }); continue; }
      if (d) { out.waitingForText++; continue; }
    }
    if (now >= win.end.getTime()) { out.skipped++; continue; }
    const facts = await factsFor(p, ev);
    if (!lineups[p.id] && facts.groups?.length) firstSeen.push([p.id, JSON.stringify(lineupKeys(facts))]);
    const sinceLast = lastAt[p.id] ? (now - lastAt[p.id]) / 3600000 : Infinity;
    // New-flow leads get only the coupon email from the old steps (the new texts come from v2Due above)
    if (isV2Lead(p)) {
      if (!done.has('em1') && ch.includes('email')) due.push({ p, ev, step: 'em1' });
      continue;
    }
    const next = STEPS.find((s) => !done.has(s.id));
    if (next && ageHours >= next.minHours && sinceLast >= next.gapHours) {
      if (!ch.includes(next.id.startsWith('em') ? 'email' : 'sms')) { out.waitingForText++; continue; }
      due.push({ p, ev, step: next.id });
      continue;
    }
    // After Text 2: the feedback text, once (only for leads we can text), before the "more restaurants" messages
    const fbDone = done.has(FB.id) || !canText(p);
    if (!next && !fbDone) {
      if (sinceLast < FB.gapHours) continue;
      if (!ch.includes('sms')) { out.waitingForText++; continue; }
      due.push({ p, ev, step: FB.id });
      continue;
    }
    // Nothing else due today: the one-time "we've added more restaurants" email, if enough joined since
    // Only after the 7-day messages are all done (after Text 2) and the feedback text, so it never lands in between them
    if (!next && lineups[p.id] && !done.has(MORE.id) && ch.includes('email') && sinceLast >= MORE.gapHours) {
      const newSpots = newSpotsSince(facts, lineups[p.id]);
      if (newSpots.length >= MORE.min) due.push({ p, ev, step: MORE.id, newSpots });
    } else if (lineups[p.id] && done.has(MORE.id) && !done.has(MORE_SMS.id) && ch.includes('sms') && sinceLast >= MORE_SMS.gapHours) {
      const newSpots = newSpotsSince(facts, lineups[p.id]);
      if (newSpots.length >= MORE.min) due.push({ p, ev, step: MORE_SMS.id, newSpots });
    }
  }
  if (!dryRun) {
    for (const [id, keys] of firstSeen) {
      await query('INSERT INTO nurture_lineup (passport_id, keys) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, keys]).catch(() => {});
    }
  }
  // Texts: at most one per phone number per run, and none to a number texted in the last 20 hours (from any of its coupons)
  {
    const taken = new Set();
    for (let k = due.length - 1; k >= 0; k--) if (!String(due[k].step).startsWith('em')) {
      const d = due[k];
      const key = phoneOf[d.p.id];
      if (!key) continue;
      const last = lastSmsByPhone[key];
      if (last && now - last < 20 * H && last !== lastSmsAt[d.p.id]) { due.splice(k, 1); out.waitingForText++; }
    }
    for (const d of due) if (!String(d.step).startsWith('em') && phoneOf[d.p.id]) {
      if (taken.has(phoneOf[d.p.id])) { d.dupe = true; out.waitingForText++; } else taken.add(phoneOf[d.p.id]);
    }
    for (let k = due.length - 1; k >= 0; k--) if (due[k].dupe) due.splice(k, 1);
  }
  out.due = due.length;
  const one = async ({ p, ev, step, newSpots }) => {
    if (await alreadyBought(p)) { out.bought++; return; }
    if (dryRun) { out.sent.push({ passport: p.id, city: p.city, step }); return; }
    const result = await sendStep(p, step, { facts: await factsFor(p, ev), newSpots });
    const why = result === 'error' && !step.startsWith('em') ? (await import('./ghl.js')).lastGhlError(`nurture_${step}`) : '';
    out.sent.push({ passport: p.id, city: p.city, step, result: String(result).slice(0, 120), ...(why ? { why } : {}) });
  };
  // Texts are spread out (Sam, Dec 14): carriers filter bursts of near-identical texts from one number. Each run
  // sends at most SMS_PER_CITY_PER_RUN texts per city line; the rest wait for the next run (vercel.json: noon, then
  // every 10 minutes until 4 PM ET), so a big day goes out over an hour or more instead of ~2 minutes. Emails aren't capped.
  const SMS_PER_CITY_PER_RUN = Number(process.env.SMS_PER_CITY_PER_RUN || 40);
  const smsByCity = {};
  const isText = (d) => !String(d.step).startsWith('em');
  const now_ = due.filter((d) => {
    if (!isText(d)) return true;
    smsByCity[d.p.city] = (smsByCity[d.p.city] || 0) + 1;
    return smsByCity[d.p.city] <= SMS_PER_CITY_PER_RUN;
  });
  out.heldForNextRun = due.length - now_.length;
  const fail = (d) => (e) => out.sent.push({ passport: d.p.id, city: d.p.city, step: d.step, result: `error: ${String(e.message || e).slice(0, 100)}` });
  // Emails first: 4 at a time, at most one batch per second (well under Resend's 10/second account limit).
  const emails = now_.filter((d) => !isText(d));
  let i = 0;
  while (i < emails.length && out.sent.length < limit) {
    if (Date.now() - started > budgetMs) { out.timedOut = true; break; }
    const batchStart = Date.now();
    await Promise.all(emails.slice(i, i + 4).map((d) => one(d).catch(fail(d))));
    i += 4;
    const wait = 1000 - (Date.now() - batchStart);
    if (wait > 0 && i < emails.length) await new Promise((r) => setTimeout(r, wait));
  }
  // Then texts one at a time, taking turns between cities, evenly spread over the rest of the run (~4 minutes):
  // with 40 per city that's one text every ~6 seconds from each city's number, never back-to-back bursts.
  const byCity = {};
  for (const d of now_.filter(isText)) (byCity[d.p.city] ||= []).push(d);
  const texts = [];
  for (let k = 0; Object.values(byCity).some((l) => l[k]); k++) for (const l of Object.values(byCity)) if (l[k]) texts.push(l[k]);
  const gap = texts.length ? Math.min(8000, Math.max(1000, (budgetMs - (Date.now() - started) - 15000) / texts.length)) : 0;
  let t = 0;
  while (t < texts.length && out.sent.length < limit) {
    if (Date.now() - started > budgetMs) { out.timedOut = true; break; }
    const sendStart = Date.now();
    await one(texts[t]).catch(fail(texts[t]));
    t++;
    const wait = gap - (Date.now() - sendStart);
    if (wait > 0 && t < texts.length) await new Promise((r) => setTimeout(r, wait));
  }
  i = (emails.length - Math.max(emails.length - i, 0)) + t; // sent or attempted
  out.remaining = Math.max(now_.length - i, 0) + out.heldForNextRun;
  out.ms = Date.now() - started;
  return out;
}

// After redeeming (new flow): "How was it? Reply 1-5", about an hour after the restaurant tapped Redeem (Sam, Dec 8),
// between 10am and 9pm in the lead's own city time (8pm in Nashville: Tennessee bars marketing texts 8pm-8am; federal
// rules end at 9pm). Later redemptions get it at 10am the next day. Every lead, old or new, once.
// Runs every 15 minutes from Vercel Cron (/api/nightly?job=redeemed). Nothing happens until NURTURE_V2_FROM is set.
// Texting hours in the city's own time: 10am-9pm, 8pm in Nashville (Tennessee bars marketing texts 8pm-8am)
// No automatic texts on Christmas Eve or Christmas Day, local time (Sam, Dec 21). Replies people ask for (COUPON, SWAP, BOOK) still go.
const NO_TEXT_DAYS = ['12-24', '12-25'];
export function noTextDay(cityId, at = new Date()) {
  const md = new Intl.DateTimeFormat('en-CA', { timeZone: CITIES[cityId]?.tz || 'America/New_York', month: '2-digit', day: '2-digit' }).format(at);
  return NO_TEXT_DAYS.includes(md);
}
function textingHours(cityId, { holidayOk = false } = {}) {
  if (!holidayOk && noTextDay(cityId)) return false;
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: CITIES[cityId]?.tz || 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  return hour >= 10 && hour < (cityId === 'nashville' ? 20 : 21);
}
// Coupon book texts held back by texting hours (book emailed late at night, e.g. a kickoff send): sent here once hours start
async function catchUpBookTexts() {
  await ensureTables();
  const orders = await query(`SELECT order_id FROM passports p WHERE p.source <> 'free' AND p.is_test = 0 AND p.emailed_at > now() - interval '2 days'
      AND NOT EXISTS (SELECT 1 FROM nurture_sends n JOIN passports q ON q.id = n.passport_id WHERE n.step = 'book_txt' AND q.order_id = p.order_id)
    GROUP BY order_id LIMIT 50`);
  const out = [];
  for (const o of orders) {
    const books = await query('SELECT * FROM passports WHERE order_id = $1 ORDER BY book_index', [o.order_id]);
    out.push(String(await sendBookText(books).catch((e) => `error: ${e.message}`)).slice(0, 40));
  }
  return out;
}

// ---------------------------------------------------------------- delivery check (Sam, Dec 14)
// GHL accepts a text right away; the carrier's verdict comes later. About 45 minutes after each customer text,
// read its delivery result back from GHL (sms_log, filled by sendCustomerSms). Then:
// - number can't get texts (landline, disconnected, invalid) or the carrier blocked 2 texts in a row to it:
//   stop texting that number (passports.sms_dead_at)
// - the coupon text was blocked (30007): one backup text with no link; replying COUPON sends the link again
const DEAD_NUMBER = /\b(30003|30005|30006|21211|21614|21408)\b/;
async function checkDeliveries() {
  const { messageStatus } = await import('./ghl.js');
  const rows = await query(`SELECT * FROM sms_log WHERE checked_at IS NULL AND sent_at < now() - interval '45 minutes'
    AND sent_at > now() - interval '2 days' ORDER BY sent_at LIMIT 80`).catch(() => []);
  const out = { checked: 0, blocked: 0, dead: 0 };
  for (const r of rows) {
    let st;
    try { st = await messageStatus(r.city, r.message_id); } catch { continue; }
    const settled = /deliver|fail|undeliver|error|read/i.test(st.status) || st.error;
    if (!settled && Date.now() - new Date(r.sent_at).getTime() < 6 * H) continue; // carrier hasn't answered yet
    await query('UPDATE sms_log SET status = $2, error = $3, checked_at = now() WHERE message_id = $1', [r.message_id, st.status || 'unknown', st.error.slice(0, 300)]);
    out.checked++;
    const blocked = /30007/.test(st.error);
    if (blocked) out.blocked++;
    let dead = DEAD_NUMBER.test(st.error) ? 'not a textable number' : null;
    if (blocked && !dead) {
      const prev = (await query(`SELECT error FROM sms_log WHERE phone10 = $1 AND checked_at IS NOT NULL AND sent_at < $2 ORDER BY sent_at DESC LIMIT 1`, [r.phone10, r.sent_at]))[0];
      if (prev && /30007/.test(prev.error || '')) dead = 'carriers blocked 2 texts in a row';
    }
    // They asked for their coupon and the carrier still blocked the link: sendEmailAsks (15-minute job) asks for their email
    // The no-link backup after a blocked book link was blocked too: a person gets them their book (Slack)
    if (blocked && r.kind === 'book_link_backup') {
      const { slackReply } = await import('./slack.js');
      const p = r.ref ? (await query('SELECT name FROM passports WHERE id = $1', [r.ref]))[0] : null;
      await slackReply({ cityId: r.city, phone: r.phone10, name: p?.name, body: '(coupon book buyer: the carrier blocked our book link text and the no-link backup. Their book is in their email; please check they have it)', why: 'book_backup_blocked' }).catch(() => {});
    }
    if (dead && r.phone10) {
      const hit = await query(`UPDATE passports SET sms_dead_at = now() WHERE sms_dead_at IS NULL AND right(regexp_replace(COALESCE(phone, ''), '\\D', '', 'g'), 10) = $1 RETURNING id`, [r.phone10]);
      if (hit.length) { out.dead++; await logEvent('sms_number_dead', { city: r.city, phone: r.phone10.slice(-4), why: dead, error: st.error.slice(0, 120) }); }
    }
  }
  return out;
}
// Coupon texts the carrier blocked: one plain backup text per coupon, during texting hours (10am-9pm local)
const goodWhen = (p, ev) => `good ${goodDates(p, ev)}`;
const COUPON_BACKUP = (p) => {
  const r = restaurantById(p.free_restaurant);
  // No dates here: the aim is the reply; the COUPON reply says when it's good (Sam, Dec 14)
  return `Hi ${first(p.name)}, it's Sam from BiteBook. Your ${r?.name ? `${r.name} ` : ''}coupon is ready. Reply COUPON and I'll text you the link.`;
};
async function sendCouponBackups() {
  await loadLineups();
  const rows = await query(`SELECT p.* FROM sms_log l JOIN passports p ON p.id = l.ref
    WHERE l.kind = 'nurture_cpn' AND l.error LIKE '%30007%' AND l.sent_at > now() - interval '3 days'
      AND NOT EXISTS (SELECT 1 FROM nurture_sends n WHERE n.passport_id = p.id AND n.step = 'cpn_backup')
    LIMIT 50`).catch(() => []);
  const out = [];
  for (const p of rows) {
    if (!canText(p) || !textingHours(p.city)) continue;
    const claim = await query(`INSERT INTO nurture_sends (passport_id, step, channel, result) VALUES ($1, 'cpn_backup', 'sms', 'sending') ON CONFLICT DO NOTHING RETURNING passport_id`, [p.id]);
    if (!claim.length) continue;
    const result = await sendCustomerSms({ cityId: p.city, name: p.name, email: p.email, phone: p.phone, message: COUPON_BACKUP(p), kind: 'nurture_cpn_backup', ref: p.id });
    await query(`UPDATE nurture_sends SET result = $2, sent_at = now() WHERE passport_id = $1 AND step = 'cpn_backup'`, [p.id, String(result).slice(0, 300)]);
    out.push(String(result).slice(0, 30));
  }
  return out;
}

export async function runRedeemTexts({ dryRun = false } = {}) {
  await ensureTables();
  // Coupon books due on an event's first day (8am local) go out automatically (Sam, Dec 14)
  const books = dryRun ? null : await (await import('./delivery.js')).sendDueBooks().catch((e) => ({ error: String(e.message || e).slice(0, 120) }));
  const bookTexts = dryRun ? [] : await catchUpBookTexts().catch((e) => [`error: ${String(e.message || e).slice(0, 80)}`]);
  const deliveries = dryRun ? null : await checkDeliveries().catch((e) => ({ error: String(e.message || e).slice(0, 120) }));
  const backups = dryRun ? [] : await sendCouponBackups().catch((e) => [`error: ${String(e.message || e).slice(0, 80)}`]);
  const emailAsks = dryRun ? [] : await sendEmailAsks().catch((e) => [`error: ${String(e.message || e).slice(0, 80)}`]);
  const buyerReminders = await runBuyerReminders({ dryRun }).catch((e) => ({ error: String(e.message || e).slice(0, 120) }));
  const buyerRates = dryRun ? [] : await sendBuyerRateTexts().catch((e) => [`error: ${String(e.message || e).slice(0, 80)}`]);
  const leadEmails = await runLeadEmails({ dryRun }).catch((e) => ({ error: String(e.message || e).slice(0, 120) }));
  const bookBackups = dryRun ? [] : await sendBookLinkBackups().catch((e) => [`error: ${String(e.message || e).slice(0, 80)}`]);
  if (v2From() === null) return { off: true, books, bookTexts, deliveries, backups, emailAsks, bookBackups, buyerReminders, buyerRates, leadEmails };
  await ensureTables();
  await loadLineups();
  const rows = await query(
    `SELECT p.*, c.redeemed_at FROM passports p
       JOIN coupons c ON c.passport_id = p.id AND c.redeemed_at IS NOT NULL
      WHERE p.source = 'free' AND p.is_test = 0 AND to_jsonb(p)->>'voided_at' IS NULL
        AND c.redeemed_at > now() - interval '3 days' AND c.redeemed_at < now() - interval '1 hour'
        AND c.redeemed_at > to_timestamp($1 / 1000.0)
        AND NOT EXISTS (SELECT 1 FROM nurture_sends n WHERE n.passport_id = p.id AND n.step = 'v2_rate')`, [v2From()]);
  const out = { due: rows.length, sent: [], books, bookTexts, deliveries, backups, emailAsks, bookBackups, buyerReminders, buyerRates, leadEmails };
  for (const p of rows) {
    const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: CITIES[p.city]?.tz || 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
    if (hour < 10 || hour >= (p.city === 'nashville' ? 20 : 21) || !canText(p)) continue;
    if (await alreadyBought(p)) continue;
    if (dryRun) { out.sent.push({ passport: p.id, city: p.city }); continue; }
    out.sent.push({ passport: p.id, city: p.city, result: String(await sendStep(p, 'v2_rate')).slice(0, 120) });
  }
  return out;
}

// Replies to the rating text: 4-5 -> sell + review link, 1-3 -> "what could've made it better?", then a thank-you.
// Everything is saved in redeem_feedback and posted to #lead-feedback. Returns 'not_rate' if the reply isn't about it.
async function handleRateReply({ cityId, phone, body, contactId = '' }) {
  if (v2From() === null) return 'not_rate';
  const lead = await leadByPhone(cityId, phone);
  if (!lead || !RATE_STEPS.includes(lead.last_step)) return 'not_rate';
  const text = String(body || '').trim().slice(0, 1000);
  const restaurant = restaurantById(lead.free_restaurant);
  const where = restaurant?.name || 'their restaurant';
  const row = (await query('SELECT * FROM redeem_feedback WHERE passport_id = $1', [lead.id]))[0];
  if (lead.last_step === 'v2_rate' && row?.rating == null) {
    const rating = ratingOf(text);
    if (rating == null) {
      // No number: keep what they wrote, and let a person see it if it looks like a question
      await query(`INSERT INTO redeem_feedback (passport_id, city, event, restaurant, answer, answer_at) VALUES ($1, $2, $3, $4, $5, now())
        ON CONFLICT (passport_id) DO UPDATE SET answer = COALESCE(redeem_feedback.answer || E'\n', '') || EXCLUDED.answer, answer_at = now()`, [lead.id, cityId, lead.event, where, text]);
      await feedbackToSlack(lead, cityId, contactId, [`After using their coupon at *${where}*, wrote back (no rating): "${text.slice(0, 500)}"`]);
      return 'saved_no_rating';
    }
    await query(`INSERT INTO redeem_feedback (passport_id, city, event, restaurant, rating, rating_raw, rating_at) VALUES ($1, $2, $3, $4, $5, $6, now())
      ON CONFLICT (passport_id) DO UPDATE SET rating = EXCLUDED.rating, rating_raw = EXCLUDED.rating_raw, rating_at = now()`, [lead.id, cityId, lead.event, where, rating, text]);
    await logEvent('redeem_rating', { passport: lead.id, city: cityId, rating });
    await feedbackToSlack(lead, cityId, contactId, [`Rated *${where}* ${rating}/5${rating >= 4 ? ' (got the sell + review link)' : ''}`]);
    if (await alreadyBought(lead)) return 'rated_bought';
    return sendStep(lead, rating >= 4 ? 'v2_hi' : 'v2_lo');
  }
  if (lead.last_step === 'v2_lo') {
    await query(`UPDATE redeem_feedback SET answer = COALESCE(answer || E'\n', '') || $2, answer_at = now() WHERE passport_id = $1`, [lead.id, text]);
    await feedbackToSlack(lead, cityId, contactId, [`Rated *${where}* ${row?.rating ?? '?'}/5. What could've been better: "${text.slice(0, 500)}"`]);
    return sendStep(lead, 'v2_thx');
  }
  return 'not_rate';
}

// ---------------------------------------------------------------- tracking
// After every run: a short email to the team (Will) with what went out, what failed, and what's still due,
// including the text wording as sent. One email per run, nothing per customer.
const isOk = (r) => r === 'sent' || r === 'ok';

export function summarizeRun(out) {
  const byStep = {};
  for (const s of out.sent) {
    const b = (byStep[s.step] ||= { sent: 0, skipped: 0, failed: 0, cities: {} });
    if (isOk(s.result)) { b.sent++; b.cities[s.city] = (b.cities[s.city] || 0) + 1; }
    else if (String(s.result).startsWith('error') || s.result === 'error') b.failed++;
    else b.skipped++;
  }
  const failed = out.sent.filter((s) => String(s.result).startsWith('error') || s.result === 'error');
  return { byStep, failed };
}

export async function reportRun(out, { label = 'Daily follow-ups', alwaysSend = true } = {}) {
  const { sendTeamAlert } = await import('./email.js');
  const { byStep, failed } = summarizeRun(out);
  const totalSent = Object.values(byStep).reduce((n, b) => n + b.sent, 0);
  if (!alwaysSend && !totalSent && !failed.length) return 'nothing to report';
  const names = { em1: 'Email 1 (coupon)', sms1: 'Text 1 (day 2)', em2: 'Email 2 (day 4)', sms2: 'Text 2 (day 7)', [FB.id]: 'Feedback text (day 9)', [MORE.id]: 'More restaurants email', [MORE_SMS.id]: 'More restaurants text' };
  const rows = [...STEPS, FB, MORE, MORE_SMS].map((s) => {
    const b = byStep[s.id] || { sent: 0, skipped: 0, failed: 0, cities: {} };
    const c = Object.entries(b.cities).map(([k, v]) => `${CITIES[k]?.name || k} ${v}`).join(', ');
    return `<tr><td style="padding:6px 8px;border-bottom:1px solid #e6dcc6">${names[s.id]}</td>
      <td style="padding:6px 8px;border-bottom:1px solid #e6dcc6;text-align:center;font-weight:700">${b.sent}</td>
      <td style="padding:6px 8px;border-bottom:1px solid #e6dcc6;text-align:center;color:${b.failed ? '#C8371D' : '#5E5246'}">${b.failed}</td>
      <td style="padding:6px 8px;border-bottom:1px solid #e6dcc6;color:#5E5246;font-size:13px">${esc(c)}</td></tr>`;
  }).join('');
  const problems = [];
  if (failed.length) problems.push(`<b>${failed.length} failed.</b> First error: ${esc(String(failed[0].why || failed[0].result).slice(0, 160))}`);
  if (out.timedOut) problems.push(`Ran out of time with <b>${out.remaining}</b> still due. They go out on the next run.`);
  let textSamples = '';
  for (const step of ['sms1', 'sms2', 'fb']) {
    if (!byStep[step]?.sent) continue;
    const t = await previewText(step, out.sent.find((x) => x.step === step && isOk(x.result))?.city).catch(() => '');
    if (t) textSamples += `<p style="font-size:13px;margin:8px 0 0;padding:8px 10px;background:#F4EDDC;border-radius:8px"><b>${names[step]} as sent:</b><br>${esc(t)}</p>`;
  }
  const smsNames = { cpn: 'Coupon text', sms1: 'Text 1', list: 'Text 1 reply', sms2: 'Text 2', fb: 'Feedback text', sms_more: 'More spots text' };
  const rates = (await stopRates()).filter((r) => Number(r.sent) > 0 && smsNames[r.step]);
  const stopLine = rates.length ? `<p style="font-size:13px;margin:10px 0 0"><b>Replied STOP (all time):</b> ${rates
    .map((r) => `${smsNames[r.step]} ${r.stops} of ${r.sent} (${((100 * r.stops) / r.sent).toFixed(1)}%)`).join(' · ')}</p>` : '';
  const subject = `BiteBook ${label === 'Daily follow-ups' ? 'follow-ups' : label.toLowerCase()}: ${totalSent} sent${failed.length ? `, ${failed.length} FAILED` : ''}${out.remaining ? `, ${out.remaining} still due` : ''}`;
  const html = `<!doctype html><html><body style="margin:0;background:#FBF4E4;font-family:Helvetica,Arial,sans-serif;color:#1F1A15">
<div style="max-width:560px;margin:0 auto;padding:20px 12px">
<div style="background:#1F1A15;color:#FBF4E4;padding:14px 18px;border-radius:12px 12px 0 0;font-weight:800;font-size:20px">BiteBook <span style="float:right;color:#F2B33D;font-family:Courier,monospace;font-size:12px;line-height:26px">${esc(label.toUpperCase())}</span></div>
<div style="background:#FFFDF7;border:2px solid #1F1A15;border-top:0;border-radius:0 0 12px 12px;padding:16px 18px;font-size:15px;line-height:1.5">
<p style="margin:0 0 10px">Spin winners who haven't bought: <b>${out.checked}</b> checked · <b>${out.due}</b> due a message · <b>${totalSent}</b> sent · ${out.bought} skipped because they already bought.</p>
${problems.length ? `<p style="margin:0 0 10px;color:#C8371D">${problems.join('<br>')}</p>` : '<p style="margin:0 0 10px;color:#2E7D32">No errors.</p>'}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;border:1px solid #1F1A15">
<tr style="background:#1F1A15;color:#FBF4E4;font-family:Courier,monospace;font-size:11px"><td style="padding:6px 8px">MESSAGE</td><td style="padding:6px 8px;text-align:center">SENT</td><td style="padding:6px 8px;text-align:center">FAILED</td><td style="padding:6px 8px">BY CITY</td></tr>${rows}</table>
${textSamples}
${stopLine}
${out.waitingForText ? `<p style="font-size:13px;color:#5E5246;margin:10px 0 0">${out.waitingForText} texts wait for the late-morning run.</p>` : ''}
<p style="font-size:13px;color:#5E5246;margin:12px 0 0">Run took ${Math.round((out.ms || 0) / 1000)}s.</p>
</div></div></body></html>`;
  await sendTeamAlert({ subject, html });
  return subject;
}

// A test coupon (no real customer's data) in a city that just got messages
async function previewParts(cityId) {
  await loadLineups();
  const ev = EVENTS.wings || Object.values(EVENTS)[0];
  const city = CITIES[cityId] || CITIES.denver;
  const lineup = (await query(
    `SELECT free_restaurant FROM passports WHERE source = 'free' AND city = $1 AND free_restaurant IS NOT NULL ORDER BY created_at DESC LIMIT 1`, [city.id]))[0];
  const restaurant = restaurantById(lineup?.free_restaurant);
  if (!restaurant) return null;
  const p = { id: 'preview', name: 'Will', email: null, city: city.id, event: ev.id };
  return { ev, city, restaurant, p, facts: await cityFacts(city, ev) };
}
async function previewText(step, cityId) {
  const x = await previewParts(cityId);
  return x ? smsText(step, x) : '';
}

// Preview / test copy of em1 or em2 with live data (admin only: /api/admin?action=nurture-preview).
// Uses a made-up coupon id, so the links in a test copy open the regular pages, never a real lead's offer window.
export async function previewEmail({ cityId, step = 'em1', restaurant: pick = '', name = 'Sam', to = '', send = false, picks: picksParam = '' }) {
  await loadLineups();
  const city = CITIES[cityId];
  const ev = EVENTS.wings;
  if (!city || !ev) throw new Error('Unknown city');
  const list = restaurantsFor(cityId, ev.id);
  const want = nkey(pick);
  const restaurant = (want && list.find((r) => nkey(r.name).includes(want))) || list[Math.floor(Math.random() * list.length)];
  if (!restaurant) throw new Error('No restaurants for this city');
  const p = { id: 'preview', name, email: to, city: cityId, event: ev.id };
  const facts = await cityFacts(city, ev);
  // Texts: coupon text (cpn), text 1 (sms1), text 2 (sms2), the reply to text 1 (list). &to=<mobile>&send=1 texts it.
  if (step.startsWith('v2_')) {
    // New flow: v2_more pretends the 3 best-known spots (other than theirs) just joined
    const newSpots = step === 'v2_more' ? pickOthers(facts, cityId, restaurant, 3, [], { fullRows: false }) : [];
    const text = v2Text(step, { p, ev, restaurant, facts, newSpots });
    if (!text) throw new Error('Unknown step');
    let sent = null;
    if (send && digits10(to).length === 10) {
      sent = await sendCustomerSms({ cityId, name, phone: to, message: `[TEST] ${text}`, kind: `nurture_test_${step}` }).catch((e) => `error: ${e.message}`);
    }
    return { text, restaurant: restaurant.name, sent };
  }
  if (['cpn', 'sms1', 'sms2', 'list', 'sms_more', 'fb', 'fb_q', 'fb_thx'].includes(step)) {
    const ctx = { p, ev, restaurant, facts };
    // fb_q previews the reply to &picks=1 / 3 / 4 / 5 / 2 / 1,4 (default 1); fb_thx the 50% thank-you after "What held you back?"
    const pk = feedbackPicks(picksParam || '1');
    const text = step === 'fb_q' ? (pk.length === 1 && pk[0] === 2 ? referralReply({ name: p.name, link: 'getbitebook.com/ref/SAMABC' })
        : pk.length === 1 && pk[0] === 5 ? feedbackQuestion([5])
          : dealReply(pk.length > 1 ? 'price' : pk[0] === 3 ? 'legit' : pk[0] === 4 ? 'more' : 'price', { name: p.name, food: foodPlural(ev), names: comingNext(cityId, { except: ev.id }) }))
      : step === 'fb_thx' ? dealReply('thanks', { name: p.name, names: comingNext(cityId, { except: ev.id }) })
      : step === 'list' ? listText(ctx)
      : step === 'sms_more' ? moreText({ ...ctx, newSpots: pickOthers(facts, cityId, restaurant, 4, [], { fullRows: false }) })
      : smsText(step, ctx);
    const picture = ['list', 'sms_more', 'fb', 'fb_q', 'fb_thx'].includes(step) ? null : smsPicture(step, ctx);
    let sent = null;
    if (send && digits10(to).length === 10) {
      sent = await sendCustomerSms({ cityId, name, phone: to, message: `[TEST] ${text}`, attachments: picture, kind: `nurture_test_${step}` }).catch((e) => `error: ${e.message}`);
    }
    return { text, picture, restaurant: restaurant.name, sent };
  }
  // em_more: pretends the 4 best-known spots (other than theirs) just joined
  const newSpots = step === MORE.id ? pickOthers(facts, cityId, restaurant, 4, [], { fullRows: false }) : [];
  const msg = step === 'em2' ? menuEmail({ p, ev, city, restaurant, facts })
    : step === MORE.id ? moreEmail({ p, ev, city, restaurant, facts, newSpots })
    : couponEmail({ p, ev, city, restaurant, facts });
  let sent = null;
  if (send && to) sent = await sendEmail({ p, to, ...msg, subject: `[TEST] ${msg.subject}` }).catch((e) => `error: ${e.message}`);
  return { ...msg, restaurant: restaurant.name, sent };
}

// ---------------------------------------------------------------- "wasn't sure it was legit" flow
// Will, Dec 13-14, 2026 (messaging/LEGIT-FREE-BOOK-DEC13.md). All wording approved by Will.
//  1. A lead answers the feedback text with 3 ("Wasn't sure it was legit"), or writes something like "not sure it's
//     legit" / "scam": they get a free coupon book with their own one-use 100%-off Stripe code (legit_free).
//     Only while the event is on sale; otherwise they get the usual follow-up question.
//  2. ~15 minutes after they use the code, if they haven't replied: "what made it seem not legit at first?" (legit_fu,
//     from the 15-minute job, 10am-9pm city time, 8pm Nashville).
//  3. A number reply gets "what would've made it feel real?" (legit_fu2); 5 "Something else" gets "What was it?"
//     (legit_more). Any written answer, or the last answer, gets the thank-you (legit_thx).
// Every answer is saved in legit_feedback and posted to #lead-feedback.
const LEGIT_AUDIENCE = 'legit-feedback-free';
const LEGIT_COUPON = process.env.LEGIT_FREE_COUPON || 'EcXFJdqE'; // Stripe coupon "Legit feedback - free book (100% off)"
const LEGIT_BATCH_SENT_AT = '2026-12-13T19:45:00Z'; // the first 11 free-book texts, sent by hand on Dec 13
const LEGIT_WORDS = /\b(legit|legitimate|scam|scammy|sketchy|fake)\b|too good to be true|didn'?t trust|not trust/i;
const LEGIT_FU_CHOICES = ['Never heard of BiteBook', 'Seemed too good to be true', 'The website', 'Something else'];
const LEGIT_FU2_CHOICES = ["Reviews from people who've used it", 'Hearing from the restaurants', 'Hearing from the founder', 'Knowing why restaurants give these deals', 'Something else'];
const numbered = (list) => list.map((c, i) => `${i + 1}) ${c}`).join('\n');
const legitFreeText = (p, link) => `Hey ${first(p.name)}, it's Sam from BiteBook. Thanks for the feedback! Here's a free coupon book on us:\n${link}\n\nWhat made it seem not legit? Any feedback helps.`;
const legitText = (name) => `Hey ${first(name)}, it's Sam. Enjoy your coupon book! 🎉\n\nQuick favor: what made it seem not legit at first?\n${numbered(LEGIT_FU_CHOICES)}\n\nJust reply with a number 👍`;
const legitFu2Text = (p) => `Thanks ${first(p.name)}, that really helps!\n\nWhat would've made it feel real?\n${numbered(LEGIT_FU2_CHOICES)}\n\nJust reply with a number 👍`;
const LEGIT_MORE_TEXT = 'Got it! What was it? Even a few words helps us a lot.';

// Send one reply text in a conversation and record it as a step (once per person per step)
async function sendReplyText(lead, cityId, step, message) {
  const result = await sendCustomerSms({ cityId, name: lead.name, email: lead.email, phone: lead.phone, message, kind: `nurture_${step}` });
  await query(`INSERT INTO nurture_sends (passport_id, step, channel, result) VALUES ($1, $2, 'sms', $3) ON CONFLICT (passport_id, step) DO NOTHING`, [lead.id, step, String(result).slice(0, 200)]);
  await logEvent(String(result).startsWith('error') ? 'nurture_failed' : 'nurture_sent', { passport: lead.id, step, result: String(result).slice(0, 120) });
  return result;
}

// Not used since Dec 14 (Sam: 3 gets the 50% off next-book reply instead); kept in case the free book comes back.
// Step 1: make their one-use free code and text it. Returns the send result, or null if no offer was made
// (already offered, event not on sale, or the code couldn't be made), so the caller sends its usual reply instead.
async function offerFreeBook(lead, cityId, contactId = '') {
  const ev = EVENTS[lead.event];
  if (!ev?.onSale || !ev.slug || !canText(lead)) return null;
  const end = eventWindow(cityId, ev.id).end;
  if (Date.now() >= new Date(end).getTime()) return null;
  if ((await query(`SELECT 1 FROM nurture_sends WHERE passport_id = $1 AND step = 'legit_free'`, [lead.id])).length) return null;
  if ((await query('SELECT 1 FROM legit_feedback WHERE passport_id = $1 AND free_code IS NOT NULL', [lead.id])).length) return null;
  const { createPromotionCode } = await import('./stripe.js');
  const base = (first(lead.name).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 12) || 'BITEBOOK') + 'FREE';
  let code = null;
  for (let attempt = 0; attempt < 4 && !code; attempt++) {
    const tryCode = attempt === 0 ? base : `${base}${Math.floor(10 + Math.random() * 90)}`;
    try {
      const pc = await createPromotionCode({
        code: tryCode, coupon: LEGIT_COUPON, maxRedemptions: 1, expiresAt: Math.floor(new Date(end).getTime() / 1000),
        metadata: { audience: LEGIT_AUDIENCE, city: cityId, event: ev.id, passport_id: lead.id },
        idempotencyKey: `legit-free-${lead.id}-${attempt}`,
      });
      code = pc?.code || null;
    } catch (e) {
      if (!/already exists|in use/i.test(String(e.message))) { await logEvent('legit_code_failed', { passport: lead.id, error: String(e.message || e).slice(0, 200) }); return null; }
    }
  }
  if (!code) { await logEvent('legit_code_failed', { passport: lead.id, error: 'no free code name left' }); return null; }
  await query(`INSERT INTO legit_feedback (passport_id, city, event, free_code, offered_at, updated_at) VALUES ($1, $2, $3, $4, now(), now())
    ON CONFLICT (passport_id) DO UPDATE SET free_code = EXCLUDED.free_code, offered_at = now(), updated_at = now()`, [lead.id, cityId, ev.id, code]);
  const result = await sendReplyText(lead, cityId, 'legit_free', legitFreeText(lead, `getbitebook.com/${ev.slug}/${cityId}?code=${code}`));
  await feedbackToSlack(lead, cityId, contactId, [`Wasn't sure it was legit: sent a free coupon book (code ${code})`]);
  return result;
}

// Steps 3+: their replies to the free-book text and the follow-up questions. Works after they buy, too.
async function handleLegitReply({ cityId, phone, body, contactId = '' }) {
  const lead = await leadByPhone(cityId, phone);
  if (!lead || !LEGIT_STEPS.includes(lead.last_step)) return 'not_legit';
  const sent = (await query('SELECT sent_at FROM nurture_sends WHERE passport_id = $1 AND step = $2', [lead.id, lead.last_step]))[0];
  if (!sent || Date.now() - new Date(sent.sent_at).getTime() > 7 * 86400000) return 'not_legit';
  const text = String(body || '').trim().slice(0, 1000);
  const m = text.match(/^\s*#?\s*([1-9])\s*[).!]?\s*$/);
  const n = m ? Number(m[1]) : null;
  const save = (col, val) => query(`INSERT INTO legit_feedback (passport_id, city, event, ${col}, updated_at) VALUES ($1, $2, $3, $4, now())
    ON CONFLICT (passport_id) DO UPDATE SET ${col} = ${['why', 'detail'].includes(col) ? `COALESCE(legit_feedback.${col} || E'\\n', '') || EXCLUDED.${col}` : `EXCLUDED.${col}`}, updated_at = now()`, [lead.id, cityId, lead.event, val]);
  const thanks = () => sendReplyText(lead, cityId, 'legit_thx', feedbackThanks(lead));
  if (lead.last_step === 'legit_fu' && n >= 1 && n <= LEGIT_FU_CHOICES.length) {
    await save('fu_pick', n);
    await feedbackToSlack(lead, cityId, contactId, [`What made it seem not legit: *${LEGIT_FU_CHOICES[n - 1]}*`]);
    return sendReplyText(lead, cityId, 'legit_fu2', legitFu2Text(lead));
  }
  if (lead.last_step === 'legit_fu2' && n >= 1 && n <= LEGIT_FU2_CHOICES.length) {
    await save('fu2_pick', n);
    await feedbackToSlack(lead, cityId, contactId, [`What would've made it feel real: *${LEGIT_FU2_CHOICES[n - 1]}*`]);
    return n === LEGIT_FU2_CHOICES.length ? sendReplyText(lead, cityId, 'legit_more', LEGIT_MORE_TEXT) : thanks();
  }
  // A written answer (or a number that doesn't fit): keep it and say thanks
  const col = ['legit_free', 'legit_fu'].includes(lead.last_step) ? 'why' : 'detail';
  await save(col, text);
  await feedbackToSlack(lead, cityId, contactId, [`${col === 'why' ? 'Why it didn\'t seem legit' : 'More detail'}: "${text.slice(0, 500)}"`]);
  return thanks();
}

export async function runLegitFollowups({ dryRun = false } = {}) {
  await ensureTables();
  const used = await query(
    `SELECT upper(c.promo_code) AS code FROM checkouts c
      WHERE c.status = 'paid' AND upper(c.promo_code) LIKE '%FREE%' AND COALESCE(c.is_test, 0) = 0
        AND c.completed_at < now() - interval '15 minutes' AND c.completed_at > now() - interval '3 days'
      GROUP BY 1`);
  const out = { due: 0, sent: [] };
  if (!used.length) return out;
  const { promotionCodeByCode } = await import('./stripe.js');
  for (const u of used) {
    const promo = await promotionCodeByCode(u.code).catch(() => null);
    if (promo?.metadata?.audience !== LEGIT_AUDIENCE || !promo.metadata.passport_id) continue;
    const id = promo.metadata.passport_id;
    const lead = (await query('SELECT * FROM passports WHERE id = $1', [id]))[0];
    if (!lead || !canText(lead)) continue;
    if ((await query(`SELECT 1 FROM nurture_sends WHERE passport_id = $1 AND step = 'legit_fu'`, [id])).length) continue;
    // Already gave feedback (any text reply since their free-book text, or an answer saved): skip
    const offered = (await query(`SELECT sent_at FROM nurture_sends WHERE passport_id = $1 AND step = 'legit_free'`, [id]))[0];
    const since = offered?.sent_at || LEGIT_BATCH_SENT_AT;
    if ((await query('SELECT 1 FROM sms_replies WHERE passport_id = $1 AND at > $2', [id, since])).length) continue;
    if ((await query('SELECT 1 FROM legit_feedback WHERE passport_id = $1 AND (why IS NOT NULL OR fu_pick IS NOT NULL)', [id])).length) continue;
    out.due += 1;
    const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: CITIES[lead.city]?.tz || 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
    if (hour < 10 || hour >= (lead.city === 'nashville' ? 20 : 21)) continue;
    if (dryRun) { out.sent.push({ passport: id, city: lead.city }); continue; }
    const result = await sendReplyText(lead, lead.city, 'legit_fu', legitText(lead.name));
    out.sent.push({ passport: id, city: lead.city, result: String(result).slice(0, 120) });
  }
  return out;
}

// ---------------------------------------------------------------- coupon book buyer emails (Sam, Dec 14)
// Same look as the spin-lead emails (logo bar, cream card, photos). Sent from info@ (receipts and books stay there).
// kind 'confirm': right after paying, before the event. kind 'book': the book itself (PDF attached by the caller).
// Photos and "Start with these" come from the buyer's city, best-known spots first. Returns { subject, html, text }.
export async function buyerEmail(kind, { name, ev, city, quantity = 1, amountCents = 0, passports = [], started = true, facts: givenFacts = null }) {
  const facts = givenFacts || await cityFacts(city, ev).catch(() => ({ count: 0, groups: [], photos: null }));
  const spots = pickOthers(facts, city.id, { name: '' }, 6, [], { fullRows: false });
  const strip = (list) => list.length >= 3 ? `<tr><td style="line-height:0;border-bottom:2.5px solid ${C.ink}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${list.slice(0, 3).map((g, i) =>
    `<td width="33%" style="line-height:0${i < 2 ? `;border-right:2.5px solid ${C.ink}` : ''}">${img(emailPhoto(city.id, g, 's', facts.photos), g.name, 158, 158)}</td>`).join('')}</tr></table></td></tr>` : '';
  const card = (g) => `<tr><td style="padding:6px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:2px solid ${C.ink};background:#ffffff;border-radius:10px;overflow:hidden"><tr>
      <td width="110" valign="top" style="line-height:0;border-right:2px solid ${C.ink}">${img(emailPhoto(city.id, g, 's', facts.photos), g.name, 110, 110)}</td>
      <td valign="middle" style="padding:8px 12px;${SANS}"><div style="font-weight:800;font-size:16px;line-height:1.2">${esc(g.name)}</div>
        <div style="color:${C.tomato};font-weight:700;font-size:15px;line-height:1.3;margin-top:2px">${esc(g.deal)}</div>
        ${g.area ? `<div style="font-size:12px;color:${C.soft};margin-top:2px">${esc(g.area)}</div>` : ''}</td></tr></table></td></tr>`;
  const f = esc(first(name));
  const many = passports.length > 1;
  const bookWord = many ? 'coupon books' : 'coupon book';
  const dates = shortDates(ev);
  const end = (String(ev.datesLabel || '').split(/\s*[–-]\s*/)[1] || '').replace(/,\s*\d{4}/, '');
  const count = facts.count || 0;
  const buttons = (label) => passports.map((p, i) => `<div style="margin-top:${i ? 8 : 0}px">${button(`${SITE_URL}/book/${p.id}`, many ? `${label} ${i + 1} →` : `${label} →`)}</div>`).join('');
  const footer = `BiteBook · ${esc(POSTAL_ADDRESS)} · Questions? Just reply.`;
  if (kind === 'confirm') {
    const subject = `You're in for ${ev.name}! ${ev.emoji}`;
    const sendDay = bookSendLabel(city.id, ev.id);
    const early = bookSendTime(city.id, ev.id).getTime() < eventWindow(city.id, ev.id).start.getTime();
    const preheader = `Your full ${bookWord} arrive${many ? '' : 's'} by email ${sendDay.replace(/^\w+, /, '')}.`;
    const html = shell({ label: "YOU'RE IN", preheader, body: `${strip(spots)}
  <tr><td style="padding:22px 20px 6px;text-align:center;${SANS}"><div class="h1" style="font-size:28px;font-weight:800;line-height:1.1">You're in, ${f}!</div>
    <div style="font-size:15px;color:${C.soft};margin-top:8px">Thanks for getting ${many ? `${quantity} ${esc(ev.name)} coupon books` : `the ${esc(ev.name)} coupon book`} for ${esc(city.name)}.</div></td></tr>
  <tr><td style="padding:14px 20px 4px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.gold};border:2.5px dashed ${C.ink};border-radius:12px"><tr><td style="padding:14px 16px;${SANS}">
    <div style="${MONO};font-size:11px;letter-spacing:2px;font-weight:700">WHAT HAPPENS NEXT</div>
    <div style="font-size:16px;line-height:1.5;margin-top:4px">Your full ${bookWord} land${many ? '' : 's'} in your inbox the morning of <b>${esc(sendDay)}</b>${early ? `, the day before ${esc(ev.name)} starts, so you can plan ahead` : ''}. Coupons valid <b>${esc(dates)}</b>.</div></td></tr></table></td></tr>
  ${passports.length ? `<tr><td style="padding:16px 20px 4px;${SANS}">${buttons(many ? 'Peek at coupon book' : 'Peek at your coupon book')}
    <div style="text-align:center;font-size:13px;color:${C.soft};margin-top:8px">Coupons unlock ${esc(dates.split('–')[0].trim())}. Save this link.</div></td></tr>` : ''}
  <tr><td style="padding:16px 20px 14px;font-size:14px;line-height:1.55;color:${C.soft};${SANS}">Order total: <b>${money(amountCents)}</b> for ${quantity} ${quantity > 1 ? 'coupon books' : 'coupon book'}. Full refund if it's not for you.</td></tr>`, footer });
    const text = [`You're in, ${first(name)}!`, '', `Thanks for getting ${many ? `${quantity} ${ev.name} coupon books` : `the ${ev.name} coupon book`} for ${city.name}.`,
      `Your full ${bookWord} land${many ? '' : 's'} in your inbox the morning of ${sendDay}${early ? `, the day before ${ev.name} starts` : ''}. Coupons valid ${dates}.`, '',
      ...passports.map((p, i) => `${many ? `Coupon book ${i + 1}` : 'Your coupon book'}: ${SITE_URL}/book/${p.id}`), '',
      `Order total: ${money(amountCents)} for ${quantity} ${quantity > 1 ? 'coupon books' : 'coupon book'}. Full refund if it's not for you.`, '', '– Sam', '', `BiteBook · ${POSTAL_ADDRESS}`].join('\n');
    return { subject, html, text };
  }
  const subject = many ? `Your ${passports.length} ${ev.name} coupon books are here ${ev.emoji}` : `Your ${ev.name} coupon book is here ${ev.emoji}`;
  const sub = `${count ? `${count} deals across ${esc(city.name)}<br>` : ''}Good ${started ? `through ${esc(end)}` : esc(dates)}`;
  const preheader = `${count ? `${count} deals across ${city.name}, ` : ''}good ${started ? `through ${end}` : dates}.`;
  const picks = spots.slice(0, 3);
  const rest = Math.max(count - picks.length, 0);
  const html = shell({ label: ev.name.toUpperCase(), preheader, body: `${strip(spots.length >= 6 ? spots.slice(3) : [])}
  <tr><td style="padding:22px 20px 6px;text-align:center;${SANS}"><div class="h1" style="font-size:28px;font-weight:800;line-height:1.1">Your ${bookWord} ${many ? 'are' : 'is'} here, ${f}!</div>
    <div style="font-size:15px;color:${C.soft};margin-top:8px">${sub}</div></td></tr>
  <tr><td style="padding:14px 20px 4px;${SANS}">${buttons(many ? 'Open coupon book' : 'Open my coupon book')}
    <div style="text-align:center;font-size:13px;color:${C.soft};margin-top:8px">${many ? "Each book has its own coupons. Keep one and forward the other to whoever's coming along. " : ''}The PDF is attached too.</div></td></tr>
  ${picks.length ? `<tr><td style="padding:22px 20px 0;${SANS}"><div style="font-size:20px;font-weight:800">Start with these</div></td></tr>
  <tr><td style="padding:6px 20px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${picks.map(card).join('')}</table>
    ${rest ? `<div style="text-align:center;font-size:14px;margin-top:8px;${SANS}"><a href="${SITE_URL}/book/${passports[0]?.id || ''}" style="color:${C.ink};font-weight:700">+ ${rest} more spots in your book →</a></div>` : ''}</td></tr>` : ''}
  <tr><td style="padding:18px 20px 6px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.gold};border:2.5px solid ${C.ink};border-radius:12px"><tr><td style="padding:14px 16px;${SANS}">
    <div style="${MONO};font-size:11px;letter-spacing:2px;font-weight:700">HOW IT WORKS</div>
    <ol style="margin:8px 0 0;padding-left:20px;font-size:15px;line-height:1.55"><li>Pick a spot in your coupon book${started ? '' : ` (from ${esc(ev.startLabel)})`}.</li><li>Tell your server: "I have a BiteBook coupon."</li><li>Show the QR code. They scan it and tap Redeem.</li></ol>
    <div style="margin-top:8px;font-size:13px;line-height:1.45">Tip on the full value. Each coupon works once. Great guests keep the deals coming.</div></td></tr></table></td></tr>
  <tr><td style="padding:0 0 10px"></td></tr>`, footer });
  const text = [`Your ${bookWord} ${many ? 'are' : 'is'} here, ${first(name)}!`, '', preheader, '',
    ...passports.map((p, i) => `${many ? `Coupon book ${i + 1}` : 'Your coupon book'}: ${SITE_URL}/book/${p.id}`), '(The PDF is attached too.)', '',
    ...(picks.length ? ['Start with these:', ...picks.map((g) => `- ${g.name}: ${g.deal}`), ''] : []),
    'How it works: pick a spot, tell your server "I have a BiteBook coupon", show the QR code. They scan it and tap Redeem.',
    'Tip on the full value. Each coupon works once.', '', '– Sam', '', `BiteBook · ${POSTAL_ADDRESS}`].join('\n');
  return { subject, html, text };
}

// ---------------------------------------------------------------- coupon book buyer reminders (Sam, Dec 14)
// Works for every event from its dates in config.js (no per-event setup). One message per order, by text when we
// can text them (10am-9pm local, 8pm Nashville), else by email (9am-9pm local). At most one a day per order.
//   buy_confirm  right after paying, before the event starts            text only  (events starting after Dec 16, 2026)
//   (day before: the book email at 8am local + the \"reply BOOK\" text, from sendDueBooks / sendBookText)
//   buy_day1     the event's first day, bought before it                 text only  (same)
//   buy_day7     day 7 of the event, bought 3+ days earlier             text (if we can) + email
//   buy_week     7 days before the end, bought 2+ days earlier, deals left  text (if we can) + email
// Every text ends "Reply BOOK" (or the BOOK line) so they can get their book link without a link in our text.
const PRESALE_TEXTS_FOR_EVENTS_AFTER = Date.parse('2026-12-16T00:00:00Z'); // Wing Month (Dec 15) already started
const DAY = 86400000;
const localHour = (cityId, t = Date.now()) => Number(new Intl.DateTimeFormat('en-US', { timeZone: CITIES[cityId]?.tz || 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(new Date(t)));
// Which reminder an order is due right now (pure, for tests). done = Set of steps already sent for the order.
export function buyerStepDue({ now, start, end, boughtAt, done, presale }) {
  if (now >= end) return null;
  if (presale && now < start) {
    if (!done.has('buy_confirm') && now - boughtAt < 3 * DAY && start - now > DAY) return 'buy_confirm';
    return null;
  }
  if (now < start) return null;
  // Day one (future events): the book came by email the day before; a short "starts today" nudge
  if (presale && !done.has('buy_day1') && now - start < DAY && boughtAt < start) return 'buy_day1';
  if (!done.has('buy_week') && end - now <= 8 * DAY && now - boughtAt >= 2 * DAY) return 'buy_week'; // from 7 days before the last day (Jan 8 for Jan 15)
  if (!done.has('buy_day7') && !done.has('buy_week') && now - start >= 7 * DAY && now - boughtAt >= 3 * DAY) return 'buy_day7';
  return null;
}
// Buyer's mobile: from the order, else from their spin claim (same email). null when we can't text them.
async function buyerPhone(p) {
  let phone = digits10(p.phone);
  let ok = String(p.text_ok) !== '0' && !p.sms_dead_at;
  if (phone.length !== 10 && p.email) {
    const lead = (await query(`SELECT phone, text_ok, sms_dead_at FROM passports WHERE source = 'free' AND lower(email) = lower($1) AND COALESCE(phone, '') <> ''
      ORDER BY created_at DESC LIMIT 1`, [p.email]))[0];
    if (lead) { phone = digits10(lead.phone); ok = String(lead.text_ok) !== '0' && !lead.sms_dead_at; }
  }
  return phone.length === 10 && ok ? phone : null;
}
export function buyerReminderText(step, { p, ev, many = false, left = 0, lastSpot = '' }) {
  const f = first(p.name);
  const sendDay = p.city && CITIES[p.city] ? bookSendLabel(p.city, ev.id).replace(/^\w+, /, '') : '';
  const book = many ? 'coupon books' : 'coupon book';
  const end = (String(ev.datesLabel || '').split(/\s*[–-]\s*/)[1] || '').replace(/,\s*\d{4}/, '');
  const startShort = String(ev.datesLabel || '').split(/\s*[–-]\s*/)[0].replace(/,\s*\d{4}/, '');
  if (step === 'buy_confirm') return `Hi ${f}, it's Sam from BiteBook. Thanks for joining ${ev.name}! Your ${book} ${many ? 'are' : 'is'} in your email. Let us know if you have any questions.`;
  if (step === 'buy_day1') return `Hi ${f}, it's Sam from BiteBook. ${ev.name} starts today! Reply BOOK for the link.`; // (Will, Dec 15)
  if (step === 'buy_day7') return lastSpot
    ? `Hi ${f}, it's Sam from BiteBook. Hope you enjoyed ${lastSpot}! You've still got ${left} more deals in your ${book}, good through ${end}. Reply BOOK for the link.`
    : `Hi ${f}, it's Sam from BiteBook. Have you tried any spots from your ${book} yet? You've got ${left} deals waiting, good through ${end}. Reply BOOK for the link.`;
  if (String(step).startsWith('buy_lapse_')) return `Hi ${f}, it's Sam from BiteBook. It's been a week since ${lastSpot || 'your last spot'}! You've still got ${left} deals in your ${book}. Reply BOOK for the link.`;
  if (step === 'buy_week') return `Hi ${f}, it's Sam from BiteBook. One week left of ${ev.name}! You've still got ${left} deals in your ${book}, good through ${end}. Reply BOOK for the link.`;
  return '';
}
// Email version for buyers we can't text (no phone, STOP, dead number)
export function buyerReminderEmail(step, { p, ev, city, facts, books = [p], left = 0, lastSpot = '', usedNames = [] }) {
  const f = esc(first(p.name));
  const end = (String(ev.datesLabel || '').split(/\s*[–-]\s*/)[1] || '').replace(/,\s*\d{4}/, '');
  const many = books.length > 1;
  // Spots they haven't used yet, best-known first
  const usedKeys = usedNames.map(nkey);
  const spots = pickOthers(facts, city.id, { name: lastSpot }, 12, [], { fullRows: false }).filter((g) => !usedKeys.includes(nkey(g.name))).slice(0, 3);
  const card = (g) => `<tr><td style="padding:6px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:2px solid ${C.ink};background:#ffffff;border-radius:10px;overflow:hidden"><tr>
      <td width="110" valign="top" style="line-height:0;border-right:2px solid ${C.ink}">${img(emailPhoto(city.id, g, 's', facts.photos), g.name, 110, 110)}</td>
      <td valign="middle" style="padding:8px 12px;${SANS}"><div style="font-weight:800;font-size:16px;line-height:1.2">${esc(g.name)}</div>
        <div style="color:${C.tomato};font-weight:700;font-size:15px;line-height:1.3;margin-top:2px">${esc(g.deal)}</div>
        ${g.area ? `<div style="font-size:12px;color:${C.soft};margin-top:2px">${esc(g.area)}</div>` : ''}</td></tr></table></td></tr>`;
  const week = step === 'buy_week';
  const subject = week ? `One week left of ${ev.name} ${ev.emoji}` : lastSpot ? `You've still got ${left} deals ${ev.emoji}` : `Have you tried your coupon book yet? ${ev.emoji}`;
  const head = week ? `One week left, ${f}!` : lastSpot ? `Hope you enjoyed ${esc(lastSpot)}!` : `Have you tried any spots yet, ${f}?`;
  const line = `You've ${week || lastSpot ? 'still ' : ''}got <b>${left} deals</b> ${week || lastSpot ? 'in your coupon book' + (many ? 's' : '') : 'waiting'}, good through <b>${esc(end)}</b>.`;
  const preheader = `You've still got ${left} deals, good through ${end}.`;
  const html = shell({ label: ev.name.toUpperCase(), preheader, body: `
  <tr><td style="padding:24px 20px 6px;text-align:center;${SANS}"><div class="h1" style="font-size:28px;font-weight:800;line-height:1.1">${head}</div>
    <div style="font-size:16px;color:${C.soft};margin-top:10px;line-height:1.45">${line}</div></td></tr>
  <tr><td style="padding:14px 20px 4px;${SANS}">${books.map((b, i) => `<div style="margin-top:${i ? 8 : 0}px">${button(`${SITE_URL}/book/${b.id}`, many ? `Open coupon book ${i + 1} →` : 'Open my coupon book →')}</div>`).join('')}</td></tr>
  ${spots.length ? `<tr><td style="padding:22px 20px 0;${SANS}"><div style="font-size:20px;font-weight:800">${week ? 'Still time for these' : 'Try these next'}</div></td></tr>
  <tr><td style="padding:6px 20px 10px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${spots.map(card).join('')}</table></td></tr>` : ''}`, footer: footerFor(p) });
  const text = [`${head.replace(/<[^>]+>/g, '')}`, '', `You've still got ${left} deals in your coupon book${many ? 's' : ''}, good through ${end}.`, '',
    ...books.map((b, i) => `${many ? `Coupon book ${i + 1}` : 'Your coupon book'}: ${SITE_URL}/book/${b.id}`), '',
    ...(spots.length ? [week ? 'Still time for these:' : 'Try these next:', ...spots.map((g) => `- ${g.name}: ${g.deal}`), ''] : []),
    '– Sam', '', `BiteBook · ${POSTAL_ADDRESS}`, `Unsubscribe: ${unsubLink(p)}`].join('\n');
  return { subject, html, text };
}
export async function runBuyerReminders({ dryRun = false, budgetMs = 60000 } = {}) {
  const started = Date.now();
  await ensureTables();
  await loadLineups();
  const rows = await query(`SELECT p.* FROM passports p WHERE p.source <> 'free' AND p.free_restaurant IS NULL AND p.is_test = 0
    AND to_jsonb(p)->>'voided_at' IS NULL AND p.created_at > now() - interval '120 days' ORDER BY p.order_id, p.book_index`);
  const orders = new Map();
  for (const r of rows) if (r.order_id) (orders.get(r.order_id) || orders.set(r.order_id, []).get(r.order_id)).push(r);
  const ids = rows.map((r) => r.id);
  const sends = ids.length ? await query(`SELECT passport_id, step, sent_at FROM nurture_sends WHERE passport_id = ANY($1)`, [ids]) : [];
  const stepsOf = {}; const lastOf = {};
  for (const s of sends) { (stepsOf[s.passport_id] ||= new Set()).add(s.step); const t = new Date(s.sent_at).getTime(); if (!lastOf[s.passport_id] || t > lastOf[s.passport_id]) lastOf[s.passport_id] = t; }
  const out = { due: 0, sent: [] };
  const factsCache = {};
  const now = Date.now();
  for (const books of orders.values()) {
    if (Date.now() - started > budgetMs) break;
    const p = books[0];
    const ev = EVENTS[p.event]; const city = CITIES[p.city];
    if (!ev || !city) continue;
    const win = eventWindow(p.city, ev.id);
    const done = new Set(books.flatMap((b) => [...(stepsOf[b.id] || [])]));
    const last = Math.max(0, ...books.map((b) => lastOf[b.id] || 0));
    const due = buyerStepDue({ now, start: win.start.getTime(), end: win.end.getTime(), boughtAt: new Date(p.created_at).getTime(), done,
      presale: win.start.getTime() > PRESALE_TEXTS_FOR_EVENTS_AFTER });
    let step = due;
    // Day 8 only for buyers who haven't used a spot yet (Will, Dec 15); the others can get the quiet-spell nudge below
    if (step === 'buy_day7') {
      const n = await query(`SELECT count(*)::int AS n FROM coupons WHERE passport_id = ANY($1) AND redeemed_at IS NOT NULL`, [books.map((b) => b.id)]);
      if (n[0]?.n) step = null;
    }
    // No redemption in 7 days (Sam/Will, Dec 15): one nudge per quiet spell, stops 3 days before the one-week-left text, so the two never land close together; texts only
    let lapseUsed = null;
    if (!step && now >= win.start.getTime() && win.end.getTime() - now > 11 * DAY) {
      lapseUsed = await query(`SELECT restaurant_id, redeemed_at FROM coupons WHERE passport_id = ANY($1) AND redeemed_at IS NOT NULL ORDER BY redeemed_at DESC`, [books.map((b) => b.id)]);
      const lastUse = lapseUsed[0] ? new Date(lapseUsed[0].redeemed_at).getTime() : 0;
      const key = `buy_lapse_${new Date(lastUse).toISOString().slice(0, 10)}`;
      if (lastUse && now - lastUse >= 7 * DAY && !done.has(key)) step = key;
    }
    if (!step) continue;
    if (step !== 'buy_confirm' && last && now - last < 20 * 3600000) continue; // one a day per order (the BOOK text counts)
    // At most 2 automatic texts a week per order for day 8 and the quiet-spell nudge (Sam, Dec 15: don't barrage them).
    // Texts they asked for (BOOK, COUPON) and "how was it?" after a redemption don't count.
    if (step === 'buy_day7' || step.startsWith('buy_lapse_')) {
      const recent = await query(`SELECT count(*)::int AS n FROM nurture_sends WHERE passport_id = ANY($1) AND channel = 'sms'
        AND step LIKE 'buy\\_%' AND sent_at > now() - interval '7 days'`, [books.map((b) => b.id)]);
      if ((recent[0]?.n || 0) >= 2) continue;
    }
    const phone = await buyerPhone(p);
    const presaleStep = step === 'buy_confirm' || step === 'buy_day1';
    const lapse = step.startsWith('buy_lapse_');
    if (!phone && (presaleStep || lapse || !p.email || await optedOut(p.email))) continue;
    if (phone ? !textingHours(p.city) : (localHour(p.city) < 9 || localHour(p.city) >= 21)) continue;
    let left = 0; let lastSpot = ''; let usedNames = [];
    const facts = (factsCache[`${p.city}|${p.event}`] ||= await cityFacts(city, ev).catch(() => ({ count: 0, groups: [], photos: null })));
    if (!presaleStep) {
      const used = await query(`SELECT restaurant_id, redeemed_at FROM coupons WHERE passport_id = $1 AND redeemed_at IS NOT NULL ORDER BY redeemed_at DESC`, [p.id]);
      left = Math.max((facts.count || 0) - used.length, 0);
      if (!left || !facts.count) continue;
      usedNames = used.map((u) => restaurantById(u.restaurant_id)?.name).filter(Boolean);
      if (used[0]) lastSpot = usedNames[0] || '';
    }
    out.due++;
    if (dryRun) { out.sent.push({ order: p.order_id, city: p.city, step, channel: phone ? 'sms' : 'email', left }); continue; }
    const claim = await query(`INSERT INTO nurture_sends (passport_id, step, channel, result) VALUES ($1, $2, $3, 'sending') ON CONFLICT DO NOTHING RETURNING passport_id`, [p.id, step, phone ? 'sms' : 'email']);
    if (!claim.length) continue;
    let result;
    if (phone) {
      result = await sendCustomerSms({ cityId: p.city, name: p.name, email: p.email, phone, kind: `nurture_${step}`, ref: p.id,
        message: buyerReminderText(step, { p, ev, many: books.length > 1, left, lastSpot }) });
      await new Promise((r) => setTimeout(r, 1500)); // spaced, like the lead texts
    } else {
      const mail = buyerReminderEmail(step, { p, ev, city, facts, books, left, lastSpot, usedNames });
      result = await sendEmail({ p, to: p.email, ...mail }).catch((e) => `error: ${String(e.message || e).slice(0, 150)}`);
    }
    // Day 8 and one week left also go by email to buyers we text (Sam, Dec 15: "doesn't hurt to email the buyers")
    if (phone && !presaleStep && !lapse && p.email && !(await optedOut(p.email))) {
      const emClaim = await query(`INSERT INTO nurture_sends (passport_id, step, channel, result) VALUES ($1, $2, 'email', 'sending') ON CONFLICT DO NOTHING RETURNING passport_id`, [p.id, `${step}_em`]);
      if (emClaim.length) {
        const mail = buyerReminderEmail(step, { p, ev, city, facts, books, left, lastSpot, usedNames });
        const r2 = await sendEmail({ p, to: p.email, ...mail }).catch((e) => `error: ${String(e.message || e).slice(0, 150)}`);
        await query(`UPDATE nurture_sends SET result = $3, sent_at = now() WHERE passport_id = $1 AND step = $2`, [p.id, `${step}_em`, String(r2).slice(0, 300)]);
      }
    }
    await query(`UPDATE nurture_sends SET result = $3, sent_at = now() WHERE passport_id = $1 AND step = $2`, [p.id, step, String(result).slice(0, 300)]);
    await logEvent(String(result).startsWith('error') ? 'nurture_failed' : 'nurture_sent', { passport: p.id, step, result: String(result).slice(0, 120) });
    out.sent.push({ order: p.order_id, city: p.city, step, channel: phone ? 'sms' : 'email', result: String(result).slice(0, 40) });
  }
  return out;
}


// ---------------------------------------------------------------- buyers: "How was it?" after every redemption (Sam, Dec 15)
// Replaces GHL's "new redemption" workflow text (switched to Draft when this went live). ~1 hour after each redeemed
// coupon, 10am-9pm local (8pm Nashville), at most one every 6 hours per order (a later one waits). 4-5 → the Google
// review link; 1-3 → "What could've made it better?" → thank-you. Saved in redeem_feedback (key "<passport>|<restaurant>"),
// posted to #lead-feedback. Step names carry the restaurant: b_rate:<id>, b_hi:<id>, b_lo:<id>, b_thx:<id>.
async function buyerOrdersByPhone(cityId, ten) {
  const buyers = await query(`SELECT p.* FROM passports p WHERE p.source <> 'free' AND p.free_restaurant IS NULL AND p.city = $1
    AND to_jsonb(p)->>'voided_at' IS NULL AND p.created_at > now() - interval '120 days' ORDER BY p.created_at DESC`, [cityId]);
  const out = [];
  for (const p of buyers) {
    let ph = digits10(p.phone);
    if (ph !== ten && p.email) ph = digits10((await query(`SELECT phone FROM passports WHERE source = 'free' AND lower(email) = lower($1) AND COALESCE(phone, '') <> '' ORDER BY created_at DESC LIMIT 1`, [p.email]))[0]?.phone);
    if (ph === ten) out.push(p);
  }
  return out;
}
const buyerReviewLink = (p, rid) => `getbitebook.com/c/${encodeURIComponent(p.id)}?s=review&r=${encodeURIComponent(rid)}`;
export function buyerRateText(step, { p, restaurant, link = '' }) {
  const f = first(p.name);
  if (step === 'b_rate') return `Hi ${f}, it's Sam from BiteBook. Hope you enjoyed ${restaurant.name}! How was it? Reply 1–5 (5 = loved it).`;
  if (step === 'b_ref') return `Hi ${f}, hope you enjoyed ${restaurant.name}! ${EVENTS[p.event]?.emoji || ''}\n\nWant to share BiteBook with any of your friends? Send them your link and you'll get $5 for everyone who signs up.\n\n${link}`.replace(' !', '!');
  if (step === 'b_hi') return `Love that, ${f}! 🙌 If you have a sec, ${restaurant.name} would really appreciate a Google review: ${link}`;
  if (step === 'b_lo') return "Sorry it wasn't great. What could've made it better?";
  if (step === 'b_thx') return `Thanks ${f}, that really helps. – Sam`;
  return '';
}
async function sendBuyerStep(p, step, rid, message) {
  const claim = await query(`INSERT INTO nurture_sends (passport_id, step, channel, result) VALUES ($1, $2, 'sms', 'sending') ON CONFLICT DO NOTHING RETURNING passport_id`, [p.id, `${step}:${rid}`]);
  if (!claim.length) return 'skipped_already';
  const phone = await buyerPhone(p);
  const result = phone ? await sendCustomerSms({ cityId: p.city, name: p.name, email: p.email, phone, message, kind: `nurture_${step}`, ref: p.id }) : 'skipped_no_phone';
  await query(`UPDATE nurture_sends SET result = $3, sent_at = now() WHERE passport_id = $1 AND step = $2`, [p.id, `${step}:${rid}`, String(result).slice(0, 300)]);
  await logEvent(String(result).startsWith('error') ? 'nurture_failed' : 'nurture_sent', { passport: p.id, step: `${step}:${rid}`, result: String(result).slice(0, 120) });
  return result;
}
export async function sendBuyerRateTexts({ budgetMs = 45000 } = {}) {
  const started = Date.now();
  await loadLineups();
  const rows = await query(`SELECT p.*, c.restaurant_id, c.redeemed_at AS used_at FROM coupons c JOIN passports p ON p.id = c.passport_id
    WHERE p.source <> 'free' AND p.free_restaurant IS NULL AND p.is_test = 0 AND to_jsonb(p)->>'voided_at' IS NULL
      AND c.redeemed_at > now() - interval '3 days' AND c.redeemed_at < now() - interval '1 hour'
      AND NOT EXISTS (SELECT 1 FROM nurture_sends n WHERE n.passport_id = p.id AND n.step IN ('b_rate:' || c.restaurant_id, 'b_ref:' || c.restaurant_id))
    ORDER BY c.redeemed_at LIMIT 60`);
  const out = []; const seen = new Set();
  for (const p of rows) {
    if (Date.now() - started > budgetMs) break;
    if (!p.order_id || seen.has(p.order_id)) continue;
    seen.add(p.order_id);
    if (!textingHours(p.city, { holidayOk: true })) continue; // how was it / first-visit referral still go Dec 24-25 (Sam)
    const recent = await query(`SELECT 1 FROM nurture_sends n JOIN passports q ON q.id = n.passport_id WHERE q.order_id = $1 AND n.step ~ '^b_(rate|ref):' AND n.sent_at > now() - interval '6 hours'`, [p.order_id]);
    if (recent.length) continue;
    const restaurant = restaurantById(p.restaurant_id);
    if (!restaurant) continue;
    if (!(await buyerPhone(p))) continue; // no phone: they get the "How was [restaurant]?" email (lib/followup.js)
    // First redemption on the order: their refer-a-friend link instead of "How was it?" ($5 per friend who buys, Sam/Will,
    // Dec 16). Every later redemption gets the standard rating text.
    const before = await query(`SELECT 1 FROM nurture_sends n JOIN passports q ON q.id = n.passport_id WHERE q.order_id = $1 AND n.step ~ '^b_(rate|ref):' LIMIT 1`, [p.order_id]);
    if (!before.length) {
      const link = await referralLink(p);
      out.push(String(await sendBuyerStep(p, 'b_ref', p.restaurant_id, buyerRateText('b_ref', { p, restaurant, link }))).slice(0, 30));
    } else out.push(String(await sendBuyerStep(p, 'b_rate', p.restaurant_id, buyerRateText('b_rate', { p, restaurant }))).slice(0, 30));
    await new Promise((r) => setTimeout(r, 1500));
  }
  return out;
}
async function handleBuyerRateReply({ cityId, phone, body, contactId = '' }) {
  const ten = digits10(phone);
  if (ten.length !== 10) return 'not_rate';
  const orders = await buyerOrdersByPhone(cityId, ten);
  if (!orders.length) return 'not_rate';
  const last = (await query(`SELECT passport_id, step FROM nurture_sends WHERE passport_id = ANY($1) AND step ~ '^b_(rate|lo):'
    AND sent_at > now() - interval '3 days' ORDER BY sent_at DESC LIMIT 1`, [orders.map((o) => o.id)]))[0];
  if (!last) return 'not_rate';
  const [kind, rid] = [last.step.split(':')[0], last.step.slice(last.step.indexOf(':') + 1)];
  const p = orders.find((o) => o.id === last.passport_id);
  await loadLineups();
  const restaurant = restaurantById(rid);
  const where = restaurant?.name || 'their restaurant';
  const key = `${p.id}|${rid}`;
  const text = String(body || '').trim().slice(0, 1000);
  const row = (await query('SELECT * FROM redeem_feedback WHERE passport_id = $1', [key]))[0];
  if (kind === 'b_rate' && row?.rating == null) {
    const rating = ratingOf(text);
    if (rating == null) {
      await query(`INSERT INTO redeem_feedback (passport_id, city, event, restaurant, answer, answer_at) VALUES ($1, $2, $3, $4, $5, now())
        ON CONFLICT (passport_id) DO UPDATE SET answer = COALESCE(redeem_feedback.answer || E'\n', '') || EXCLUDED.answer, answer_at = now()`, [key, cityId, p.event, where, text]);
      await feedbackToSlack(p, cityId, contactId, [`Buyer, after using their coupon at *${where}*, wrote back (no rating): "${text.slice(0, 500)}"`]);
      return 'buyer_saved_no_rating';
    }
    await query(`INSERT INTO redeem_feedback (passport_id, city, event, restaurant, rating, rating_raw, rating_at) VALUES ($1, $2, $3, $4, $5, $6, now())
      ON CONFLICT (passport_id) DO UPDATE SET rating = EXCLUDED.rating, rating_raw = EXCLUDED.rating_raw, rating_at = now()`, [key, cityId, p.event, where, rating, text]);
    await logEvent('redeem_rating', { passport: p.id, city: cityId, rating, buyer: true, restaurant: rid });
    await feedbackToSlack(p, cityId, contactId, [`Buyer rated *${where}* ${rating}/5${rating >= 4 ? ' (got the review link)' : ''}`]);
    return rating >= 4
      ? sendBuyerStep(p, 'b_hi', rid, buyerRateText('b_hi', { p, restaurant: restaurant || { name: where }, link: buyerReviewLink(p, rid) }))
      : sendBuyerStep(p, 'b_lo', rid, buyerRateText('b_lo', { p }));
  }
  if (kind === 'b_lo') {
    if ((await query(`SELECT 1 FROM nurture_sends WHERE passport_id = $1 AND step = $2`, [p.id, `b_thx:${rid}`])).length) return 'not_rate';
    await query(`UPDATE redeem_feedback SET answer = COALESCE(answer || E'\n', '') || $2, answer_at = now() WHERE passport_id = $1`, [key, text]);
    await feedbackToSlack(p, cityId, contactId, [`Buyer rated *${where}* ${row?.rating ?? '?'}/5. What could've been better: "${text.slice(0, 500)}"`]);
    return sendBuyerStep(p, 'b_thx', rid, buyerRateText('b_thx', { p }));
  }
  return 'not_rate';
}

// ---------------------------------------------------------------- spin leads: 3 reminder emails (Sam, Dec 15)
// Same moments as the texts, to every lead with an email (also catches leads we can't text): the day before, day 8 (not
// redeemed), one week left (not redeemed). Not after they buy or unsubscribe. One per email address per step, 9am-9pm
// local, ~3 a second. LEAD_EMAILS_PER_RUN (default 150) caps each 15-minute run.
// Plain note from Sam: no photos, two links, so Gmail files it with personal mail (Primary) rather than Promotions
// (deliverability review, Dec 15). Same unsubscribe footer and one-click header as every lead email.
export function leadReminderEmail(step, { p, ev, city, restaurant, facts }) {
  const deal = restaurant.short || restaurant.deal;
  const end = endLabel(ev);
  const f = first(p.name);
  const lead = step === 'em_eve' ? `${ev.name} starts tomorrow, and your ${restaurant.name} coupon is ready to go.`
    : step === 'em_week' ? `Just a heads up, there's one week left to use your ${restaurant.name} coupon.`
      : `Your ${restaurant.name} coupon is still waiting for you.`;
  const when = step === 'em_eve' ? `good ${shortDates(ev)}` : `good through ${end}`;
  const subject = step === 'em_eve' ? `${ev.name} starts tomorrow, ${f}`
    : step === 'em_week' ? `One week left for your ${restaurant.name} deal`
      : `Your ${restaurant.name} deal is still waiting`;
  const coupon = `${SITE_URL}/book/${p.id}`;
  // Day 8: offer the swap too (Sam, Dec 15), straight to the swap page, once per coupon
  const swap = step === 'em_unused' && !p.swapped_at ? `${SITE_URL}/pick/${ev.slug}/${p.city}?swap=${couponSlug(p)}` : '';
  const P = `margin:0 0 16px;font-size:16px;line-height:1.5;color:#1a1a1a;font-family:Arial,Helvetica,sans-serif`;
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:24px 16px;background:#ffffff">
<div style="max-width:520px">
<p style="${P}">Hi ${esc(f)},</p>
<p style="${P}">${esc(lead).replace(`${esc(restaurant.name)} coupon`, `<a href="${coupon}" style="color:#d9472b;font-weight:bold">${esc(restaurant.name)} coupon</a>`)} It's ${esc(deal)}, ${esc(when)}.</p>
${swap ? `<p style="${P}">Not feeling ${esc(restaurant.name)}? <a href="${swap}" style="color:#d9472b;font-weight:bold">Pick a different spot</a> and your coupon switches to it. You can swap once.</p>` : ''}
<p style="${P}">Sam<br>BiteBook</p>
<p style="margin:28px 0 0;font-size:12px;line-height:1.5;color:#888888;font-family:Arial,Helvetica,sans-serif">${footerFor(p)}</p>
</div></body></html>`;
  const text = `Hi ${f},\n\n${lead} It's ${deal}, ${when}.\n${coupon}\n\n`
    + (swap ? `Not feeling ${restaurant.name}? Pick a different spot and your coupon switches to it (you can swap once): ${swap}\n\n` : '')
    + `Sam\nBiteBook\n\nBiteBook · ${POSTAL_ADDRESS}\nUnsubscribe: ${unsubLink(p)}`;
  return { subject, html, text };
}
export function leadEmailDue({ now, start, end, ageHours, redeemed, done, hold = false }) {
  if (now >= end || redeemed) return null;
  if (!done.has('em_eve') && now < start && start - now <= 30 * H) return 'em_eve';
  if (!done.has('em_week') && now >= end - 8 * 24 * H && ageHours >= 48) return 'em_week';
  if (!hold && !done.has('em_unused') && !done.has('em_week') && now >= start + 4 * 24 * H && now < end - 8 * 24 * H && ageHours >= 72) /* day 5, swap offer (Sam, Dec 16) */ return 'em_unused';
  return null;
}
export async function runLeadEmails({ dryRun = false, budgetMs = 60000 } = {}) {
  const started = Date.now();
  const cap = Number(process.env.LEAD_EMAILS_PER_RUN || 150);
  await loadLineups();
  const rows = await query(`SELECT p.*, (SELECT max(c.redeemed_at) FROM coupons c WHERE c.passport_id = p.id) AS used_at,
      (SELECT string_agg(n.step, ',') FROM nurture_sends n JOIN passports q ON q.id = n.passport_id WHERE lower(q.email) = lower(p.email) AND n.step LIKE 'em\\_%') AS em_done
    FROM passports p WHERE p.source = 'free' AND p.is_test = 0 AND to_jsonb(p)->>'voided_at' IS NULL AND COALESCE(p.email, '') <> ''
      AND p.created_at > now() - interval '75 days' ORDER BY p.created_at DESC`);
  const out = { due: 0, sent: 0, failed: 0 };
  const seen = new Set(); const factsCache = {};
  const now = Date.now();
  for (const p of rows) {
    if (Date.now() - started > budgetMs || out.sent >= cap) break;
    const key = String(p.email).toLowerCase();
    if (seen.has(key)) continue; // newest coupon per email address
    seen.add(key);
    const ev = EVENTS[p.event]; const city = CITIES[p.city];
    if (!ev || !city) continue;
    const win = eventWindow(p.city, ev.id);
    const step = leadEmailDue({ now, start: win.start.getTime(), end: win.end.getTime(), ageHours: (now - new Date(p.created_at).getTime()) / 3600000,
      redeemed: !!p.used_at, done: new Set(String(p.em_done || '').split(',').filter(Boolean)), hold: !!SWAP_HOLD[p.event] });
    if (!step) continue;
    const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: city.tz, hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
    if (hour < 9 || hour >= 21) continue;
    if (await alreadyBought(p) || await optedOut(p.email)) continue;
    const restaurant = restaurantById(p.free_restaurant);
    if (!restaurant) continue;
    out.due++;
    if (dryRun) continue;
    const claim = await query(`INSERT INTO nurture_sends (passport_id, step, channel, result) VALUES ($1, $2, 'email', 'sending') ON CONFLICT DO NOTHING RETURNING passport_id`, [p.id, step]);
    if (!claim.length) continue;
    const facts = (factsCache[`${p.city}|${p.event}`] ||= await cityFacts(city, ev).catch(() => ({ count: 0, groups: [], photos: null })));
    const result = await sendEmail({ p, to: p.email, ...leadReminderEmail(step, { p, ev, city, restaurant, facts }) }).catch((e) => `error: ${String(e.message || e).slice(0, 150)}`);
    await query(`UPDATE nurture_sends SET result = $3, sent_at = now() WHERE passport_id = $1 AND step = $2`, [p.id, step, String(result).slice(0, 300)]);
    await logEvent(String(result).startsWith('error') ? 'nurture_failed' : 'nurture_sent', { passport: p.id, step, result: String(result).slice(0, 120) });
    if (String(result).startsWith('error')) out.failed++; else out.sent++;
    await new Promise((r) => setTimeout(r, 300));
  }
  return out;
}

// ---------------------------------------------------------------- referral sale (Sam, Dec 16)
// A book bought through a buyer's /ref link (checkout source ref-<CODE>): a post in the purchases channel with the
// referrer's running count, and on their first one a text asking for their Venmo or PayPal ($5 per friend, paid by hand).
// Their reply (Venmo / PayPal) goes to #referral-payouts, see refPayoutReply.
export async function referralSale({ source, quantity = 1, city, isTest = false }) {
  const code = String(source || '').split('|')[0].replace(/^ref-/, '').toUpperCase();
  if (!code) return 'no_code';
  const ref = (await query('SELECT * FROM next_deal_refs WHERE code = $1', [code]))[0];
  if (!ref) return 'unknown_code';
  const p = (await query('SELECT * FROM passports WHERE id = $1', [ref.passport_id]))[0];
  if (!p) return 'no_referrer';
  const n = (await query(`SELECT COALESCE(SUM(quantity), 0)::int AS n FROM checkouts WHERE source LIKE $1 AND status = 'paid' AND COALESCE(is_test, 0) = 0`, [`ref-${code}%`]))[0]?.n || 0;
  const who = String(p.name || 'A buyer').trim();
  const { post } = await import('./slack.js');
  const line = `:handshake: *Referral${isTest ? ' (test)' : ''}* – that sale came through *${who}*'s link (${code}). ${first(who)} is at ${n} book${n === 1 ? '' : 's'} total = *$${n * 5} earned* (minus anything already paid).`;
  await post('SLACK_PURCHASES_WEBHOOK', line).catch(() => {});
  await post('SLACK_REFERRALS_WEBHOOK', `${line}\nPhone: ${p.phone || '–'} · Email: ${p.email || '–'}`).catch(() => {}); // #referral-payouts (Sam, Dec 16)
  if (isTest) return 'posted';
  const phone = await buyerPhone(p);
  if (!phone) return 'posted_no_phone';
  // Later referrals: a short thank-you, no running total (some may already be paid out) (Sam, Dec 16)
  if (n !== Number(quantity || 1)) {
    const more = await query(`INSERT INTO nurture_sends (passport_id, step, channel, result) VALUES ($1, $2, 'sms', 'sending') ON CONFLICT DO NOTHING RETURNING passport_id`, [p.id, `ref_more_${n}`]);
    if (!more.length) return 'posted';
    const r2 = await sendCustomerSms({ cityId: p.city, name: p.name, email: p.email, phone, message: `Hey ${first(who)}! Another friend just grabbed a coupon book with your link, so you earned another $5 🙌`, kind: 'nurture_ref_more', ref: p.id });
    await query(`UPDATE nurture_sends SET result = $3 WHERE passport_id = $1 AND step = $2`, [p.id, `ref_more_${n}`, String(r2).slice(0, 200)]);
    return `thanked: ${String(r2).slice(0, 40)}`;
  }
  const claim = await query(`INSERT INTO nurture_sends (passport_id, step, channel, result) VALUES ($1, 'ref_payout_ask', 'sms', 'sending') ON CONFLICT DO NOTHING RETURNING passport_id`, [p.id]);
  if (!claim.length) return 'posted';
  const message = `Hey ${first(who)}! A friend just grabbed a coupon book with your link, so you earned $5 🙌 What's your Venmo or PayPal so we can send it?`;
  const result = await sendCustomerSms({ cityId: p.city, name: p.name, email: p.email, phone, message, kind: 'nurture_ref_payout', ref: p.id });
  await query(`UPDATE nurture_sends SET result = $2 WHERE passport_id = $1 AND step = 'ref_payout_ask'`, [p.id, String(result).slice(0, 200)]);
  return `asked: ${String(result).slice(0, 40)}`;
}
// ---------------------------------------------------------------- club sale (Sam, Dec 31)
// A pass bought through a college club's or student ambassador's link (checkout source <school>-<club>, see CLUB_SCHOOLS
// in config.js): one post in #referral-payouts with their running count and what we owe. Nobody is texted or emailed.
export const clubTag = (source) => {
  const tag = String(source || '').split('|')[0].trim().toLowerCase();
  return /^[a-z0-9]+-[a-z0-9-]+$/.test(tag) && CLUB_SCHOOLS.includes(tag.split('-')[0]) ? tag : '';
};
export async function clubSale({ source, quantity = 1, city, isTest = false }) {
  const tag = clubTag(source);
  if (!tag) return 'no_tag';
  const n = (await query(`SELECT COALESCE(SUM(quantity), 0)::int AS n FROM checkouts WHERE (lower(source) = $1 OR lower(source) LIKE $2) AND status = 'paid' AND COALESCE(is_test, 0) = 0`, [tag, `${tag}|%`]))[0]?.n || 0;
  const each = CLUB_PAYOUT_CENTS / 100;
  const { post } = await import('./slack.js');
  const q = Number(quantity || 1);
  const r = await post('SLACK_REFERRALS_WEBHOOK', `:mortar_board: *Club sale${isTest ? ' (test)' : ''}* – ${q} pass${q === 1 ? '' : 'es'} sold through *${tag}*${city?.name ? ` (${city.name})` : ''}. They're at ${n} pass${n === 1 ? '' : 'es'} total = *$${n * each} owed* (minus refunds and anything already paid). Paid after the event ends.`);
  return r === 'sent' ? 'posted' : String(r).slice(0, 40);
}
// A reply from someone we asked for their Venmo / PayPal in the last 30 days: to #referral-payouts with their total
async function refPayoutReply({ cityId, phone, body }) {
  const ten = digits10(phone);
  if (ten.length !== 10) return 'no';
  const row = (await query(`SELECT p.id, p.name, r.code FROM nurture_sends n JOIN passports p ON p.id = n.passport_id
    JOIN next_deal_refs r ON r.passport_id = p.id
    WHERE n.step = 'ref_payout_ask' AND n.sent_at > now() - interval '30 days' AND p.city = $1
      AND right(regexp_replace(COALESCE(p.phone, ''), '[^0-9]', '', 'g'), 10) = $2
    ORDER BY n.sent_at DESC LIMIT 1`, [cityId, ten]))[0];
  if (!row) return 'no';
  const n = (await query(`SELECT COALESCE(SUM(quantity), 0)::int AS n FROM checkouts WHERE source LIKE $1 AND status = 'paid' AND COALESCE(is_test, 0) = 0`, [`ref-${row.code}%`]))[0]?.n || 0;
  const { post } = await import('./slack.js');
  const r = await post('SLACK_REFERRALS_WEBHOOK', `:money_with_wings: *Payout info* – ${row.name || 'A referrer'} (${row.code}, ${n} book${n === 1 ? '' : 's'} total = $${n * 5} earned) replied: "${String(body || '').trim().slice(0, 300)}"`);
  return r === 'sent' ? 'posted' : 'no';
}
