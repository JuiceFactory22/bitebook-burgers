// "How was it?" email to coupon-book BUYERS, about an hour after a restaurant redeems one of their coupons
// (Will, Dec 9: the buy page's How it works step 7 says "We'll follow up after your meal. Just reply...").
// Replies go to info@ (reply_to), like every BiteBook email. Runs every 15 minutes with the after-redeem job
// (/api/nightly?job=redeemed). Free spin coupons are not included (they have their own text flow, lib/nurture.js).
// Rules: 9am-9pm in the buyer's city; at most one of these emails per book a day; never to someone who unsubscribed;
// only coupons redeemed after FOLLOWUP_FROM and in the last 2 days, so nothing old is ever sent.
import { query, logEvent } from './db.js';
import { CITIES, FROM_EMAIL, SUPPORT_EMAIL, SITE_URL } from './config.js';
import { restaurantById, loadLineups } from './restaurants.js';
import { esc, emailPreheader } from './html.js';

const FOLLOWUP_FROM = '2026-12-10T00:00:00Z';

async function ensureTable() {
  await query(`CREATE TABLE IF NOT EXISTS buyer_followups (
    token text PRIMARY KEY, passport_id text NOT NULL, sent_at timestamptz NOT NULL DEFAULT now(), result text)`);
  await query(`CREATE TABLE IF NOT EXISTS email_optouts (email text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now())`);
}

const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || 'there';

// The email asks for a 1-5 rating (Sam, Dec 15). Each number opens our "Rate your visit" page (lib/rate.js) with that
// rating saved; the page asks Will's 4 one-tap questions and only offers the Google review when every answer is good.
function followupEmail({ name, restaurant, rateUrl, left, bookUrl }) {
  const subject = `How was ${restaurant.name}?`;
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light"><style>:root{color-scheme:light only;supported-color-schemes:light}</style></head><body style="margin:0;background:#000000;font-family:Helvetica,Arial,sans-serif;color:#1F1A15">
${emailPreheader(`Tap a number to rate it. Takes a few seconds.`)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#000000"><tr><td align="center" style="padding:20px 10px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:2.5px solid #1F1A15;border-radius:14px;overflow:hidden">
  <tr><td style="background:#1F1A15;padding:12px 20px;color:#FBF4E4;font-size:22px;font-weight:800;line-height:32px"><img src="https://www.getbitebook.com/img/bitebook-logo-email.png" width="172" height="32" alt="BiteBook" style="display:inline-block;vertical-align:middle;border:0;color:#FBF4E4;font-size:21px;font-weight:800"></td></tr>
  <tr><td style="padding:24px 22px 8px;font-size:16px;line-height:1.55">
    <div style="font-size:24px;font-weight:800;line-height:1.2;margin-bottom:12px">How was ${esc(restaurant.name)}?</div>
    Hi ${esc(firstName(name))}, hope you enjoyed your meal! How was it? Tap a number.
  </td></tr>
  <tr><td style="padding:12px 16px 0">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${[1, 2, 3, 4, 5].map((n) => `<td width="20%" style="padding:0 4px"><a href="${esc(rateUrl)}?r=${n}" style="display:block;background:#ffffff;color:#1F1A15;text-decoration:none;font-weight:800;font-size:22px;text-align:center;padding:14px 0;border-radius:12px;border:2px solid #1F1A15">${n}</a></td>`).join('')}</tr></table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:6px 6px 0;font-size:12px;color:#5E5246">1 = not great</td><td align="right" style="padding:6px 6px 0;font-size:12px;color:#5E5246">5 = loved it</td></tr></table>
  </td></tr>
  ${left > 0 ? `<tr><td style="padding:14px 22px 4px;font-size:15px;line-height:1.5">You still have <b>${left} more spot${left === 1 ? '' : 's'}</b> in your book. <a href="${esc(bookUrl)}" style="color:#C8371D;font-weight:700">Open your book</a></td></tr>` : ''}
  <tr><td style="padding:14px 22px 22px;font-size:13px;color:#5E5246">Questions? Reply to this email or write to ${esc(SUPPORT_EMAIL)}.</td></tr>
</table></td></tr></table></body></html>`;
  const text = [
    `How was ${restaurant.name}?`, '',
    `Hi ${firstName(name)}, hope you enjoyed your meal! How was it? Rate it 1-5 here: ${rateUrl}`,
    ...(left > 0 ? ['', `You still have ${left} more spot${left === 1 ? '' : 's'} in your book: ${bookUrl}`] : []),
  ].join('\n');
  return { subject, html, text };
}

export async function runBuyerFollowups({ dryRun = false } = {}) {
  await ensureTable();
  await loadLineups();
  const rows = await query(
    `SELECT c.token, c.restaurant_id, c.redeemed_at, p.id AS passport_id, p.name, p.email, p.city,
            (SELECT count(*) FROM coupons c2 WHERE c2.passport_id = p.id AND c2.redeemed_at IS NULL) AS left_count
       FROM coupons c JOIN passports p ON p.id = c.passport_id
      WHERE c.redeemed_at IS NOT NULL
        AND c.redeemed_at > $1::timestamptz
        AND c.redeemed_at > now() - interval '2 days' AND c.redeemed_at < now() - interval '1 hour'
        AND p.is_test = 0 AND p.email IS NOT NULL
        AND COALESCE(to_jsonb(p)->>'source', '') <> 'free' AND COALESCE(to_jsonb(p)->>'free_restaurant', '') = ''
        AND to_jsonb(p)->>'voided_at' IS NULL
        AND NOT EXISTS (SELECT 1 FROM buyer_followups f WHERE f.token = c.token)
        AND NOT EXISTS (SELECT 1 FROM buyer_followups f WHERE f.passport_id = p.id AND f.sent_at > now() - interval '20 hours')
        AND NOT EXISTS (SELECT 1 FROM email_optouts o WHERE o.email = lower(p.email))
      ORDER BY c.redeemed_at`, [FOLLOWUP_FROM]);
  const out = { due: rows.length, sent: [] };
  const doneBooks = new Set();
  for (const r of rows) {
    if (doneBooks.has(r.passport_id)) continue; // one a day per book
    const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: CITIES[r.city]?.tz || 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
    if (hour < 9 || hour >= 21) continue;
    const restaurant = restaurantById(r.restaurant_id);
    if (!restaurant) continue;
    doneBooks.add(r.passport_id);
    const mail = followupEmail({ name: r.name, restaurant, rateUrl: `${SITE_URL}/rate/${r.token}`, left: Number(r.left_count || 0), bookUrl: `${SITE_URL}/book/${r.passport_id}` });
    if (dryRun) { out.sent.push({ passport: r.passport_id, restaurant: restaurant.name, subject: mail.subject }); continue; }
    let result = 'sent';
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: FROM_EMAIL, to: [r.email], reply_to: SUPPORT_EMAIL, subject: mail.subject, html: mail.html, text: mail.text }),
      });
      if (!res.ok) result = `error ${res.status}: ${(await res.text()).slice(0, 200)}`;
    } catch (e) { result = `error ${String(e.message || e).slice(0, 200)}`; }
    await query('INSERT INTO buyer_followups (token, passport_id, result) VALUES ($1, $2, $3) ON CONFLICT (token) DO NOTHING', [r.token, r.passport_id, result]);
    await logEvent('buyer_followup', { passport: r.passport_id, restaurant: restaurant.id, result });
    out.sent.push({ passport: r.passport_id, restaurant: restaurant.name, result });
  }
  return out;
}
