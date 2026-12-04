// Follow-ups for spin-wheel winners who haven't bought the passport yet (Nov 28, 2026).
// Copy and timing are the master copy in the project doc messaging/MESSAGING-CADENCES.md (WING-NUR-*).
//
//   cpn  coupon text, right after the claim (picture text with their restaurant's photo; see SITE_COUPON_TEXT)
//   em1  right after the claim (sent from the spin claim itself; the daily run catches anyone it missed)
//   sms1 about 2 days after the claim: a question, no link ("Want to see the full list?"). Anyone who texts back
//        gets the list + link right away (handleSmsReply, from a GHL "customer replied" workflow)
//   em2  about 4 days after the claim ("photo menu" email)
//   sms2 about 7 days after the claim: the offer, as a picture text (lib/sms-pictures.js)
// Only the first text (the coupon text) carries "Reply STOP to opt out." (Sam, Dec 2).
//
// Runs once a day from Vercel Cron (/api/nightly?job=nurture, 17:00 UTC = noon ET, 11 CT, 10 MT/AZ), so texts
// always land in the late morning everywhere (Tennessee bars marketing texts 8pm-8am). One step per person per run.
// Stops for anyone who bought a passport for the event (same email or phone), opted out of email, or replied STOP
// (GHL refuses those texts). Every send is recorded in nurture_sends so nothing goes twice.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { EVENTS, CITIES, SITE_URL, FROM_EMAIL, SUPPORT_EMAIL, POSTAL_ADDRESS, eventWindow, localNoon, spinPriceCents } from './config.js';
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
const money = (cents) => `$${(Number(cents || 0) / 100).toFixed(Number(cents) % 100 ? 2 : 0)}`;
const first = (n) => { const s = String(n || '').trim().split(/\s+/)[0]; return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'there'; };
const digits10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);

