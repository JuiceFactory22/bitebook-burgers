// Day 7 email: one email to restaurants and coffee shops that never answered our Instagram DMs (wording: Sam, Dec 29).
// Flow: DM -> bump on day 3 -> this email. One per place, ever.
//
// The list lives in the outreach_emails table. A daily check outside the site (DM Log, Reply log, sign-up sheet, city
// lists) adds places that are due, marks the ones that replied or signed up as skipped, and stamps checked_on.
// The site only sends, and only when ALL of these are true:
//   - the switch is on: outreach_settings day7 = 'on' (off until Sam says send)
//   - today is a weekday between START and END (the wording is about February, and "last month" means December)
//   - the place was checked today, so somebody who answered this morning never gets it
//   - the address hasn't opted out of our emails
// Rows with is_test = true skip those gates but can only go to our own @getbitebook.com addresses.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { query, logEvent } from './db.js';
import { CITIES, POSTAL_ADDRESS, SUPPORT_EMAIL } from './config.js';
import { esc } from './html.js';

export const START = '2027-01-04';
export const END = '2027-01-29'; // February sign-ups close Jan 31
export const PER_DAY = 25;
const PER_RUN = 4; // the cron runs 7 times a day, so they trickle out
const FROM = 'Will at BiteBook <info@getbitebook.com>';
const OURS = /@getbitebook\.com$/i;
const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const DAY = 86400000;

const etDate = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d);
const isWeekday = (ymd) => ![0, 6].includes(new Date(`${ymd}T12:00:00Z`).getUTCDay());

// "Hank's Coffee Station - Franklin" -> "Hank's Coffee Station": list names often carry the branch or a tagline
export const shortPlace = (n) => String(n || '').split(/\s+[-–—|]\s+/)[0].replace(/\s*\(.*?\)\s*/g, ' ').replace(/\s+/g, ' ').trim();

const secret = () => process.env.ADMIN_KEY || 'bitebook';
export const day7Token = (id) => createHmac('sha256', secret()).update(`day7:${id}`).digest('hex').slice(0, 24);
const unsubLink = (id) => `https://www.getbitebook.com/api/shop?op=unsub7&p=${encodeURIComponent(id)}&t=${day7Token(id)}`;

export function day7Email(row, now = new Date()) {
  const place = shortPlace(row.restaurant);
  const city = CITIES[row.city]?.name;
  if (!place || !city) throw new Error('missing restaurant name or city');
  const event = row.kind === 'coffee' ? 'coffee event' : 'restaurant event';
  const days = Math.round((Date.parse(`${etDate(now)}T12:00:00Z`) - Date.parse(`${String(row.last_dm).slice(0, 10)}T12:00:00Z`)) / DAY);
  const when = days <= 13 ? 'last week' : 'recently'; // after two weeks "last week" isn't true anymore
  const subject = `${place} in February?`;
  const lines = [
    `Hi ${place} team,`,
    `We messaged you on Instagram ${when} and wanted to try you here too, in case it got buried.`,
    `We run BiteBook, a pass that helps people in ${city} find new places to eat and drink. We do an event every month, and we'd love to have ${place} in our February ${event}.`,
    `It's free to join. You pick the offer, we promote it, and new customers come in to try you. 30+ ${city} spots participated last month.`,
    'Want me to send the details?',
  ];
  const no = 'Not interested? Reply "no thanks" and we won\'t email you again.';
  const foot = `BiteBook · ${POSTAL_ADDRESS}`;
  // Plain on purpose, like a normal email from Will
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#222">
${lines.map((l) => `<p style="margin:0 0 14px">${esc(l)}</p>`).join('\n')}
<p style="margin:0 0 28px">Will<br>Founder, BiteBook</p>
<p style="margin:0;font-size:11px;line-height:1.5;color:#767676">${esc(no)}<br>${esc(foot)}</p>
</div>`;
  return { subject, html, text: `${lines.join('\n\n')}\n\nWill\nFounder, BiteBook\n\n\n${no}\n${foot}` };
}

export async function ensureDay7Tables() {
  await query(`CREATE TABLE IF NOT EXISTS outreach_emails (
    id text PRIMARY KEY, restaurant text NOT NULL, city text NOT NULL, kind text NOT NULL, email text NOT NULL,
    last_dm date NOT NULL, status text NOT NULL DEFAULT 'queued', note text, is_test boolean NOT NULL DEFAULT false,
    checked_on date, queued_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz, resend_id text)`);
  // One email per address, even when it's on file for two locations
  await query('CREATE UNIQUE INDEX IF NOT EXISTS outreach_emails_email ON outreach_emails (lower(email)) WHERE NOT is_test');
  await query('CREATE TABLE IF NOT EXISTS outreach_settings (key text PRIMARY KEY, value text NOT NULL)');
  await query('CREATE TABLE IF NOT EXISTS email_optouts (email text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now())');
}

async function sendOne(row, now) {
  const { subject, html, text } = day7Email(row, now);
  const link = unsubLink(row.id);
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM, to: [row.email], reply_to: SUPPORT_EMAIL, subject, html, text,
      headers: { 'List-Unsubscribe': `<${link}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`Resend ${res.status}: ${JSON.stringify(json).slice(0, 200)}`), { status: res.status });
  return json.id;
}

