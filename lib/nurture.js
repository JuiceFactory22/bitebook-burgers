// Follow-ups for spin-wheel winners who haven't bought the passport yet (Nov 28, 2026).
// Copy and timing are the master copy in the project doc messaging/MESSAGING-CADENCES.md (WING-NUR-*).
//
//   em1  right after the claim (sent from the spin claim itself; the daily run catches anyone it missed)
//   sms1 about 1 day after the claim
//   em2  3+ days after the claim
//   sms2 7+ days after the claim
//
// Runs once a day from Vercel Cron (/api/nightly?job=nurture, 17:00 UTC = noon ET, 11 CT, 10 MT/AZ), so texts
// always land in the late morning everywhere (Tennessee bars marketing texts 8pm-8am). One step per person per run.
// Stops for anyone who bought a passport for the event (same email or phone), opted out of email, or replied STOP
// (GHL refuses those texts). Every send is recorded in nurture_sends so nothing goes twice.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { EVENTS, CITIES, SITE_URL, FROM_EMAIL, SUPPORT_EMAIL, POSTAL_ADDRESS, eventWindow, spinPriceCents } from './config.js';
import { esc } from './html.js';
import { query, logEvent } from './db.js';
import { liveLineup } from './sheet.js';
import { restaurantById, loadLineups } from './restaurants.js';
import { sendCustomerSms } from './ghl.js';
import { isValidEmail } from './validate.js';

const WWW = 'https://www.getbitebook.com';
// minHours: since the claim. gapHours: since the previous step, so people who joined before this went live
// still get the messages spread out, not on back-to-back days.
const STEPS = [
  { id: 'em1', minHours: 0, gapHours: 0 },
  { id: 'sms1', minHours: 20, gapHours: 20 },
  { id: 'em2', minHours: 70, gapHours: 44 },
  { id: 'sms2', minHours: 166, gapHours: 92 },
];
const money = (cents) => `$${(Number(cents || 0) / 100).toFixed(Number(cents) % 100 ? 2 : 0)}`;
const first = (n) => { const s = String(n || '').trim().split(/\s+/)[0]; return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'there'; };
const digits10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);

async function ensureTables() {
  await query(`CREATE TABLE IF NOT EXISTS nurture_sends (
    passport_id text NOT NULL, step text NOT NULL, channel text NOT NULL, result text,
    sent_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (passport_id, step))`);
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
  const groups = (live?.groups || []).filter((g) => g.deal);
  const top = [...groups].sort((a, b) => (b.value || 0) - (a.value || 0)).slice(0, 6);
  return {
    count: live?.stats.count || groups.length,
    value: Math.floor((live?.stats.value || 0) / 10) * 10,
    top,
  };
}

const checkoutLink = (p, ev, step) => `${WWW}/spin/${ev.slug}/${p.city}/checkout?offer=${encodeURIComponent(p.id)}&src=nurture-${step}#buy`;
// Short link for texts (long links cost extra text segments and look spammy): /c/<coupon id>?s=<step>
// redirects to the spin-winner checkout for that coupon's city (api/shop.js op=go).
const shortLink = (p, ev, step) => `getbitebook.com/c/${encodeURIComponent(p.id)}?s=${step}`;

function shell({ label, body, footer }) {
  return `<!doctype html><html><body style="margin:0;background:#FBF4E4;font-family:Helvetica,Arial,sans-serif;color:#1F1A15">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FBF4E4"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#FFFDF7;border:2px solid #1F1A15;border-radius:14px;overflow:hidden">
  <tr><td style="background:#1F1A15;padding:16px 22px;color:#FBF4E4;font-size:22px;font-weight:800">BiteBook
    <span style="float:right;color:#F2B33D;font-family:Courier,monospace;font-size:12px;letter-spacing:1.5px;line-height:30px">${esc(label)}</span></td></tr>
  ${body}
  <tr><td style="background:#1F1A15;color:#FBF4E4;padding:12px 22px;font-family:Courier,monospace;font-size:12px">getbitebook.com</td></tr>
  <tr><td style="padding:10px 22px;font-size:11px;line-height:1.5;color:#5E5246">${footer}</td></tr>
</table></td></tr></table></body></html>`;
}
const button = (href, text) => `<a href="${href}" style="display:block;background:#C8371D;color:#ffffff;text-decoration:none;font-weight:700;font-size:18px;text-align:center;padding:16px;border-radius:12px;border:2px solid #1F1A15">${esc(text)}</a>`;
const dealRows = (list) => list.map((g) => `<tr><td style="padding:7px 0;border-bottom:1px solid #eadfc8;font-size:15px;line-height:1.35"><b>${esc(g.name)}</b>${g.area ? ` <span style="color:#5E5246;font-size:13px">· ${esc(g.area)}</span>` : ''}<br><span style="color:#C8371D;font-weight:700">${esc(g.deal)}</span></td></tr>`).join('');

