// "Your deal is confirmed" message to a restaurant, sent by itself when its row on the backend sheet turns Confirmed
// (Sam, Dec 31). Before this it was sent by hand from a chat, so a row confirmed any other way never heard from us.
//
// How it works (cron every 10 minutes, api/nightly.js ?job=confirm):
//   1. Read the Restaurants tab through the sheet feed (lib/sheet.js).
//   2. A Confirmed row we haven't seen goes in the deal_confirmations table as 'waiting'.
//   3. Once it has waited WAIT_MIN minutes and is still Confirmed, the message goes out the way the restaurant
//      asked to be reached: email -> email, text or phone -> text (Sam: nobody has time to call each one).
//      No usable phone -> email instead, and the other way round.
//   4. The row is marked 'sent', so a restaurant is told once per sheet row, ever.
//
// It sends nothing unless ALL of these are true:
//   - the switch is on: outreach_settings confirm = 'on' (off until Sam says so)
//   - the row turned Confirmed after the switch went on. Every row already Confirmed is saved as 'before_launch'
//     and never messaged, so switching this on can't message the ~140 places confirmed earlier
//   - the sheet feed answers its contacts request (see contactsByCode). If it can't, this run sends nothing and
//     the rows keep their place in line
//   - the row has its ShortDeal (the daily deal sync fills it), and it is 9 AM to 8 PM in the restaurant's city
// A send that fails is never retried by itself (a text can go out even when GoHighLevel reports an error):
// it posts to #restaurants for a person to check.
import { query, logEvent } from './db.js';
import { CITIES, EVENTS, SITE_URL, SUPPORT_EMAIL } from './config.js';
import { esc } from './html.js';
import { bigSpender, bonusLine } from './bonus.js';

export const WAIT_MIN = 15; // time to undo a row marked Confirmed by mistake
const PER_RUN = 10;
const FROM = 'Will at BiteBook <info@getbitebook.com>';
const SIGN_OFF = ['Will', 'Founder, BiteBook'];
const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

// Contact name, email, phone and preferred method per restaurant code. The site's usual copy of the sheet holds
// only the public columns (lib/sheet.js), so contacts are asked for on their own (&contacts=1, feed Version 6,
// Dec 31), only here, only when there is somebody to message, and never saved in the database.
async function contactsByCode() {
  const r = await fetch(`${process.env.SHEET_FEED_URL}?token=${encodeURIComponent(process.env.SHEET_FEED_TOKEN)}&contacts=1`,
    { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const data = await r.json();
  if (!Array.isArray(data.contacts)) throw new Error(data.error || 'the feed sent no contacts');
  return new Map(data.contacts.map((c) => [String(c.RestaurantCode || '').trim(), c]));
}

const clean = (v) => String(v ?? '').trim();
const lower = (v) => clean(v).toLowerCase();
const etDate = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d);
const localHour = (tz, d) => Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(d));
const phone10 = (p) => { const d = clean(p).replace(/\D/g, ''); return d.length === 11 && d.startsWith('1') ? d.slice(1) : d.length === 10 ? d : ''; };
const firstName = (n) => { const f = clean(n).split(/\s+/)[0] || ''; return f ? f.charAt(0).toUpperCase() + f.slice(1) : ''; };

// Which Confirmed rows count: a restaurant code, a real city, and not the old hand-kept Burger Blastoff list
export function confirmedRows(rows) {
  const out = new Map();
  for (const r of rows || []) {
    if (lower(r.Status) !== 'confirmed') continue;
    const code = clean(r.RestaurantCode);
    if (!code || !CITIES[lower(r.City)] || /burger/i.test(clean(r.Event))) continue;
    if (!out.has(code)) out.set(code, r);
  }
  return out;
}

