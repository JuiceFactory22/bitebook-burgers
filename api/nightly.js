// Nightly redemption summary emailed to info@ and will@. Triggered by Vercel Cron (see vercel.json),
// or manually with ?key=<ADMIN_KEY>&force=1. Sends at most once every 20 hours unless forced.
import { timingSafeEqual } from 'node:crypto';
import { query, logEvent } from '../lib/db.js';
import { CITIES, EVENTS, FROM_EMAIL, SUPPORT_EMAIL, SITE_URL, formatLocal } from '../lib/config.js';
import { restaurantsFor, loadLineups, restaurantById } from '../lib/restaurants.js';
import { listCharges } from '../lib/stripe.js';

// The event this report covers (header + redemption tables)
const EVENT = EVENTS.wings;

// Sales come straight from Stripe (the source of truth), never from the passports table:
// that table also holds free spin-wheel coupons and old Square orders, which inflated the count.
async function stripeSales() {
  const since = Math.floor(Date.now() / 1000) - 24 * 3600;
  const out = { n24: 0, cents24: 0, n: 0, cents: 0, byCity24: {} };
  let startingAfter;
  for (let page = 0; page < 30; page++) {
    const r = await listCharges({ limit: 100, starting_after: startingAfter });
    for (const c of r.data || []) {
      if (c.status !== 'succeeded' || !c.paid) continue;
      const net = c.amount - (c.amount_refunded || 0);
      if (net <= 0) continue;
      out.n++; out.cents += net;
      if (c.created >= since) {
        out.n24++; out.cents24 += net;
        const city = (c.metadata && c.metadata.city) || 'other';
        out.byCity24[city] = (out.byCity24[city] || 0) + 1;
      }
    }
    if (!r.has_more || !r.data?.length) break;
    startingAfter = r.data[r.data.length - 1].id;
  }
  return out;
}
// Will, Dec 19: coupons opened at meal time (10am-11pm in the city's own time) that were never slid, so the team can
// check whether a restaurant gave the deal without redeeming. Report only: this never redeems a coupon, so none of the
// after-redeeming texts or emails start. Window: 25h to 1h ago, so a coupon opened just before the email waits a day.
async function openedNotSlid() {
  const rows = await query(`SELECT e.at, e.detail::jsonb->>'token' AS token, e.detail::jsonb->>'via' AS via, c.restaurant_id, p.city, p.name,
      (p.free_restaurant IS NOT NULL OR p.source = 'free') AS free
    FROM events e JOIN coupons c ON c.token = e.detail::jsonb->>'token' JOIN passports p ON p.id = c.passport_id
    WHERE e.kind = 'coupon_open' AND e.at > now() - interval '25 hours' AND e.at < now() - interval '1 hour'
      AND c.redeemed_at IS NULL AND p.is_test = 0 ORDER BY e.at`);
  const byToken = new Map();
  for (const r of rows) {
    const tz = CITIES[r.city]?.tz;
    if (!tz) continue;
    const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(new Date(r.at)));
    if (hour < 10 || hour >= 23) continue; // middle of the night: a buyer looking through their own book
    const t = byToken.get(r.token) || { ...r, first: r.at, scanned: false, opens: 0 };
    t.opens++;
    if (r.via !== 'tap') t.scanned = true;
    byToken.set(r.token, t);
  }
  return [...byToken.values()];
}
const shortName = (n) => { const p = String(n || '').trim().split(/\s+/).filter(Boolean); return !p.length ? 'Guest' : p.length > 1 ? `${p[0]} ${p[p.length - 1][0]}.` : p[0]; };
const usd = (c) => '$' + (c / 100).toFixed(2);
import { esc } from '../lib/html.js';