// em1: the free coupon + "this is 1 of N deals" (transactional coupon delivery with a soft offer)
export function couponEmail({ p, ev, city, restaurant, facts }) {
  const price = money(spinPriceCents(ev));
  const others = facts.top.filter((g) => g.name !== restaurant.name).slice(0, 4);
  const more = Math.max(facts.count - 1, 0);
  const subject = `Your free coupon: ${restaurant.name} ${ev.emoji}`;
  const html = shell({
    label: 'FREE COUPON',
    body: `
  <tr><td style="padding:24px 22px 8px">
    <div style="font-size:24px;font-weight:800;line-height:1.2">You won, ${esc(first(p.name))}.</div>
    <div style="background:#F2B33D;border:2px solid #1F1A15;border-radius:12px;padding:14px 16px;margin-top:14px">
      <div style="font-size:20px;font-weight:800">${esc(restaurant.short || restaurant.deal)}</div>
      <div style="font-weight:700;margin-top:4px">${esc(restaurant.name)}</div>
      <div style="font-size:14px;color:#5E5246">${esc(restaurant.address || '')}</div>
    </div>
  </td></tr>
  <tr><td style="padding:10px 22px">
    ${button(`${SITE_URL}/book/${p.id}`, 'Open my coupon →')}
    <p style="font-size:15px;line-height:1.5;margin:12px 0 0">Show the QR code at the restaurant any day from <b>${esc(ev.datesLabel)}</b>. Staff scan it and you're set.</p>
  </td></tr>
  ${more ? `<tr><td style="padding:18px 22px 4px">
    <div style="font-size:18px;font-weight:800">That's 1 of ${facts.count} ${esc(ev.food)} deals in ${esc(city.area)}.</div>
    <p style="font-size:15px;line-height:1.5;margin:8px 0">The passport has a deal at every one of them${facts.value ? `, over ${money(facts.value * 100)} in savings` : ''}. As a spin winner you get it for <b>${price}</b> (normally ${money(ev.priceCents)}).</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${dealRows(others)}</table>
  </td></tr>
  <tr><td style="padding:12px 22px 22px">${button(checkoutLink(p, ev, 'em1'), `Get all ${facts.count} deals for ${price} →`)}
    <p style="font-size:13px;color:#5E5246;margin:10px 0 0">Not happy for any reason? Full refund, no hassle.</p></td></tr>` : ''}`,
    footer: `BiteBook · ${esc(POSTAL_ADDRESS)}<br>Questions? Just reply. <a href="${unsubLink(p)}" style="color:#5E5246">Unsubscribe from BiteBook emails</a>`,
  });
  const text = `You won, ${first(p.name)}.\n\n${restaurant.short || restaurant.deal}\n${restaurant.name}\n${restaurant.address || ''}\n\nOpen your coupon: ${SITE_URL}/book/${p.id}\nShow the QR code at the restaurant any day from ${ev.datesLabel}.\n\n`
    + (more ? `That's 1 of ${facts.count} ${ev.food} deals in ${city.area}. Spin winners get all of them for ${price} (normally ${money(ev.priceCents)}): ${checkoutLink(p, ev, 'em1')}\nFull refund if it's not for you.\n\n` : '')
    + `BiteBook · ${POSTAL_ADDRESS}\nUnsubscribe: ${unsubLink(p)}`;
  return { subject, html, text };
}