// The event a row belongs to, if it has an end date that has passed (no message for an event that is over)
function eventOver(row, today) {
  const ev = Object.values(EVENTS).find((e) => lower(row.Event).includes(e.name.toLowerCase()));
  const ongoing = !/\b20\d\d\b/.test(clean(row.Event)); // no year in the name = a year-round spot (Will, Dec 30)
  return !!ev && !ongoing && ev.endDate < today;
}

// How this restaurant gets the message: { via: 'email' | 'text', to } or null when there's no way to reach them
export function reach(row) {
  const email = lower(row.PrimaryContactEmail), phone = phone10(row.PrimaryContactPhone);
  const okEmail = EMAIL_RE.test(email);
  const wants = lower(row.PrimaryPreferredMethod);
  if (wants === 'email' && okEmail) return { via: 'email', to: email };
  if (phone && wants !== 'email') return { via: 'text', to: phone }; // text, phone or blank
  if (okEmail) return { via: 'email', to: email };
  if (phone) return { via: 'text', to: phone };
  return null;
}

// Wording: Sam, Dec 31. Year-round, so no event name and no dates.
export function confirmationMessage(row) {
  const first = firstName(row.PrimaryContactName);
  const deal = clean(row.ShortDeal);
  const terms = clean(row.CouponTerms).split(';').map((t) => t.trim()).filter(Boolean).join(', ');
  const bonus = bonusLine(bigSpender(row.CouponDetails));
  const hi = `Hi ${first || 'there'}, your BiteBook deal is confirmed! Here's what pass holders will see`;
  const dealLines = [deal, terms, bonus].filter(Boolean);
  const close = "Want to change anything? Just let us know. And if you haven't already sent us your logo and a few raw photos or videos, just send them here and we'll start promoting you.";
  const text = [hi, dealLines.join('\n'), close, SIGN_OFF.join('\n')].join('\n\n'); // name, then title on its own line
  const subject = 'Your BiteBook deal is confirmed';
  // Dark logo bar over a white card, like the day 7 email (Sam's pick, Dec 31: "B"). The words stay plain underneath.
  const p = (inner, last = false) => `<p style="margin:0${last ? '' : ' 0 16px'}">${inner}</p>`;
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light"><style>:root{color-scheme:light only;supported-color-schemes:light}</style></head>
<body style="margin:0;background:#F6F1E6;font-family:Helvetica,Arial,sans-serif;color:#1F1A15">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F6F1E6"><tr><td align="center" style="padding:22px 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #E4DED2;border-radius:14px;border-collapse:separate;overflow:hidden">
<tr><td style="background:#1F1A15;padding:16px 24px;line-height:0"><img src="${SITE_URL}/img/bitebook-logo-email.png" width="150" height="28" alt="BiteBook" style="display:inline-block;border:0;color:#FBF4E4;font-size:20px;line-height:28px;font-weight:800"></td></tr>
<tr><td style="padding:26px 24px 24px;font-size:16px;line-height:1.55">
${p(esc(hi))}
${p(dealLines.map((l, i) => (i ? esc(l) : `<b>${esc(l)}</b>`)).join('<br>'))}
${p(esc(close))}
${p(`<b>${esc(SIGN_OFF[0])}</b><br><span style="color:#5E5246">${esc(SIGN_OFF[1])}</span>`, true)}
</td></tr></table>
</td></tr></table></body></html>`;
  return { subject, text, html };
}

// What to do with each sheet row, given what's already in the table. No sending and no database here, so it can
// be checked on its own.
//   known: [{ code, status, seen_at }]   on: is the switch on   now: Date
// -> { add: [{ code, row, status }], drop: [code], due: [{ code, row }], held: [{ code, why }] }
//   contacts: Map from contactsByCode(), or null when it wasn't asked for (then nobody comes due)
export function plan({ rows, known, on, now = new Date(), contacts = null }) {
  const confirmed = confirmedRows(rows);
  if (contacts) for (const [code, row] of confirmed) confirmed.set(code, { ...row, ...(contacts.get(code) || {}) });
  const byCode = new Map((known || []).map((k) => [k.code, k]));
  const firstRun = byCode.size === 0;
  const today = etDate(now);
  const out = { add: [], drop: [], due: [], held: [] };
  for (const [code, row] of confirmed) {
    if (!byCode.has(code)) out.add.push({ code, row, status: on && !firstRun ? 'waiting' : 'before_launch' });
  }
  if (!on) return out;
  for (const k of byCode.values()) {
    if (k.status !== 'waiting') continue;
    const row = confirmed.get(k.code);
    if (!row) { out.drop.push(k.code); continue; } // no longer Confirmed: forget it, so confirming again starts fresh
    if (now - new Date(k.seen_at) < WAIT_MIN * 60000) { out.held.push({ code: k.code, why: `confirmed under ${WAIT_MIN} minutes ago` }); continue; }
    if (eventOver(row, today)) { out.held.push({ code: k.code, why: 'event is over', skip: true }); continue; }
    if (!clean(row.ShortDeal)) { out.held.push({ code: k.code, why: 'no ShortDeal on the sheet yet' }); continue; }
    const hour = localHour(CITIES[lower(row.City)].tz, now);
    if (hour < 9 || hour >= 20) { out.held.push({ code: k.code, why: 'outside 9 AM to 8 PM their time' }); continue; }
    if (!contacts) { out.held.push({ code: k.code, why: "couldn't read the contact columns" }); continue; }
    if (!reach(row)) { out.held.push({ code: k.code, why: 'no email or phone on the sheet', skip: true, tell: true }); continue; }
    out.due.push({ code: k.code, row });
  }
  return out;
}

export async function ensureConfirmTables() {
  await query(`CREATE TABLE IF NOT EXISTS deal_confirmations (
    code text PRIMARY KEY, restaurant text, city text, status text NOT NULL, via text, sent_to text, deal text, note text,
    seen_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz)`);
  await query('CREATE TABLE IF NOT EXISTS outreach_settings (key text PRIMARY KEY, value text NOT NULL)');
}

async function sendEmail(to, msg) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM, to: [to], reply_to: SUPPORT_EMAIL, subject: msg.subject, html: msg.html, text: msg.text }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Resend ${res.status}: ${JSON.stringify(json).slice(0, 200)}`);
}