async function ensureTables() {
  await query(`CREATE TABLE IF NOT EXISTS nurture_sends (
    passport_id text NOT NULL, step text NOT NULL, channel text NOT NULL, result text,
    sent_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (passport_id, step))`);
  // The 10-minute checks look up today's runs in the events log; this keeps that quick as the log grows
  await query(`CREATE INDEX IF NOT EXISTS events_kind_at_idx ON events (kind, at)`).catch(() => {});
  await query(`CREATE TABLE IF NOT EXISTS sms_stops (
    passport_id text NOT NULL, step text, at timestamptz NOT NULL DEFAULT now())`);
  await query(`CREATE TABLE IF NOT EXISTS nurture_lineup (
    passport_id text PRIMARY KEY, keys text NOT NULL, at timestamptz NOT NULL DEFAULT now())`);
  await query(`CREATE TABLE IF NOT EXISTS email_optouts (email text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now())`);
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
const shortLink = (p, ev, step) => `getbitebook.com/c/${encodeURIComponent(p.id)}?s=${step}`;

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

const button = (href, text) => `<a class="btn" href="${href}" style="display:block;white-space:nowrap;background:${C.tomato};color:#ffffff;text-decoration:none;font-weight:800;font-size:19px;text-align:center;padding:16px;border:2.5px solid ${C.ink};${SANS}">${text}</a>`;

function shell({ label, body, footer }) {
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>@media (max-width:440px){.h1{font-size:23px!important}.badge{font-size:20px!important}.btn{font-size:18px!important;padding:15px 8px!important}}@media (max-width:360px){.h1{font-size:19px!important}.badge{font-size:17px!important}.btn{font-size:15px!important}}</style></head><body style="margin:0;background:${C.ink};${SANS};color:${C.ink}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.ink}"><tr><td align="center" style="padding:20px 10px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:${C.cream};border:2.5px solid ${C.ink}">
  <tr><td style="background:${C.ink};padding:12px 20px;${SANS}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
    <td valign="middle" style="line-height:0"><img src="${IMG_BASE}/img/bitebook-logo-email.png" width="172" height="32" alt="BiteBook" style="display:block;border:0;color:${C.cream};font-size:21px;font-weight:800"></td>
    <td align="right" valign="middle" style="color:${C.gold};${MONO};font-size:12px;letter-spacing:2px;font-weight:700">${esc(label)}</td></tr></table></td></tr>
  ${body}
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
  const full = money(ev.priceCents);
  const deal = restaurant.short || restaurant.deal;
  const hero = emailPhoto(p.city, restaurant, 'h', facts.photos);
  const others = pickOthers(facts, p.city, restaurant, 6, hero ? [hero.key] : []);
  const rest = Math.max(facts.count - 1 - others.length, 0);
  const subject = `Your free coupon: ${restaurant.name} ${ev.emoji}`;
  const html = shell({
    label: 'YOU WON!',
    body: `${heroRow(hero, restaurant.name)}
  <tr><td style="padding:16px 20px 4px;${SANS}">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.gold};border:2.5px dashed ${C.ink}"><tr>
      <td valign="middle" style="padding:12px 14px;${SANS}">
        <div style="${MONO};font-size:11px;letter-spacing:2px;font-weight:700">${esc(first(p.name).toUpperCase())}'S FREE COUPON</div>
        <div style="font-size:22px;font-weight:800;line-height:1.15;margin-top:3px">${esc(deal)}</div>
        <div style="font-weight:700;margin-top:2px">${esc(restaurant.name)}</div>
        <div style="${MONO};font-size:12px;margin-top:4px">GOOD ${esc(shortDates(ev).toUpperCase())}</div></td>
      <td width="96" align="right" valign="middle" style="padding:12px 14px 12px 0"><a href="${SITE_URL}/book/${p.id}" style="display:inline-block;background:${C.ink};color:${C.cream};text-decoration:none;font-weight:700;font-size:14px;padding:10px 12px;${SANS}">Open&nbsp;it&nbsp;→</a></td></tr></table>
    <div style="font-size:13px;color:${C.soft};margin-top:8px;text-align:center">Show the QR code at the restaurant.</div>
  </td></tr>
  ${others.length ? `<tr><td style="padding:24px 20px 4px;text-align:center;${SANS}">
    <div class="h1" style="font-size:32px;font-weight:800;line-height:1.1;white-space:nowrap">All ${facts.count} ${esc(ev.food)} deals: <s style="color:${C.soft};font-weight:400">${full}</s>&nbsp;<span style="color:${C.tomato}">${price}</span></div>
    ${facts.value >= 50 ? `<div style="margin-top:12px"><span class="badge" style="display:inline-block;background:${C.gold};border:2.5px solid ${C.ink};padding:6px 14px;font-size:24px;font-weight:800">${money(facts.value * 100)}+ in ${esc(ev.food)} deals</span></div>` : ''}
    <div style="font-size:14px;color:${C.soft};margin-top:10px">One coupon book · ${esc(shortDates(ev))}</div>
  </td></tr>
  <tr><td style="padding:14px 17px 0">${photoGrid(p, others, facts.photos)}
    ${rest ? `<div style="text-align:center;font-size:14px;${SANS}"><a href="${passportLink(p, ev, 'em1')}" style="color:${C.ink};font-weight:700">+ ${rest} more spots →</a></div>` : ''}</td></tr>
  <tr><td style="padding:14px 20px 22px;${SANS}">${button(checkoutLink(p, ev, 'em1'), `Get ${facts.count} deals for <s style="font-weight:400;opacity:.85">${full}</s> ${price} →`)}
    <div style="text-align:center;font-size:13px;color:${C.soft};margin-top:10px">Full refund if it's not for you.</div></td></tr>` : ''}`,
    footer: footerFor(p),
  });
  const text = `You won, ${first(p.name)}. Here's your free coupon:\n\n${deal}\n${restaurant.name}\n${restaurant.address || ''}\nGood ${ev.datesLabel}\n\nOpen your coupon: ${SITE_URL}/book/${p.id}\n\n`
    + (others.length ? `All ${facts.count} ${ev.food} deals for ${price} (normally ${full})${facts.value >= 50 ? `, ${money(facts.value * 100)}+ in deals` : ''}:\n`
      + others.map((g) => `- ${g.name}: ${g.deal}`).join('\n') + (rest ? `\n+ ${rest} more spots` : '')
      + `\n\n${checkoutLink(p, ev, 'em1')}\nFull refund if it's not for you.\n\n` : '')
    + `BiteBook · ${POSTAL_ADDRESS}\nUnsubscribe: ${unsubLink(p)}`;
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
  const card = (g) => `<tr><td style="padding:6px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:2px solid ${C.ink};background:#ffffff"><tr>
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
  <tr><td style="padding:14px 20px 22px;${SANS}">${button(checkoutLink(p, ev, 'em2'), `Get ${facts.count} deals for <s style="font-weight:400;opacity:.85">${money(ev.priceCents)}</s> ${price} →`)}
    ${countdownRow(cd)}
    <div style="text-align:center;font-size:13px;color:${C.soft};margin-top:8px">Full refund if it's not for you.</div></td></tr>`,
    footer: footerFor(p),
  });
  const text = `${first(p.name)}, remember your free ${ev.food} deal at ${restaurant.name}? Here's where to go next.\n\nPlan your next 3 stops:\n`
    + picks.map((g) => `- ${g.name}: ${g.deal}${g.area ? ` (${g.area})` : ''}`).join('\n') + (rest ? `\n...and ${rest} more spots in the book.` : '')
    + `\n\nGet all ${facts.count} deals for ${price} (normally ${money(ev.priceCents)}): ${checkoutLink(p, ev, 'em2')}\n${cd.line}.\nFull refund if it's not for you.\n\nBiteBook · ${POSTAL_ADDRESS}\nUnsubscribe: ${unsubLink(p)}`;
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
  const card = (g) => `<tr><td style="padding:6px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:2px solid ${C.ink};background:#ffffff"><tr>
      <td width="110" valign="top" style="line-height:0;border-right:2px solid ${C.ink}">${img(emailPhoto(p.city, g, 's', facts.photos), g.name, 110, 110)}</td>
      <td valign="middle" style="padding:8px 12px;${SANS}"><div style="${MONO};font-size:10px;letter-spacing:2px;color:${C.teal};font-weight:700">NEW</div><div style="font-weight:800;font-size:16px;line-height:1.2">${esc(g.name)}</div>
        <div style="color:${C.tomato};font-weight:700;font-size:15px;line-height:1.3;margin-top:2px">${esc(g.deal)}</div>
        ${g.area ? `<div style="font-size:12px;color:${C.soft};margin-top:2px">${esc(g.area)}</div>` : ''}</td></tr></table></td></tr>`;
  const subject = `${first(p.name)}, we added ${newSpots.length} more ${food} spots`;
  const html = shell({
    label: ev.name.toUpperCase(),
    body: `<tr><td style="padding:18px 20px 0;${SANS}">
    <div class="h1" style="font-size:26px;font-weight:800;line-height:1.15">${esc(first(p.name))}, we've added even more restaurants!</div>
    <div style="font-size:16px;margin-top:6px">Now <b>${facts.count} ${esc(food)} deals</b> in one book.</div>
  </td></tr>
  <tr><td style="padding:8px 20px 4px;${SANS}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${shown.map(card).join('')}</table>
    ${others > 0 ? `<div style="font-size:14px;color:${C.soft};margin-top:6px">…plus <a href="${passportLink(p, ev, 'em_more')}" style="color:${C.ink};font-weight:700">${others} more new spot${others > 1 ? 's' : ''}</a>.</div>` : ''}</td></tr>
  <tr><td style="padding:14px 20px 22px;${SANS}">${button(checkoutLink(p, ev, 'em_more'), `Get ${facts.count} deals for <s style="font-weight:400;opacity:.85">${money(ev.priceCents)}</s> ${price} →`)}
    ${limitedRow()}
    <div style="text-align:center;font-size:13px;color:${C.soft};margin-top:8px">Full refund if it's not for you.</div></td></tr>`,
    footer: footerFor(p),
  });
  const text = `${first(p.name)}, we've added even more restaurants! Now ${facts.count} ${food} deals in one book. New:\n`
    + shown.map((g) => `- ${g.name}: ${g.deal}${g.area ? ` (${g.area})` : ''}`).join('\n') + (others > 0 ? `\n...plus ${others} more new spot${others > 1 ? 's' : ''}.` : '')
    + `\n\nGet all ${facts.count} deals for ${price} (normally ${money(ev.priceCents)}): ${checkoutLink(p, ev, 'em_more')}\n🔥 Limited books available. Going fast.\nFull refund if it's not for you.\n\nBiteBook · ${POSTAL_ADDRESS}\nUnsubscribe: ${unsubLink(p)}`;
  return { subject, html, text };
}
// The text the day after: "Jessica, 4 more spots just joined Wing Month 🍗 / Sexy Pizza, AFC Wings + 2 more / Now 35 deals for $20:"
export function moreText({ p, ev, facts, newSpots }) {
  const names = newSpots.slice(0, 2).map((g) => g.name).join(', ') + (newSpots.length > 2 ? ` + ${newSpots.length - 2} more` : '');
  return `BiteBook: ${first(p.name)}, ${newSpots.length} more spots just joined ${ev.name} ${ev.emoji}\n\n${names}\n\nNow ${facts.count} deals for ${money(spinPriceCents(ev))}:\n${shortLink(p, ev, 'sms_more')}`;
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

export function smsText(step, { p, ev, restaurant, facts }) {
  const price = money(spinPriceCents(ev));
  if (step === 'cpn') {
    return `BiteBook: You won, ${first(p.name)}! 🎉\n\n${restaurant.name}\n${restaurant.short || restaurant.deal}\nGood ${shortDates(ev)}\n\nYour coupon: ${SITE_URL.replace(/^https?:\/\//, '')}/book/${p.id}\nReply STOP to opt out.`;
  }
  if (step === 'sms1') {
    return `BiteBook: ${first(p.name)}, ${restaurant.name} is 1 of ${facts.count} spots in ${ev.name} ${ev.emoji}\n\nWant to see the full list?`;
  }
  return `BiteBook: Easy gift for the ${ev.food} lover in your life 🎁\n\nAll ${facts.count} local ${ev.food} deals for just ${price}:\n${shortLink(p, ev, 'sms2')}`;
}

// The answer to anyone who texts back after text 1: a link to their city's coupon book page (every deal on a list
// and a map, with checkout on the same page), opened at their spin-winner price (/c/<id>?s=list, api/shop.js).
export function listText({ p, ev, facts }) {
  return `BiteBook: Here's every spot, with a map 🗺️\n${shortLink(p, ev, 'list')}\nSpin winners get all ${facts.count} for ${money(spinPriceCents(ev))} (20% off, limited time only).`;
}

// Picture attached to each text (null = plain text): the coupon text gets their restaurant's photo, text 2 the offer picture
function smsPicture(step, { p, ev, restaurant, facts }) {
  if (step === 'cpn') {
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
  return offerPicture({ tiles, count: facts.count, food: ev.food, full: money(ev.priceCents), price: money(spinPriceCents(ev)) });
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
    if (await optedOut(p.email)) result = 'skipped_optout';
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
    result = await sendCustomerSms({ cityId: p.city, name: p.name, email: p.email, phone: p.phone, message: step === MORE_SMS.id ? moreText({ ...ctx, newSpots }) : smsText(step, ctx), attachments: pic, kind: `nurture_${step}` });
  }
  // Errors are recorded too, so a broken step doesn't retry forever (the daily email shows the counts).
  // Exception: a "too many requests" (429) error is temporary, so the next run tries that person again
  // (see isRetryable) and this row gets overwritten with the new result.
  await query(`INSERT INTO nurture_sends (passport_id, step, channel, result) VALUES ($1, $2, $3, $4)
    ON CONFLICT (passport_id, step) DO UPDATE SET result = EXCLUDED.result, sent_at = now()
      WHERE nurture_sends.result LIKE '%(429)%' OR nurture_sends.result = 'error'`, [p.id, step, isEmail ? 'email' : 'sms', String(result).slice(0, 200)]);
  await logEvent(String(result).startsWith('error') ? 'nurture_failed' : 'nurture_sent', { passport: p.id, step, result: String(result).slice(0, 120) });
  return result;
}

// Temporary failures get tried again on the next run: email rate limits (429), and failed texts from the
// last 7 days (GHL returns a bare 'error'; on Nov 29 every text failed because the GHL keys lacked the
// texting permission). The daily report shows repeat failures, so nothing loops silently.
// Never retried the same day (20+ hours later): a timed-out text may have gone out anyway, and the city's run
// keeps going for a couple of hours after noon, so a same-day retry could double text someone.
const isRetryable = (result, sentAt) => {
  const r = String(result || '');
  const age = sentAt ? Date.now() - new Date(sentAt).getTime() : 0;
  if (r.includes('(429)')) return true;
  return r === 'error' && age > 20 * 3600000 && age < 7 * 86400000;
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
// - STOP etc.: recorded per text for the daily report (GHL already stops texting them).
// - A clear yes to text 1 ("yes", "yeah", "sure", "send it", 👍…): the list + map text, once.
// - Anything else (a question, "who is this", a no, a yes after they already got the list…): posted to Slack
//   for Sam and Will to answer by hand in GHL. Nothing automatic goes back.
const YES = /^\s*(y|ya|yah|yas|yes+|yeah+|yea|yep|yup|sure|ok|okay|k|please|pls|plz|absolutely|definitely|of course|i do|send( it| me| the list| list)?|show me|list|liked|loved|emphasized)\b/i;
const YES_EMOJI = /^\s*(👍|👌|🙌|🔥|✅|❤️|😍|🍗)+\s*$/u;
const STOP = /^\s*(stop|stopall|unsubscribe|cancel|end|quit)\s*[.!]*\s*$/i;
export const isYes = (body) => {
  const t = String(body || '').trim();
  return t.length <= 40 && (YES.test(t) || YES_EMOJI.test(t));
};

export async function handleSmsReply({ cityId, phone, body = '', name = '', contactId = '' }) {
  if (!CITIES[cityId]) return 'skipped_city';
  if (STOP.test(String(body))) return recordStop(cityId, phone);
  // Phone reactions: a like/love on Text 1's question counts as a yes; any other reaction needs no answer
  const { isReaction } = await import('./inbox.js');
  const reaction = isReaction(body);
  const likedQuestion = reaction && /^\s*(liked|loved|emphasized)\b/i.test(body) && /full list/i.test(body);
  if (reaction && !likedQuestion) return 'skipped_reaction';
  const result = (likedQuestion || isYes(body)) ? await sendListReply({ cityId, phone }) : 'not_a_yes';
  if (result === 'sent' || result === 'ok') return result;
  // Not answered automatically: tell Sam and Will, unless it's a restaurant (Will handles those in GHL)
  const lead = await leadByPhone(cityId, phone).catch(() => null);
  if (!lead && contactId) {
    const { isRestaurantContact } = await import('./ghl.js');
    if (await isRestaurantContact(cityId, contactId)) return 'skipped_restaurant';
  }
  const { slackReply } = await import('./slack.js');
  await slackReply({ cityId, phone, body, name: name || lead?.name, contactId, lastText: lead?.last_step, bought: lead ? await alreadyBought(lead).catch(() => false) : false, why: result });
  return `slack_${result}`;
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
  const restaurant = restaurantById(p.free_restaurant);
  if (!ev || !restaurant) return 'skipped_missing';
  await loadLineups();
  const facts = await cityFacts(CITIES[cityId], ev);
  const result = await sendCustomerSms({ cityId, name: p.name, email: p.email, phone: p.phone, message: listText({ p, ev, restaurant, facts }), kind: 'nurture_list' });
  await query(`INSERT INTO nurture_sends (passport_id, step, channel, result) VALUES ($1, 'list', 'sms', $2) ON CONFLICT (passport_id, step) DO NOTHING`, [p.id, String(result).slice(0, 200)]);
  await logEvent(String(result).startsWith('error') ? 'nurture_failed' : 'nurture_sent', { passport: p.id, step: 'list', result: String(result).slice(0, 120) });
  return result;
}

// Someone texted STOP (GHL already stops texting them): note which of our texts they got last, so the daily
// report shows where we lose the most people.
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
// One city at a time (cityId), at noon in the city's own time zone (asOf = that noon; see runNurtureByCity).
// Everything is judged as of local noon: a run that continues later (more due than one run can send) only sends
// what was already due at noon, so cadences don't change, and anything sent or tried since noon counts as done,
// so nobody gets two messages in a day.
export async function runNurture({ limit = 1000, dryRun = false, budgetMs = 270000, channels = ['email', 'sms'], asOf = null, cityId = null } = {}) {
  const started = Date.now();
  await ensureTables();
  await loadLineups();
  const leads = await query(
    `SELECT p.* FROM passports p
      WHERE p.source = 'free' AND p.is_test = 0 AND to_jsonb(p)->>'voided_at' IS NULL
        AND p.created_at > now() - interval '45 days'${cityId ? ' AND p.city = $1' : ''}
      ORDER BY p.created_at DESC`, cityId ? [cityId] : []);
  const sent = {};
  const lastAt = {};
  const asOfMs = asOf ? new Date(asOf).getTime() : null;
  for (const r of await query('SELECT passport_id, step, sent_at, result FROM nurture_sends')) {
    const sinceNoon = asOfMs && new Date(r.sent_at).getTime() >= asOfMs; // since this city's noon: handled today
    if (!sinceNoon && isRetryable(r.result, r.sent_at)) continue; // temporary failure last time: still due
    (sent[r.passport_id] ||= new Set()).add(r.step);
    const t = new Date(r.sent_at).getTime();
    if (!lastAt[r.passport_id] || t > lastAt[r.passport_id]) lastAt[r.passport_id] = t;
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
    if (!ev || !CITIES[p.city] || now >= eventWindow(p.city, ev.id).end.getTime()) { out.skipped++; continue; }
    const facts = await factsFor(p, ev);
    if (!lineups[p.id] && facts.groups?.length) firstSeen.push([p.id, JSON.stringify(lineupKeys(facts))]);
    const done = sent[p.id] || new Set();
    const ageHours = (now - new Date(p.created_at).getTime()) / 3600000;
    const sinceLast = lastAt[p.id] ? (now - lastAt[p.id]) / 3600000 : Infinity;
    const next = STEPS.find((s) => !done.has(s.id));
    if (next && ageHours >= next.minHours && sinceLast >= next.gapHours) {
      if (!channels.includes(next.id.startsWith('em') ? 'email' : 'sms')) { out.waitingForText++; continue; }
      due.push({ p, ev, step: next.id });
      continue;
    }
    // Nothing else due today: the one-time "we've added more restaurants" email, if enough joined since
    // Only after the 7-day messages are all done (after Text 2), so it never lands in between them
    if (!next && lineups[p.id] && !done.has(MORE.id) && channels.includes('email') && sinceLast >= MORE.gapHours) {
      const newSpots = newSpotsSince(facts, lineups[p.id]);
      if (newSpots.length >= MORE.min) due.push({ p, ev, step: MORE.id, newSpots });
    } else if (lineups[p.id] && done.has(MORE.id) && !done.has(MORE_SMS.id) && channels.includes('sms') && sinceLast >= MORE_SMS.gapHours) {
      const newSpots = newSpotsSince(facts, lineups[p.id]);
      if (newSpots.length >= MORE.min) due.push({ p, ev, step: MORE_SMS.id, newSpots });
    }
  }
  if (!dryRun) {
    for (const [id, keys] of firstSeen) {
      await query('INSERT INTO nurture_lineup (passport_id, keys) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, keys]).catch(() => {});
    }
  }
  out.due = due.length;
  const one = async ({ p, ev, step, newSpots }) => {
    if (await alreadyBought(p)) { out.bought++; return; }
    if (dryRun) { out.sent.push({ passport: p.id, city: p.city, step }); return; }
    const result = await sendStep(p, step, { facts: await factsFor(p, ev), newSpots });
    const why = result === 'error' && !step.startsWith('em') ? (await import('./ghl.js')).lastGhlError(`nurture_${step}`) : '';
    out.sent.push({ passport: p.id, city: p.city, step, result: String(result).slice(0, 120), ...(why ? { why } : {}) });
  };
  // 4 at a time, at most one batch per second: well under Resend's 10/second account limit
  // (the Nov 29 run sent too fast and got 15 "too many requests" errors), with room for spin-page emails.
  let i = 0;
  while (i < due.length && out.sent.length < limit) {
    if (Date.now() - started > budgetMs) { out.timedOut = true; break; }
    const batchStart = Date.now();
    await Promise.all(due.slice(i, i + 4).map((d) => one(d).catch((e) => {
      out.sent.push({ passport: d.p.id, city: d.p.city, step: d.step, result: `error: ${String(e.message || e).slice(0, 100)}` });
    })));
    i += 4;
    const wait = 1000 - (Date.now() - batchStart);
    if (wait > 0 && i < due.length) await new Promise((r) => setTimeout(r, wait));
  }
  out.remaining = Math.max(due.length - i, 0);
  out.ms = Date.now() - started;
  return out;
}

// ---------------------------------------------------------------- by city, at local noon
// Cron every 10 minutes (vercel.json). Each city's follow-ups start at noon in its own time zone. If more are due
// than one run can send (1,000 messages / 4.5 minutes), the next 10-minute check carries on for that city until
// everyone due at noon is done, for up to WINDOW_HOURS. Each city has its own limits, so adding a city adds room.
// New cities in CITIES are included automatically. One combined report email per day, after the last city.
const WINDOW_HOURS = 3;
const compact = (out) => ({ ...out, sent: out.sent.map(({ step, city, result, why }) => ({ step, city, result, ...(why ? { why } : {}) })) });

async function cityRunsToday(cityId, noon, query) {
  const rows = await query(`SELECT detail FROM events WHERE kind = 'nurture_run' AND at >= $1 AND detail::jsonb->>'city' = $2 ORDER BY at`,
    [noon.toISOString(), cityId]);
  return rows.map((r) => { try { return JSON.parse(r.detail); } catch { return null; } }).filter(Boolean);
}
const finished = (runs) => runs.length > 0 && !runs[runs.length - 1].remaining && !runs[runs.length - 1].timedOut;

// deps: only for tests (fake database and sending)
export async function runNurtureByCity({ now = new Date(), budgetMs = 270000, deps = {} } = {}) {
  const { query = dbQuery, logEvent = dbLogEvent, runNurture = runNurtureReal, reportRun = reportRunReal, ensureTables = ensureTablesReal } = deps;
  await ensureTables();
  const started = Date.now();
  const cities = Object.keys(CITIES).map((id) => ({ id, noon: localNoon(id, now) })).sort((a, b) => a.noon - b.noon);
  const ran = [];
  for (const { id, noon } of cities) {
    const windowEnd = noon.getTime() + WINDOW_HOURS * 3600000;
    if (now < noon || now.getTime() >= windowEnd) continue;
    if (finished(await cityRunsToday(id, noon, query))) continue;
    const left = budgetMs - (Date.now() - started);
    if (left < 30000) break; // the next 10-minute check picks this city up
    const out = await runNurture({ cityId: id, asOf: noon, budgetMs: left });
    await logEvent('nurture_run', { city: id, asOf: noon.toISOString(), checked: out.checked, due: out.due, bought: out.bought,
      sent: out.sent.length, remaining: out.remaining, timedOut: out.timedOut, ms: out.ms, results: compact(out).sent });
    ran.push({ city: id, checked: out.checked, due: out.due, sent: out.sent.length, remaining: out.remaining });
  }
  // Report and backlog warning once every city's window has closed or its run has finished
  let allDone = true;
  const today = [];
  for (const { id, noon } of cities) {
    const runs = await cityRunsToday(id, noon, query);
    const closed = now.getTime() >= noon.getTime() + WINDOW_HOURS * 3600000;
    if (!finished(runs) && !closed) { allDone = false; continue; }
    today.push({ id, noon, runs, closed });
  }
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(now);
  if (allDone && today.some((c) => c.runs.length)) {
    const already = await query(`SELECT 1 FROM events WHERE kind = 'nurture_report' AND detail::jsonb->>'day' = $1 LIMIT 1`, [day]);
    if (!already.length) {
      await logEvent('nurture_report', { day });
      const merged = { checked: 0, due: 0, sent: [], bought: 0, remaining: 0, timedOut: false, waitingForText: 0, ms: 0 };
      for (const c of today) {
        const first = c.runs[0];
        const last = c.runs[c.runs.length - 1];
        if (!first) continue;
        merged.checked += first.checked || 0;
        merged.due += first.due || 0;
        merged.bought += c.runs.reduce((n, r) => n + (r.bought || 0), 0);
        merged.sent.push(...c.runs.flatMap((r) => r.results || []));
        merged.ms += c.runs.reduce((n, r) => n + (r.ms || 0), 0);
        if (last.remaining) { merged.remaining += last.remaining; merged.timedOut = true; }
        // Still due when the city's window closed: they'll be a day late. Warn in #site-alerts.
        if (last.remaining) await logEvent('nurture_backlog_failed', { city: c.id, still_due: last.remaining });
      }
      await reportRun(merged).catch((e) => logEvent('nurture_failed', { step: 'report', error: String(e.message || e).slice(0, 300) }));
    }
  }
  return { ran, ms: Date.now() - started };
}

const dbQuery = (...a) => query(...a);
const dbLogEvent = (...a) => logEvent(...a);
const runNurtureReal = (...a) => runNurture(...a);
const reportRunReal = (...a) => reportRun(...a);
const ensureTablesReal = () => ensureTables();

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
  const names = { em1: 'Email 1 (coupon)', sms1: 'Text 1 (day 2)', em2: 'Email 2 (day 4)', sms2: 'Text 2 (day 7)', [MORE.id]: 'More restaurants email', [MORE_SMS.id]: 'More restaurants text' };
  const rows = [...STEPS, MORE, MORE_SMS].map((s) => {
    const b = byStep[s.id] || { sent: 0, skipped: 0, failed: 0, cities: {} };
    const c = Object.entries(b.cities).map(([k, v]) => `${CITIES[k]?.name || k} ${v}`).join(', ');
    return `<tr><td style="padding:6px 8px;border-bottom:1px solid #e6dcc6">${names[s.id]}</td>
      <td style="padding:6px 8px;border-bottom:1px solid #e6dcc6;text-align:center;font-weight:700">${b.sent}</td>
      <td style="padding:6px 8px;border-bottom:1px solid #e6dcc6;text-align:center;color:${b.failed ? '#C8371D' : '#5E5246'}">${b.failed}</td>
      <td style="padding:6px 8px;border-bottom:1px solid #e6dcc6;color:#5E5246;font-size:13px">${esc(c)}</td></tr>`;
  }).join('');
  const problems = [];
  if (failed.length) problems.push(`<b>${failed.length} failed.</b> First error: ${esc(String(failed[0].why || failed[0].result).slice(0, 160))}`);
  if (out.timedOut) problems.push(`<b>${out.remaining}</b> were still due when the sending window closed. They go out tomorrow (a day late).`);
  let textSamples = '';
  for (const step of ['sms1', 'sms2']) {
    if (!byStep[step]?.sent) continue;
    const t = await previewText(step, out.sent.find((x) => x.step === step && isOk(x.result))?.city).catch(() => '');
    if (t) textSamples += `<p style="font-size:13px;margin:8px 0 0;padding:8px 10px;background:#F4EDDC;border-radius:8px"><b>${names[step]} as sent:</b><br>${esc(t)}</p>`;
  }
  const smsNames = { cpn: 'Coupon text', sms1: 'Text 1', list: 'Text 1 reply', sms2: 'Text 2', sms_more: 'More spots text' };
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
export async function previewEmail({ cityId, step = 'em1', restaurant: pick = '', name = 'Sam', to = '', send = false }) {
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
  if (['cpn', 'sms1', 'sms2', 'list', 'sms_more'].includes(step)) {
    const ctx = { p, ev, restaurant, facts };
    const text = step === 'list' ? listText(ctx)
      : step === 'sms_more' ? moreText({ ...ctx, newSpots: pickOthers(facts, cityId, restaurant, 4, [], { fullRows: false }) })
      : smsText(step, ctx);
    const picture = ['list', 'sms_more'].includes(step) ? null : smsPicture(step, ctx);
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