// em2: day 3, the lineup + savings math
export function lineupEmail({ p, ev, city, restaurant, facts }) {
  const price = money(spinPriceCents(ev));
  const subject = `${facts.count} ${ev.food} deals near you, one ${price} passport`;
  const html = shell({
    label: ev.name.toUpperCase(),
    body: `
  <tr><td style="padding:24px 22px 8px">
    <div style="font-size:22px;font-weight:800;line-height:1.25">Hi ${esc(first(p.name))}, your coupon at ${esc(restaurant.name)} is saved for ${esc(ev.startLabel.replace(/^\w+,\s*/, ''))}.</div>
    <p style="font-size:16px;line-height:1.5;margin:12px 0">Here's what else is in this year's ${esc(ev.name)} passport for ${esc(city.area)}: ${facts.count} local spots${facts.value ? `, over ${money(facts.value * 100)} in deals` : ''}, all month long.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${dealRows(facts.top)}</table>
    <p style="font-size:15px;line-height:1.5;margin:12px 0 0">Spin winners pay <b>${price}</b> instead of ${money(ev.priceCents)}. Use 3 deals and it's paid for.</p>
  </td></tr>
  <tr><td style="padding:12px 22px 22px">${button(checkoutLink(p, ev, 'em2'), `See all ${facts.count} deals →`)}
    <p style="font-size:13px;color:#5E5246;margin:10px 0 0">Every deal is exclusive to BiteBook. Restaurants don't pay to be in it. Full refund if it's not for you.</p></td></tr>`,
    footer: `BiteBook · ${esc(POSTAL_ADDRESS)}<br>Questions? Just reply. <a href="${unsubLink(p)}" style="color:#5E5246">Unsubscribe from BiteBook emails</a>`,
  });
  const text = `Hi ${first(p.name)}, your coupon at ${restaurant.name} is saved.\n\n${facts.count} spots in ${city.area}${facts.value ? `, over ${money(facts.value * 100)} in deals` : ''}:\n`
    + facts.top.map((g) => `- ${g.name}: ${g.deal}`).join('\n')
    + `\n\nSpin winners pay ${price} instead of ${money(ev.priceCents)}: ${checkoutLink(p, ev, 'em2')}\nFull refund if it's not for you.\n\nBiteBook · ${POSTAL_ADDRESS}\nUnsubscribe: ${unsubLink(p)}`;
  return { subject, html, text };
}

export function smsText(step, { p, ev, restaurant, facts }) {
  const price = money(spinPriceCents(ev));
  if (step === 'sms1') {
    return `BiteBook: ${first(p.name)}, your free coupon at ${restaurant.name} is saved for Wing Month (starts ${ev.startLabel.replace(/^\w+,\s*/, '')}). Want all ${facts.count} wing deals for ${price}? ${shortLink(p, ev, 'sms1')} Reply STOP to opt out.`;
  }
  return `BiteBook: Wing Month starts ${ev.startLabel.replace(/^\w+,\s*/, '')}. Your ${price} spin-winner price for all ${facts.count} wing deals is still here: ${shortLink(p, ev, 'sms2')} Reply STOP to opt out.`;
}

async function sendEmail({ p, to, subject, html, text }, retried = false) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY is not set');
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: FROM_EMAIL, to: [to], reply_to: SUPPORT_EMAIL, subject, html, text,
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