const tell = async (text) => { const { post } = await import('./slack.js'); return post('SLACK_RESTAURANTS_WEBHOOK', text); };
const label = (row) => `*${clean(row.WebsiteName) || clean(row.RestaurantName)}* (${CITIES[lower(row.City)]?.name || clean(row.City)})`;

export async function runConfirmations({ now = new Date(), dryRun = false } = {}) {
  const { sheetRows } = await import('./sheet.js');
  const rows = await sheetRows();
  if (!rows) return { waiting: "can't read the backend sheet" };
  await ensureConfirmTables();
  const on = (await query(`SELECT value FROM outreach_settings WHERE key = 'confirm'`))[0]?.value === 'on';
  const known = await query('SELECT code, status, seen_at FROM deal_confirmations');
  // Contacts are only fetched when a row is waiting to be told
  let contacts = null, contactsError = '';
  if (on && known.some((k) => k.status === 'waiting')) {
    try { contacts = await contactsByCode(); } catch (e) { contactsError = String(e.message || e).slice(0, 120); }
  }
  const todo = plan({ rows, known, on, now, contacts });
  const out = { on, new: todo.add.length, sent: [], failed: [], held: todo.held };
  if (contactsError) out.waiting = `couldn't read the contact columns (${contactsError})`;

  if (dryRun) {
    return { ...out, wouldSend: todo.due.map(({ code, row }) => ({ code, restaurant: clean(row.RestaurantName), ...reach(row), message: confirmationMessage(row).text })) };
  }
  for (const a of todo.add) {
    await query(`INSERT INTO deal_confirmations (code, restaurant, city, status, deal) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (code) DO NOTHING`,
      [a.code, clean(a.row.RestaurantName), lower(a.row.City), a.status, clean(a.row.ShortDeal)]);
  }
  for (const code of todo.drop) await query(`DELETE FROM deal_confirmations WHERE code = $1 AND status = 'waiting'`, [code]);
  if (!on || !contacts) return out;

  for (const h of todo.held.filter((x) => x.skip)) {
    const done = await query(`UPDATE deal_confirmations SET status = 'skipped', note = $2 WHERE code = $1 AND status = 'waiting' RETURNING restaurant, city`, [h.code, h.why]);
    if (h.tell && done.length) await tell(`:warning: ${done[0].restaurant} (${CITIES[done[0].city]?.name || done[0].city}) is Confirmed, but the sheet has no email or phone for them, so nobody told them. Please reach them by hand.`);
  }

  const optedOut = new Set((await query('SELECT email FROM email_optouts').catch(() => [])).map((x) => x.email));
  const told = new Map(); // one message per contact and deal in a run (a restaurant with a row per location)
  let n = 0;
  for (const { code, row } of todo.due) {
    if (n >= PER_RUN) break;
    const how = reach(row), deal = clean(row.ShortDeal), msg = confirmationMessage(row), cityId = lower(row.City);
    const same = told.get(`${how.to}|${deal}`) || (await query(`SELECT code FROM deal_confirmations WHERE status = 'sent' AND sent_to = $1 AND deal = $2
      AND sent_at > now() - interval '1 day' LIMIT 1`, [how.to, deal]))[0]?.code;
    if (same) { await query(`UPDATE deal_confirmations SET status = 'skipped', note = $2 WHERE code = $1 AND status = 'waiting'`, [code, `same contact and deal as ${same}`]); continue; }
    if (how.via === 'email' && optedOut.has(how.to)) { await query(`UPDATE deal_confirmations SET status = 'skipped', note = 'opted out of our emails' WHERE code = $1 AND status = 'waiting'`, [code]); continue; }
    // Claim it first: two runs at once can't both send, and a crash never leads to a second message
    const claimed = await query(`UPDATE deal_confirmations SET status = 'sending', via = $2, sent_to = $3, deal = $4, sent_at = now()
      WHERE code = $1 AND status = 'waiting' RETURNING code`, [code, how.via, how.to, deal]);
    if (!claimed.length) continue;
    n++;
    try {
      if (how.via === 'email') await sendEmail(how.to, msg);
      else {
        const { sendRestaurantSms } = await import('./ghl.js');
        const r = await sendRestaurantSms({ cityId, name: clean(row.PrimaryContactName), email: EMAIL_RE.test(lower(row.PrimaryContactEmail)) ? lower(row.PrimaryContactEmail) : '', phone: how.to, message: msg.text });
        if (r !== 'sent') throw new Error(r === 'skipped_dnd' ? 'they opted out of texts' : `GoHighLevel said "${r}"`);
      }
      await query(`UPDATE deal_confirmations SET status = 'sent' WHERE code = $1`, [code]);
      told.set(`${how.to}|${deal}`, code);
      out.sent.push(code);
      await tell(`:white_check_mark: Told ${label(row)} their deal is confirmed, by ${how.via}: ${deal}`);
    } catch (e) {
      const why = String(e.message || e).slice(0, 200);
      await query(`UPDATE deal_confirmations SET status = 'failed', note = $2 WHERE code = $1`, [code, why]);
      out.failed.push(code);
      await tell(`:warning: Couldn't tell ${label(row)} their deal is confirmed by ${how.via} (${why}). It won't be tried again, so please check and reach them by hand.`);
    }
    await new Promise((ok) => setTimeout(ok, 800));
  }
  if (out.sent.length || out.failed.length) await logEvent('deal_confirmed_run', { sent: out.sent, failed: out.failed });
  return out;
}