export async function runDay7({ now = new Date(), dryRun = false } = {}) {
  if (!process.env.RESEND_API_KEY) throw new Error('RESEND_API_KEY is not set');
  await ensureDay7Tables();
  const today = etDate(now);
  const out = { today, sent: [], failed: [], tests: 0 };
  const go = async (row) => {
    if (!EMAIL_RE.test(row.email)) { await query(`UPDATE outreach_emails SET status = 'skipped', note = 'bad address' WHERE id = $1`, [row.id]); return true; }
    if (dryRun) { out.sent.push(row.id); return true; }
    // Claim it first: two runs at once can't both send, and a crash never leads to a second email
    const claimed = await query(`UPDATE outreach_emails SET status = 'sending', sent_at = now() WHERE id = $1 AND status = 'queued' RETURNING id`, [row.id]);
    if (!claimed.length) return true;
    try {
      const rid = await sendOne(row, now);
      await query(`UPDATE outreach_emails SET status = 'sent', resend_id = $2 WHERE id = $1`, [row.id, rid || null]);
      out.sent.push(row.id);
      return true;
    } catch (e) {
      // Over the sending limit: nothing went out, so put it back and stop for now
      const limited = e.status === 429;
      await query(`UPDATE outreach_emails SET status = $2, note = $3, sent_at = NULL WHERE id = $1`, [row.id, limited ? 'queued' : 'failed', String(e.message || e).slice(0, 200)]);
      out.failed.push(row.id);
      return !limited;
    }
  };

  for (const row of await query(`SELECT * FROM outreach_emails WHERE is_test AND status = 'queued' ORDER BY queued_at LIMIT 5`)) {
    if (!OURS.test(row.email)) continue;
    await go(row); out.tests++;
  }
  const on = (await query(`SELECT value FROM outreach_settings WHERE key = 'day7'`))[0]?.value === 'on';
  if (!on) return { ...out, waiting: 'switched off' };
  if (today < START || today > END || !isWeekday(today)) return { ...out, waiting: 'not a sending day' };
  const [{ n }] = await query(`SELECT count(*) AS n FROM outreach_emails WHERE NOT is_test AND status IN ('sent', 'sending')
    AND (sent_at AT TIME ZONE 'America/New_York')::date = $1::date`, [today]);
  const room = Math.min(PER_RUN, PER_DAY - Number(n));
  if (room <= 0) return { ...out, waiting: 'done for today' };
  const rows = await query(`SELECT * FROM outreach_emails o WHERE NOT is_test AND status = 'queued' AND checked_on = $1::date
    AND NOT EXISTS (SELECT 1 FROM email_optouts x WHERE x.email = lower(o.email)) ORDER BY last_dm, id LIMIT $2`, [today, room]);
  for (const row of rows) {
    if (!(await go(row))) break;
    if (!dryRun) await new Promise((ok) => setTimeout(ok, 700));
  }
  if (!dryRun && (out.sent.length || out.failed.length)) await logEvent('day7_run', { sent: out.sent.length, failed: out.failed });
  return out;
}

// Mail apps' own Unsubscribe button (List-Unsubscribe header)
export async function day7Unsubscribe(id, token) {
  const want = day7Token(String(id || '').slice(0, 120)), got = String(token || '');
  if (!id || got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) return false;
  await ensureDay7Tables();
  const row = (await query('SELECT email FROM outreach_emails WHERE id = $1 LIMIT 1', [String(id).slice(0, 120)]))[0];
  if (!row) return false;
  await query('INSERT INTO email_optouts (email) VALUES (lower($1)) ON CONFLICT DO NOTHING', [row.email]);
  await logEvent('email_optout', { outreach: id });
  return true;
}