export async function sendStep(p, step, { facts: givenFacts } = {}) {
  const ev = EVENTS[p.event];
  const city = CITIES[p.city];
  const restaurant = restaurantById(p.free_restaurant);
  if (!ev || !city || !restaurant) return 'skipped_missing';
  const facts = givenFacts || await cityFacts(city, ev);
  const isEmail = step.startsWith('em');
  let result;
  if (isEmail) {
    if (await optedOut(p.email)) result = 'skipped_optout';
    else if (!isValidEmail(p.email)) result = 'skipped_bad_email';
    else {
      const msg = step === 'em1' ? couponEmail({ p, ev, city, restaurant, facts }) : lineupEmail({ p, ev, city, restaurant, facts });
      result = await sendEmail({ p, to: p.email.trim(), ...msg }).catch((e) => {
        const m = String(e.message || e);
        // Resend rejecting the address itself is the customer's typo, not a site problem
        if (/\(422\).*Invalid `to` field/i.test(m)) return 'skipped_bad_email';
        return `error: ${m.slice(0, 150)}`;
      });
    }
  } else if (!p.phone || String(p.text_ok) === '0') {
    result = 'skipped_no_phone';
  } else {
    result = await sendCustomerSms({ cityId: p.city, name: p.name, email: p.email, phone: p.phone, message: smsText(step, { p, ev, restaurant, facts }), kind: `nurture_${step}` });
  }
  // Errors are recorded too, so a broken step doesn't retry forever (the daily email shows the counts).
  // Exception: a "too many requests" (429) error is temporary, so the next run tries that person again
  // (see isRetryable) and this row gets overwritten with the new result.
  await query(`INSERT INTO nurture_sends (passport_id, step, channel, result) VALUES ($1, $2, $3, $4)
    ON CONFLICT (passport_id, step) DO UPDATE SET result = EXCLUDED.result, sent_at = now()
      WHERE nurture_sends.result LIKE '%(429)%' OR nurture_sends.result = 'error'`, [p.id, step, isEmail ? 'email' : 'sms', String(result).slice(0, 200)]);
  const r = String(result);
  const kind = r.startsWith('error') ? 'nurture_failed' : r.startsWith('skipped') ? 'nurture_skipped' : 'nurture_sent';
  // A failed text was already posted to Slack by the GHL code (ghl_error), so don't post it twice.
  await logEvent(kind, { passport: p.id, step, result: r.slice(0, 120) }, { alert: isEmail });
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

// ---------------------------------------------------------------- the daily run
// Newest leads first: yesterday's spinners are the warmest, so their 1-day text must not wait behind a backlog.
// The run stops itself before the function time limit (budgetMs) and reports how many are still due, so a big
// backlog spreads over a few days instead of the whole run being cut off with nothing recorded.
export async function runNurture({ limit = 250, dryRun = false, budgetMs = 45000, channels = ['email', 'sms'] } = {}) {
  const started = Date.now();
  await ensureTables();
  await loadLineups();
  const leads = await query(
    `SELECT p.* FROM passports p
      WHERE p.source = 'free' AND p.is_test = 0 AND to_jsonb(p)->>'voided_at' IS NULL
        AND p.created_at > now() - interval '45 days'
      ORDER BY p.created_at DESC`);
  const sent = {};
  const lastAt = {};
  for (const r of await query('SELECT passport_id, step, sent_at, result FROM nurture_sends')) {
    if (isRetryable(r.result, r.sent_at)) continue; // temporary failure last time: still due
    (sent[r.passport_id] ||= new Set()).add(r.step);
    const t = new Date(r.sent_at).getTime();
    if (!lastAt[r.passport_id] || t > lastAt[r.passport_id]) lastAt[r.passport_id] = t;
  }
  const out = { checked: leads.length, due: 0, sent: [], skipped: 0, bought: 0, remaining: 0, timedOut: false, waitingForText: 0 };
  const now = Date.now();
  // Who is due a step right now (cheap checks only)
  const due = [];
  for (const p of leads) {
    const ev = EVENTS[p.event];
    if (!ev || !CITIES[p.city] || now >= eventWindow(p.city, ev.id).end.getTime()) { out.skipped++; continue; }
    const done = sent[p.id] || new Set();
    const next = STEPS.find((s) => !done.has(s.id));
    if (!next) continue;
    const ageHours = (now - new Date(p.created_at).getTime()) / 3600000;
    if (ageHours < next.minHours) continue;
    if (lastAt[p.id] && (now - lastAt[p.id]) / 3600000 < next.gapHours) continue;
    if (!channels.includes(next.id.startsWith('em') ? 'email' : 'sms')) { out.waitingForText++; continue; }
    due.push({ p, ev, step: next.id });
  }
  out.due = due.length;
  const factsCache = {};
  const one = async ({ p, ev, step }) => {
    if (await alreadyBought(p)) { out.bought++; return; }
    if (dryRun) { out.sent.push({ passport: p.id, city: p.city, step }); return; }
    const key = `${p.city}|${p.event}`;
    factsCache[key] ||= cityFacts(CITIES[p.city], ev);
    const result = await sendStep(p, step, { facts: await factsCache[key] });
    out.sent.push({ passport: p.id, city: p.city, step, result: String(result).slice(0, 120) });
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
  const names = { em1: 'Email 1 (coupon)', sms1: 'Text 1 (day 1)', em2: 'Email 2 (day 3)', sms2: 'Text 2 (day 7)' };
  const rows = STEPS.map((s) => {
    const b = byStep[s.id] || { sent: 0, skipped: 0, failed: 0, cities: {} };
    const c = Object.entries(b.cities).map(([k, v]) => `${CITIES[k]?.name || k} ${v}`).join(', ');
    return `<tr><td style="padding:6px 8px;border-bottom:1px solid #e6dcc6">${names[s.id]}</td>
      <td style="padding:6px 8px;border-bottom:1px solid #e6dcc6;text-align:center;font-weight:700">${b.sent}</td>
      <td style="padding:6px 8px;border-bottom:1px solid #e6dcc6;text-align:center;color:${b.failed ? '#C8371D' : '#5E5246'}">${b.failed}</td>
      <td style="padding:6px 8px;border-bottom:1px solid #e6dcc6;color:#5E5246;font-size:13px">${esc(c)}</td></tr>`;
  }).join('');
  const problems = [];
  if (failed.length) problems.push(`<b>${failed.length} failed.</b> First error: ${esc(String(failed[0].result).slice(0, 160))}`);
  if (out.timedOut) problems.push(`Ran out of time with <b>${out.remaining}</b> still due. They go out on the next run.`);
  let textSamples = '';
  for (const step of ['sms1', 'sms2']) {
    if (!byStep[step]?.sent) continue;
    const t = await previewText(step, out.sent.find((x) => x.step === step && isOk(x.result))?.city).catch(() => '');
    if (t) textSamples += `<p style="font-size:13px;margin:8px 0 0;padding:8px 10px;background:#F4EDDC;border-radius:8px"><b>${names[step]} as sent:</b><br>${esc(t)}</p>`;
  }
  const subject = `BiteBook follow-ups: ${totalSent} sent${failed.length ? `, ${failed.length} FAILED` : ''}${out.remaining ? `, ${out.remaining} still due` : ''}`;
  const html = `<!doctype html><html><body style="margin:0;background:#FBF4E4;font-family:Helvetica,Arial,sans-serif;color:#1F1A15">
<div style="max-width:560px;margin:0 auto;padding:20px 12px">
<div style="background:#1F1A15;color:#FBF4E4;padding:14px 18px;border-radius:12px 12px 0 0;font-weight:800;font-size:20px">BiteBook <span style="float:right;color:#F2B33D;font-family:Courier,monospace;font-size:12px;line-height:26px">${esc(label.toUpperCase())}</span></div>
<div style="background:#FFFDF7;border:2px solid #1F1A15;border-top:0;border-radius:0 0 12px 12px;padding:16px 18px;font-size:15px;line-height:1.5">
<p style="margin:0 0 10px">Spin winners who haven't bought: <b>${out.checked}</b> checked · <b>${out.due}</b> due a message · <b>${totalSent}</b> sent · ${out.bought} skipped because they already bought.</p>
${problems.length ? `<p style="margin:0 0 10px;color:#C8371D">${problems.join('<br>')}</p>` : '<p style="margin:0 0 10px;color:#2E7D32">No errors.</p>'}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;border:1px solid #1F1A15">
<tr style="background:#1F1A15;color:#FBF4E4;font-family:Courier,monospace;font-size:11px"><td style="padding:6px 8px">MESSAGE</td><td style="padding:6px 8px;text-align:center">SENT</td><td style="padding:6px 8px;text-align:center">FAILED</td><td style="padding:6px 8px">BY CITY</td></tr>${rows}</table>
${textSamples}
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