function isAdmin(req) {
  const expected = process.env.ADMIN_KEY || '';
  const given = String(req.query.key || '');
  return expected && given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

export default async function handler(req, res) {
  const fromCron = /vercel-cron/i.test(String(req.headers['user-agent'] || ''));
  const admin = isAdmin(req);
  if (!fromCron && !admin && req.query.job !== 'nurture' && req.query.job !== 'inbox' && req.query.job !== 'redeemed') return res.status(401).json({ error: 'Not authorized' });
  // Daily follow-ups for spin-wheel winners who haven't bought (lib/nurture.js). Cron: /api/nightly?job=nurture
  // Admin: add &dry=1 to see who would get what without sending.
  // Customer messages still unanswered after 4 business hours -> Slack (silent when there are none). Cron hourly,
  // weekdays 9am-5pm Eastern. Admin: add &dry=1 to see what would post.
  if (req.query.job === 'inbox') {
    if (!fromCron && !admin) return res.status(401).json({ error: 'Not authorized' });
    const { checkUnanswered } = await import('../lib/inbox.js');
    const out = await checkUnanswered({ dryRun: admin && req.query.dry === '1' }).catch((e) => ({ error: String(e.message || e) }));
    if (out.error) await logEvent('inbox_check_failed', { error: out.error.slice(0, 300) });
    return res.json(out);
  }
  // After-redeeming "How was it?" texts (new follow-up flow; does nothing until NURTURE_V2_FROM is set). Cron every 15 minutes.
  if (req.query.job === 'redeemed') {
    if (!fromCron && !admin) return res.status(401).json({ error: 'Not authorized' });
    // Buyers: "How was it?" email about an hour after each redeemed coupon (lib/followup.js; always on)
    const { runBuyerFollowups } = await import('../lib/followup.js');
    const fu = await runBuyerFollowups({ dryRun: admin && req.query.dry === '1' }).catch((e) => ({ error: String(e.message || e) }));
    if (fu.error) await logEvent('buyer_followup_failed', { error: fu.error.slice(0, 300) });
    const { runRedeemTexts } = await import('../lib/nurture.js');
    const out = await runRedeemTexts({ dryRun: admin && req.query.dry === '1' }).catch((e) => ({ error: String(e.message || e) }));
    if (out.error) await logEvent('nurture_failed', { step: 'v2_rate', error: out.error.slice(0, 300) });
    // Free-book follow-up for the Dec 13 "wasn't sure it was legit" codes (lib/nurture.js runLegitFollowups)
    const { runLegitFollowups } = await import('../lib/nurture.js');
    const legit = await runLegitFollowups({ dryRun: admin && req.query.dry === '1' }).catch((e) => ({ error: String(e.message || e) }));
    if (legit.error) await logEvent('nurture_failed', { step: 'legit_fu', error: legit.error.slice(0, 300) });
    // "50% off our next coupon book" launch texts once a new book drops in a city (lib/next-deal.js)
    const { runNextDeals } = await import('../lib/next-deal.js');
    const nextDeal = await runNextDeals({ dryRun: admin && req.query.dry === '1' }).catch((e) => ({ error: String(e.message || e) }));
    if (nextDeal.error) await logEvent('next_deal_failed', { error: nextDeal.error.slice(0, 300) });
    return res.json({ ...out, buyers: fu, legit, nextDeal });
  }
  // Staff guides to newly Confirmed restaurants, from 3 days before their event (lib/packets.js). Daily, 10am ET.
  if (req.query.job === 'packets') {
    if (!fromCron && !admin) return res.status(401).json({ error: 'Not authorized' });
    const dry = admin && req.query.dry === '1';
    const { eventsDue, runPackets } = await import('../lib/packets.js');
    const { sendTeamAlert } = await import('../lib/email.js');
    try {
      const all = [];
      for (const ev of eventsDue()) all.push(...(await runPackets({ eventId: ev.id, send: !dry, limitMs: 110000, via: 'daily' })).map((x) => ({ event: ev.name, ...x })));
      const sent = all.filter((x) => x.status === 'sent'), stuck = all.filter((x) => /^(FAILED|not yet|no email)/.test(x.status));
      if (!dry && (sent.length || stuck.some((x) => !x.status.startsWith('no email')))) {
        const li = (list) => `<ul>${list.map((x) => `<li>${esc(x.restaurant)} (${esc(x.event)}, ${esc(CITIES[x.city]?.name || x.city)})${x.status === 'sent' ? '' : `: ${esc(x.status)}`}</li>`).join('')}</ul>`;
        await sendTeamAlert({ subject: `Staff guides: ${sent.length} sent today${stuck.length ? `, ${stuck.length} need a look` : ''}`, html: `${sent.length ? `<p>Sent:</p>${li(sent)}` : ''}${stuck.length ? `<p>Need a look:</p>${li(stuck)}` : ''}` }).catch(() => {});
      }
      return res.json({ dry, sent: sent.length, rows: all });
    } catch (e) {
      await logEvent('packets_failed', { error: String(e.message || e).slice(0, 300) });
      await sendTeamAlert({ subject: 'BiteBook staff guides: the daily run FAILED', html: `<p>${esc(String(e.message || e).slice(0, 600))}</p>` }).catch(() => {});
      return res.status(500).json({ error: String(e.message || e) });
    }
  }
  // Day 7 email to places that never answered our Instagram DMs (lib/day7.js). Sends nothing until it's switched on.
  if (req.query.job === 'day7') {
    if (!fromCron && !admin) return res.status(401).json({ error: 'Not authorized' });
    const { runDay7 } = await import('../lib/day7.js');
    const out = await runDay7({ dryRun: admin && req.query.dry === '1' }).catch((e) => ({ error: String(e.message || e) }));
    if (out.error) await logEvent('day7_failed', { error: out.error.slice(0, 300) });
    return res.status(out.error ? 500 : 200).json(out);
  }
  // "Your deal is confirmed" message when a restaurant's sheet row turns Confirmed (lib/confirm.js). Every 10 minutes.
  // Sends nothing until it's switched on. Admin: add &dry=1 to see who would get what without sending or saving.
  if (req.query.job === 'confirm') {
    if (!fromCron && !admin) return res.status(401).json({ error: 'Not authorized' });
    const { runConfirmations } = await import('../lib/confirm.js');
    const out = await runConfirmations({ dryRun: admin && req.query.dry === '1' }).catch((e) => ({ error: String(e.message || e) }));
    if (out.error) await logEvent('deal_confirm_failed', { error: out.error.slice(0, 300) });
    return res.status(out.error ? 500 : 200).json(out);
  }
  if (req.query.job === 'nurture') {
    // A separate key that can only start the follow-up run (it can't do anything else on the site)
    const runKey = process.env.NURTURE_RUN_KEY || '';
    const given = String(req.query.key || '');
    const canRun = fromCron || admin || (runKey && given.length === runKey.length && timingSafeEqual(Buffer.from(given), Buffer.from(runKey)));
    if (!canRun) return res.status(401).json({ error: 'Not authorized' });
    try {
      const { runNurture, reportRun } = await import('../lib/nurture.js');
      const dry = admin && req.query.dry === '1';
      // Catch-up runs every 10 minutes 12:10-4:00 PM ET (vercel.json, &catchup=1/2/last): only people already due at
      // the noon run (17:00 UTC today) that it didn't reach. See runNurture.
      // Per-city runs at 11am in the city's own time (Sam, Dec 14: when people plan lunch): &city=<id> runs every 10 minutes (vercel.json). Before
      // 11am local it does nothing; the 11:00-11:09 run is that city's main run, later ones are its catch-ups
      // (only what was due at 11am). Without &city: the old all-cities noon ET run.
      const city = CITIES[req.query.city] ? String(req.query.city) : null;
      let catchup = req.query.catchup ? String(req.query.catchup) : '';
      let asOf = catchup ? new Date(new Date().setUTCHours(17, 0, 0, 0)) : null;
      if (city) {
        const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: CITIES[city].tz, hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
        const mins = Number(parts.hour) * 60 + Number(parts.minute);
        if (mins < 11 * 60 || mins >= (city === 'nashville' ? 20 : 21) * 60) return res.json({ city, skipped: 'outside 11am-evening local' });
        if (mins >= 11 * 60 + 10) { catchup = `${city}`; asOf = new Date(Date.now() - (mins - 11 * 60) * 60000 - new Date().getSeconds() * 1000); }
      }
      const out = await runNurture({ dryRun: dry, asOf, city });
      await logEvent('nurture_run', { city: city || undefined, catchup: catchup || undefined, checked: out.checked, due: out.due, sent: out.sent.length, remaining: out.remaining, timedOut: out.timedOut, ms: out.ms });
      if (!dry) {
        // Noon always emails the team; a catch-up run only emails when it sent or failed something. Per-city runs:
        // only the city's noon run emails (its catch-ups every 10 minutes would flood the inbox)
        if (!(city && catchup)) await reportRun(out, catchup ? { label: 'Catch-up follow-ups', alwaysSend: false } : city ? { label: `Follow-ups – ${CITIES[city].name || city} (11am local)` } : {})
          .catch((e) => logEvent('nurture_failed', { step: 'report', error: String(e.message || e).slice(0, 300) }));
        // After the last catch-up, anyone still due will be a day late: warn in #site-alerts
        if (catchup === 'last' && out.remaining > 0) await logEvent('nurture_backlog_failed', { still_due: out.remaining });
      }
      return res.json(out);
    } catch (e) {
      await logEvent('nurture_failed', { step: 'run', error: String(e.message || e).slice(0, 300) });
      // A crashed run must not be silent
      const { sendTeamAlert } = await import('../lib/email.js');
      await sendTeamAlert({ subject: 'BiteBook follow-ups: the daily run FAILED', html: `<p>The follow-up run crashed before sending:</p><pre>${esc(String(e.message || e).slice(0, 600))}</pre>` }).catch(() => {});
      return res.status(500).json({ error: String(e.message || e) });
    }
  }
  const force = admin && req.query.force === '1';
  const to = admin && req.query.to ? [String(req.query.to)] : [SUPPORT_EMAIL, 'will@getbitebook.com'];
  try {
    if (!force) {
      const recent = await query(`SELECT 1 FROM events WHERE kind = 'nightly_sent' AND at > now() - interval '20 hours' LIMIT 1`);
      if (recent.length) return res.json({ skipped: 'already sent recently' });
    }

    await loadLineups(); // Wing Month restaurants come from the backend sheet
    // Last 24 hours, by restaurant (real passports only)
    const today = await query(`SELECT c.restaurant_id, count(*) AS n FROM coupons c JOIN passports p ON p.id = c.passport_id
      WHERE p.is_test = 0 AND c.redeemed_at > now() - interval '24 hours' GROUP BY c.restaurant_id`);
    const total = await query(`SELECT c.restaurant_id, count(*) AS n FROM coupons c JOIN passports p ON p.id = c.passport_id
      WHERE p.is_test = 0 AND c.redeemed_at IS NOT NULL GROUP BY c.restaurant_id`);
    let sales = null;
    let salesError = null;
    try { sales = await stripeSales(); } catch (e) { salesError = String(e.message || e).slice(0, 160); }
    // From our database: paid orders not yet emailed (paid Wing Month books go out at kickoff), and free spin coupons
    const books = (await query(`SELECT
      (SELECT count(DISTINCT order_id) FROM passports WHERE is_test = 0 AND free_restaurant IS NULL AND source <> 'free' AND emailed_at IS NULL) AS unsent,
      (SELECT count(*) FROM passports WHERE is_test = 0 AND (free_restaurant IS NOT NULL OR source = 'free')) AS free_total,
      (SELECT count(*) FROM passports WHERE is_test = 0 AND (free_restaurant IS NOT NULL OR source = 'free') AND created_at > now() - interval '24 hours') AS free24`))[0];
    // Restaurant sign-up page (/reserve) activity in the last 24 hours
    const funnel = (await query(`SELECT
      (SELECT count(*) FROM events WHERE kind = 'reserve_visit' AND at > now() - interval '24 hours') AS visits,
      (SELECT count(*) FROM events WHERE kind = 'reserve_started' AND at > now() - interval '24 hours') AS started,
      (SELECT count(*) FROM events WHERE kind = 'signup_notify' AND at > now() - interval '24 hours') AS submitted`))[0] || {};
    // Follow-ups to spin winners (lib/nurture.js): what went out in the last 24h, and whether the daily run finished
    const followups = { rows: [], lastRun: null, lastFail: null, sales: 0 };
    try {
      followups.rows = await query(`SELECT step, count(*) FILTER (WHERE result IN ('sent','ok')) AS ok,
          count(*) FILTER (WHERE result LIKE 'error%') AS failed
        FROM nurture_sends WHERE sent_at > now() - interval '24 hours' GROUP BY step ORDER BY step`);
      followups.lastRun = (await query(`SELECT at FROM events WHERE kind = 'nurture_run' ORDER BY at DESC LIMIT 1`))[0] || null;
      followups.lastFail = (await query(`SELECT at, detail FROM events WHERE kind = 'nurture_failed' AND at > now() - interval '24 hours' ORDER BY at DESC LIMIT 1`))[0] || null;
      followups.sales = Number((await query(`SELECT count(*) AS n FROM checkouts WHERE status = 'paid' AND is_test = 0 AND source LIKE 'nurture-%' AND completed_at > now() - interval '24 hours'`))[0]?.n || 0);
    } catch (e) { followups.error = String(e.message || e).slice(0, 160); }
    const fuLine = (() => {
      const label = { em1: 'email 1', sms1: 'text 1', em2: 'email 2', sms2: 'text 2' };
      const parts = followups.rows.map((r) => `${label[r.step] || r.step}: ${Number(r.ok)}${Number(r.failed) ? ` (<span style="color:#C8371D">${Number(r.failed)} failed</span>)` : ''}`);
      const ranAgo = followups.lastRun ? (Date.now() - new Date(followups.lastRun.at).getTime()) / 3600000 : null;
      const runNote = ranAgo === null ? '<span style="color:#C8371D">The daily run has never finished.</span>'
        : ranAgo > 26 ? `<span style="color:#C8371D">The daily run hasn't finished in ${Math.round(ranAgo)} hours.</span>`
        : `Last run finished ${Math.round(ranAgo)}h ago.`;
      const err = followups.lastFail ? ` <span style="color:#C8371D">Error: ${esc(String((() => { try { return JSON.parse(followups.lastFail.detail || '{}').error; } catch { return ''; } })() || '').slice(0, 120))}</span>` : '';
      return `<b>Follow-ups to spin winners (last 24h):</b> ${parts.length ? parts.join(' · ') : 'none sent'} · ${followups.sales} passport${followups.sales === 1 ? '' : 's'} bought from a follow-up link<br>${runNote}${err}${followups.error ? ` <span style="color:#C8371D">(couldn't read: ${esc(followups.error)})</span>` : ''}`;
    })();
    // Book link texts (reply BOOK) the carrier delivered or blocked, last 24h (Sam, Dec 14)
    const bookLinks = (await query(`SELECT count(*) FILTER (WHERE checked_at IS NOT NULL) AS checked,
        count(*) FILTER (WHERE error LIKE '%30007%') AS blocked,
        (SELECT count(*) FROM sms_log b WHERE b.kind = 'book_link_backup' AND b.error LIKE '%30007%' AND b.sent_at > now() - interval '24 hours') AS backup_blocked
      FROM sms_log WHERE kind = 'book_by_text' AND sent_at > now() - interval '24 hours'`).catch(() => [{}]))[0] || {};
    let notSlid = null, notSlidError = null;
    try { notSlid = await openedNotSlid(); } catch (e) { notSlidError = String(e.message || e).slice(0, 160); }
    const notSlidBlock = notSlidError ? `<span style="color:#C8371D">Couldn't check opened coupons: ${esc(notSlidError)}</span>`
      : !notSlid.length ? 'None.'
      : `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;background:#FFFDF7;border:1px solid #1F1A15;margin-top:6px">
        <tr style="background:#1F1A15;color:#FBF4E4;font-family:Courier,monospace;font-size:11px"><td style="padding:6px 8px">RESTAURANT</td><td style="padding:6px 8px">GUEST</td><td style="padding:6px 8px">TYPE</td><td style="padding:6px 8px">OPENED</td><td style="padding:6px 8px">HOW</td></tr>
        ${notSlid.map((t) => `<tr><td style="padding:6px 8px;border-bottom:1px solid #e6dcc6">${esc(restaurantById(t.restaurant_id)?.name || t.restaurant_id)}<br><span style="color:#5E5246">${esc(CITIES[t.city]?.name || t.city)}</span></td>
          <td style="padding:6px 8px;border-bottom:1px solid #e6dcc6">${esc(shortName(t.name))}</td>
          <td style="padding:6px 8px;border-bottom:1px solid #e6dcc6">${t.free ? 'Free coupon' : 'Book buyer'}</td>
          <td style="padding:6px 8px;border-bottom:1px solid #e6dcc6">${esc(formatLocal(t.first, t.city))}${t.opens > 1 ? ` <span style="color:#5E5246">(${t.opens}x)</span>` : ''}</td>
          <td style="padding:6px 8px;border-bottom:1px solid #e6dcc6">${t.scanned ? '<b>Scanned</b>' : 'Tapped in book'}</td></tr>`).join('')}</table>
        <div style="color:#5E5246;font-size:13px;margin-top:6px">Nothing was redeemed and no texts went out. Check with the guest or the restaurant before doing anything.</div>`;
    const tMap = Object.fromEntries(today.map((r) => [r.restaurant_id, Number(r.n)]));
    const aMap = Object.fromEntries(total.map((r) => [r.restaurant_id, Number(r.n)]));
    const todayTotal = today.reduce((s, r) => s + Number(r.n), 0);
    const allTotal = total.reduce((s, r) => s + Number(r.n), 0);

    const cityBlocks = EVENT.cities.map((id) => CITIES[id]).map((city) => {
      const list = restaurantsFor(city.id, EVENT.id)
        .map((r) => ({ name: r.name, t: tMap[r.id] || 0, a: aMap[r.id] || 0 }))
        .sort((x, y) => y.t - x.t || y.a - x.a || x.name.localeCompare(y.name));
      const cityToday = list.reduce((s, r) => s + r.t, 0);
      const rows = list.map((r) => `<tr><td style="padding:6px 8px;border-bottom:1px solid #e6dcc6">${esc(r.name)}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e6dcc6;text-align:center;font-weight:${r.t ? 700 : 400}">${r.t}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e6dcc6;text-align:center;color:#5E5246">${r.a}</td></tr>`).join('');
      return `<div style="margin:18px 0 6px;font-weight:800;font-size:18px">${esc(city.name)} <span style="font-weight:400;color:#5E5246;font-size:14px">· ${cityToday} today</span></div>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;background:#FFFDF7;border:1px solid #1F1A15">
        <tr style="background:#1F1A15;color:#FBF4E4;font-family:Courier,monospace;font-size:11px"><td style="padding:6px 8px">RESTAURANT</td><td style="padding:6px 8px;text-align:center">LAST 24H</td><td style="padding:6px 8px;text-align:center">TO DATE</td></tr>${rows}</table>`;
    }).join('');

    const dateLabel = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date());
    const subject = `BiteBook nightly: ${todayTotal} redemption${todayTotal === 1 ? '' : 's'} today (${dateLabel})`;
    const html = `<!doctype html><html><body style="margin:0;background:#FBF4E4;font-family:Helvetica,Arial,sans-serif;color:#1F1A15">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:20px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px"><tr><td>
<div style="background:#1F1A15;color:#FBF4E4;padding:14px 18px;border-radius:12px 12px 0 0;font-weight:800;font-size:20px">BiteBook <span style="float:right;color:#F2B33D;font-family:Courier,monospace;font-size:12px;line-height:26px">${esc(EVENT.name.toUpperCase())} · NIGHTLY</span></div>
<div style="background:#FFFDF7;border:2px solid #1F1A15;border-top:0;border-radius:0 0 12px 12px;padding:16px 18px">
<div style="display:block;font-size:15px;line-height:1.6">
<b style="font-size:26px">${todayTotal}</b> redemptions in the last 24 hours · <b>${allTotal}</b> to date<br>
${sales ? `<b>${sales.n24}</b> books sold in the last 24 hours (${usd(sales.cents24)})${sales.n24 ? ' · ' + Object.entries(sales.byCity24).map(([c, n]) => `${esc(CITIES[c]?.name || c)} ${n}`).join(', ') : ''} · <b>${sales.n}</b> sold to date (${usd(sales.cents)}) <span style="color:#5E5246">· from Stripe, after refunds</span>` : `<span style="color:#C8371D">Couldn't read sales from Stripe: ${esc(salesError || '')}</span>`}<br>
Free spin-wheel coupons given out: ${Number(books.free24)} in the last 24 hours · ${Number(books.free_total)} total <span style="color:#5E5246">(not sales)</span>${Number(books.unsent) ? `<br>${Number(books.unsent)} paid orders waiting to be emailed <span style="color:#5E5246">(paid Wing Month books go out at kickoff)</span>` : ''}
</div>
${cityBlocks}
<div style="margin:18px 0 0;font-size:14px;line-height:1.6;border-top:1px solid #e6dcc6;padding-top:12px"><b>Opened at meal time but never slid (last 24h):</b> ${notSlidBlock}</div>
<div style="margin:12px 0 0;font-size:14px;line-height:1.6;border-top:1px solid #e6dcc6;padding-top:12px">${fuLine}</div>
<div style="margin:12px 0 0;font-size:14px;line-height:1.6;border-top:1px solid #e6dcc6;padding-top:12px"><b>Book link texts (reply BOOK, last 24h):</b> ${Number(bookLinks.checked || 0)} checked · ${Number(bookLinks.blocked || 0) ? `<span style="color:#C8371D">${Number(bookLinks.blocked)} blocked by carriers</span>` : '0 blocked'}${Number(bookLinks.backup_blocked || 0) ? ` · <span style="color:#C8371D">${Number(bookLinks.backup_blocked)} backup text${Number(bookLinks.backup_blocked) === 1 ? '' : 's'} blocked too (see #customer-replies)</span>` : ''}</div>
<div style="margin:12px 0 0;font-size:14px;line-height:1.6;border-top:1px solid #e6dcc6;padding-top:12px"><b>Restaurant sign-up page (last 24h):</b> ${Number(funnel.visits || 0)} visits · ${Number(funnel.started || 0)} started typing · ${Number(funnel.submitted || 0)} submitted</div>
<p style="font-size:13px;color:#5E5246;margin:16px 0 0">Live numbers anytime in your dashboard. Undo accidental redemptions there too.</p>
</div></td></tr></table></td></tr></table></body></html>`;

    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: FROM_EMAIL, to, subject, html }),
    });
    const json = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Resend failed (${r.status}): ${JSON.stringify(json).slice(0, 200)}`);
    if (!force) await logEvent('nightly_sent', { todayTotal, allTotal, id: json.id });
    return res.json({ sent: true, to, todayTotal, allTotal });
  } catch (e) {
    console.error(e);
    await logEvent('nightly_error', { error: String(e.message || e) });
    return res.status(500).json({ error: String(e.message || e) });
  }
}
