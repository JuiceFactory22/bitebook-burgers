// Behind-the-scenes tools. Every call needs ?key=<ADMIN_KEY>.
//   /api/admin?action=dashboard          Redemptions dashboard (HTML)
//   /api/admin?action=health             Check settings + database
//   /api/admin?action=init               Create database tables (safe to repeat)
//   /api/admin?action=sync[&since=ISO]   Create passports for every PAID Square order
//   /api/admin?action=send[&limit=10][&dry=1][&event=wings]   Email passports that haven't been sent (one event at a time)
//   /api/admin?action=test&city=nashville&email=you@x.com[&name=Will][&send=1]
//   /api/admin?action=undo&token=XXXX    Undo an accidental redemption
//   /api/admin?action=resend&order=ID    Re-send an order's passports
//   /api/admin?action=alert-test         Post a test message to Slack #site-alerts
//   /api/admin?action=nurture-preview&city=denver&step=em1|em2|cpn|sms1|sms2|list|fb|fb_q|fb_thx[&picks=2,3][&restaurant=wing spot][&to=you@x.com or mobile&send=1]
//                                        See (or send yourself a [TEST] copy of) a spin-winner follow-up email or text
//   /api/admin?action=buyer-email-preview&kind=confirm|book&city=denver[&to=you@x.com&send=1]  coupon book buyer emails
import { timingSafeEqual } from 'node:crypto';
import { query, initSchema, logEvent } from '../lib/db.js';
import { createPassportsForOrder, undoRedemption, passportLabel } from '../lib/passports.js';
import { searchOrders } from '../lib/square.js';
import { processOrder, emailOrder } from '../lib/delivery.js';
import { RESTAURANTS, restaurantById, loadLineups } from '../lib/restaurants.js';
import { CITIES, EVENTS, SITE_URL, formatLocal } from '../lib/config.js';
import { page, esc } from '../lib/html.js';
import { buildStaffSheet } from '../lib/staffsheet.js';
import { sendRestaurantPacket } from '../lib/email.js';
// The logo-finder helpers were never added to lib/logos.js; a static import of them stopped this whole file
// from loading (every admin action failed). Load them only when the logo tools are used (Dec 14).
const logoTools = async () => { const L = await import('../lib/logos.js'); return { findLogos: L.findLogos, proxyImage: L.proxyImage }; };
import { unlockKickoff, runKickoff } from '../lib/kickoff.js';
import { post as slackPost } from '../lib/slack.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function authorized(req) {
  const expected = process.env.ADMIN_KEY || '';
  const given = String(req.query.key || req.headers['x-admin-key'] || '');
  if (!expected || given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

export default async function handler(req, res) {
  await loadLineups(); // wheel + coupons from the backend sheet (lib/restaurants.js)
  if (!authorized(req)) return res.status(401).json({ error: 'Not authorized' });
  const action = String(req.query.action || 'dashboard');
  res.setHeader('Cache-Control', 'no-store');
  try {
    switch (action) {
      case 'nurture-preview': {
        const { previewEmail } = await import('../lib/nurture.js');
        const out = await previewEmail({
          cityId: String(req.query.city || 'denver'), step: String(req.query.step || 'em1'),
          restaurant: String(req.query.restaurant || ''), name: String(req.query.name || 'Sam'),
          to: String(req.query.to || ''), send: req.query.send === '1', picks: String(req.query.picks || ''),
        });
        if (out.text !== undefined) return res.json(out); // a text: its words, picture link and (with &send=1) the send result
        if (req.query.send === '1') return res.json({ restaurant: out.restaurant, subject: out.subject, sent: out.sent });
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.status(200).send(out.html);
      }
      case 'buyer-email-preview': {
        // The coupon book buyer emails (Dec 14): &kind=confirm|book&city=denver[&name=Sam][&to=you@x.com&send=1 sends a [TEST] copy, no PDF]
        const { buyerEmail } = await import('../lib/nurture.js');
        const { FROM_EMAIL, SUPPORT_EMAIL } = await import('../lib/config.js');
        const city = CITIES[String(req.query.city || 'denver')] || CITIES.denver;
        const ev = EVENTS.wings;
        const kind = req.query.kind === 'confirm' ? 'confirm' : 'book';
        const m = await buyerEmail(kind, { name: String(req.query.name || 'Sam'), ev, city, quantity: 1, amountCents: 2999,
          passports: [{ id: 'bbPreviewCopy0001', city: city.id }], started: kind === 'book' });
        if (req.query.send === '1' && req.query.to) {
          const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ from: FROM_EMAIL, to: [String(req.query.to)], reply_to: SUPPORT_EMAIL, subject: `[TEST] ${m.subject}`, html: m.html, text: m.text }) });
          return res.json({ kind, subject: m.subject, sent: r.ok ? 'sent' : `error ${r.status}` });
        }
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.status(200).send(m.html);
      }
      case 'alert-test': {
        const result = await slackPost('SLACK_ALERTS_WEBHOOK', ':white_check_mark: Test: #site-alerts is connected. Website problems will show up here.');
        return res.status(200).json({ alerts: result });
      }
      case 'health': {
        const env = Object.fromEntries(['DATABASE_URL', 'RESEND_API_KEY', 'SQUARE_ACCESS_TOKEN', 'ADMIN_KEY', 'STRIPE_SECRET_KEY', 'STRIPE_PUBLISHABLE_KEY', 'STRIPE_WEBHOOK_SECRET'].map((k) => [k, Boolean(process.env[k])]));
        let db = 'unknown';
        try { await query('SELECT 1 AS ok'); db = 'ok'; } catch (e) { db = String(e.message || e); }
        let tables = null;
        try {
          const r = await query(`SELECT (SELECT count(*) FROM passports) AS passports, (SELECT count(*) FROM coupons) AS coupons,
            (SELECT count(*) FROM passports WHERE emailed_at IS NOT NULL) AS emailed, (SELECT count(*) FROM coupons WHERE redeemed_at IS NOT NULL) AS redeemed`);
          tables = r[0];
        } catch { tables = 'not created yet'; }
        return res.json({ env, db, tables });
      }
      case 'summary': {
        // Short plain-text status line
        const r = (await query(`SELECT
          (SELECT count(*) FROM passports WHERE is_test=0) AS books,
          (SELECT count(*) FROM passports WHERE is_test=0 AND city='nashville') AS nash,
          (SELECT count(*) FROM passports WHERE is_test=0 AND city='phoenix') AS phx,
          (SELECT count(DISTINCT order_id) FROM passports WHERE is_test=0) AS orders,
          (SELECT count(DISTINCT order_id) FROM passports WHERE is_test=0 AND emailed_at IS NULL) AS pending,
          (SELECT count(*) FROM passports WHERE is_test=0 AND (email IS NULL OR email='')) AS noemail,
          (SELECT count(*) FROM coupons c JOIN passports p ON p.id=c.passport_id WHERE p.is_test=0 AND c.redeemed_at IS NOT NULL) AS redeemed`))[0];
        res.setHeader('Content-Type', 'text/plain');
        return res.send(`books=${r.books} nash=${r.nash} phx=${r.phx} orders=${r.orders} unsent_orders=${r.pending} no_email=${r.noemail} redeemed=${r.redeemed}`);
      }
      case 'init': {
        await initSchema(); // also adds the multi-event + Stripe columns
        return res.json({ ok: true });
      }
      case 'sync': {
        const since = String(req.query.since || '2026-09-21T00:00:00Z');
        const orders = await searchOrders(since);
        const summary = { ordersFound: orders.length, paid: 0, notPaid: 0, booksReady: 0, noBooks: 0, missingEmail: [], byCity: {} };
        for (const o of orders) {
          const r = await processOrder(o);
          if (r.status === 'not_paid') { summary.notPaid++; continue; }
          if (r.status === 'no_books') { summary.noBooks++; continue; }
          summary.paid++;
          summary.booksReady += r.passports.length;
          for (const p of r.passports) summary.byCity[p.city] = (summary.byCity[p.city] || 0) + 1;
          if (!r.email) summary.missingEmail.push(o.id);
        }
        await logEvent('sync', summary);
        return res.json(summary);
      }
      case 'send': {
        const limit = Math.min(25, Math.max(1, parseInt(req.query.limit || '10', 10)));
        const dry = req.query.dry === '1';
        const city = CITIES[String(req.query.city || '')] ? String(req.query.city) : null;
        // Each event's passports are sent separately (Burger Blastoff by default; &event=wings at Wing Month kickoff)
        const eventId = EVENTS[String(req.query.event || '')] ? String(req.query.event) : 'burger';
        const pending = await query(
          `SELECT order_id, min(email) AS email, count(*) AS books, min(created_at) AS first
           FROM passports WHERE emailed_at IS NULL AND is_test = 0 AND source <> 'free' AND ($2::text IS NULL OR city = $2::text)
             AND COALESCE(to_jsonb(passports)->>'event', 'burger') = $3::text
           GROUP BY order_id ORDER BY first LIMIT $1::int`, [String(limit), city, eventId]);
        const remaining = await query(`SELECT count(DISTINCT order_id) AS n FROM passports WHERE emailed_at IS NULL AND is_test = 0 AND source <> 'free' AND ($1::text IS NULL OR city = $1::text) AND COALESCE(to_jsonb(passports)->>'event', 'burger') = $2::text`, [city, eventId]);
        if (dry) return res.json({ dryRun: true, wouldSend: pending, totalPendingOrders: Number(remaining[0].n) });
        const results = [];
        for (const row of pending) {
          results.push(await emailOrder(row.order_id));
          await sleep(650); // stay under Resend's rate limit
        }
        const left = await query(`SELECT count(DISTINCT order_id) AS n FROM passports WHERE emailed_at IS NULL AND is_test = 0 AND source <> 'free' AND ($1::text IS NULL OR city = $1::text) AND COALESCE(to_jsonb(passports)->>'event', 'burger') = $2::text`, [city, eventId]);
        if (req.query.fmt === 'text') {
          const ok = results.filter((r) => r.status === 'sent').length;
          const bad = results.filter((r) => r.status !== 'sent' && r.status !== 'already_sent');
          res.setHeader('Content-Type', 'text/plain');
          return res.send(`sent=${ok} problems=${bad.length} left=${Number(left[0].n)}${bad.length ? ' ' + bad.map((b) => b.status).join(',') : ''}`);
        }
        return res.json({ results, pendingOrdersLeft: Number(left[0].n) });
      }
      case 'test': {
        const city = String(req.query.city || 'nashville');
        if (!CITIES[city]) return res.status(400).json({ error: 'Unknown city' });
        const email = String(req.query.email || '');
        const orderId = `test-${Date.now()}`;
        const passports = await createPassportsForOrder({ orderId, books: [city], name: String(req.query.name || 'Test Guest'), email, isTest: true });
        const coupons = await query('SELECT token, restaurant_id FROM coupons WHERE passport_id = $1', [passports[0].id]);
        let sent = null;
        if (req.query.send === '1' && email) sent = await emailOrder(orderId);
        return res.json({
          orderId,
          book: `${SITE_URL}/book/${passports[0].id}`,
          redeemLinks: coupons.map((c) => ({ restaurant: restaurantById(c.restaurant_id)?.name, link: `${SITE_URL}/r/${c.token}` })),
          sent,
        });
      }
      case 'undo': {
        const row = await undoRedemption(String(req.query.token || ''));
        await logEvent('undo', { token: req.query.token });
        if (req.query.back === '1') {
          res.setHeader('Location', `/api/admin?action=dashboard&key=${encodeURIComponent(req.query.key)}`);
          return res.status(302).end();
        }
        return res.json({ ok: Boolean(row) });
      }
      case 'staffguide': {
        // Preview a restaurant's printable guide: ?action=staffguide&r=<id>&contact=...
        const r = restaurantById(String(req.query.r || ''));
        if (!r) return res.status(404).json({ error: 'Unknown restaurant' });
        const pdf = await buildStaffSheet(r, { contact: String(req.query.contact || '') });
        res.setHeader('Content-Type', 'application/pdf');
        return res.status(200).send(Buffer.from(pdf));
      }
      case 'packet': {
        // Email a restaurant its kickoff packet: ?action=packet&r=<id>&to=a@x.com,b@y.com&name=Dane&contact=...&send=1
        const r = restaurantById(String(req.query.r || ''));
        if (!r || !r.active) return res.status(404).json({ error: 'Unknown or inactive restaurant' });
        const to = String(req.query.to || '').split(',').map((s) => s.trim()).filter((s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s));
        if (!to.length) return res.status(400).json({ error: 'No valid recipient emails' });
        const contact = String(req.query.contact || '');
        if (req.query.send !== '1') return res.json({ dryRun: true, restaurant: r.name, to, deal: r.deal });
        const pdf = await buildStaffSheet(r, { contact });
        const out = await sendRestaurantPacket({ to, contactName: String(req.query.name || ''), restaurant: r, pdf, contact });
        await logEvent('packet_sent', { restaurant: r.id, to, resendId: out.id });
        return res.json({ sent: true, restaurant: r.name, to, id: out.id });
      }
      case 'referrals': {
        // Refer-3 program (Will, Dec 15): ?action=referrals[&event=wings] -> each referrer, books bought through their link,
        // whether they've earned a free next book (3+), and $ owed ($5 per friend after 3)
        const { referralReport } = await import('../lib/next-deal.js');
        const rows = await referralReport(String(req.query.event || 'wings'));
        return res.json({ count: rows.length, owedTotal: rows.reduce((t, x) => t + x.owedDollars, 0), rows });
      }
      case 'emailstatus': {
        // Did the guide emails arrive? Asks Resend for each packet email sent in the last N hours (Dec 14).
        // ?action=emailstatus[&hours=6][&offset=0][&limit=40]  -> delivered / bounced / complained / still sending
        const hours = Math.min(72, Number(req.query.hours) || 6);
        const offset = Number(req.query.offset) || 0, limit = Math.min(60, Number(req.query.limit) || 40);
        const evs = await query(`SELECT at, detail FROM events WHERE kind = 'packet_sent' AND at > now() - ($1 || ' hours')::interval ORDER BY at`, [String(hours)]);
        const all = evs.map((e) => { try { return { at: e.at, ...(typeof e.detail === 'string' ? JSON.parse(e.detail) : e.detail) }; } catch { return null; } })
          .filter((d) => d && d.resendId && !(d.to || []).every((t) => /@getbitebook\.com$/i.test(t)));
        const out = [];
        for (const d of all.slice(offset, offset + limit)) {
          let status = 'unknown';
          try {
            const r = await fetch(`https://api.resend.com/emails/${d.resendId}`, { headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` } });
            const j = await r.json();
            status = j.last_event || (r.ok ? 'unknown' : `error ${r.status}`);
          } catch (e) { status = 'error ' + String(e.message || e).slice(0, 60); }
          out.push({ restaurant: d.restaurant, to: d.to, status });
          await new Promise((ok) => setTimeout(ok, 520)); // Resend allows ~2 requests a second
        }
        const count = {}; for (const x of out) count[x.status] = (count[x.status] || 0) + 1;
        return res.json({ total: all.length, offset, shown: out.length, count, problems: out.filter((x) => !['delivered', 'opened', 'clicked'].includes(x.status)), rows: out });
      }
      case 'packets': {
        // Wing Month (or any event) staff guides to every Confirmed restaurant with an email (Dec 13).
        // ?action=packets&event=wings[&city=denver] lists who would get what; add &send=1 to send.
        // Safe to run again: restaurants already sent a guide for this event are skipped. Stops after ~45s; run again to continue.
        const { restaurantsFor } = await import('../lib/restaurants.js');
        await loadLineups(); // the live sheet (Confirmed restaurants, with their contacts), not the old hand-kept list
        const evId = String(req.query.event || 'wings');
        const cities = req.query.city ? [String(req.query.city)] : ['denver', 'nashville', 'phoenix'];
        const sentRows = await query(`SELECT detail FROM events WHERE kind = 'packet_sent' AND at > now() - interval '30 days'`).catch(() => []);
        const done = new Set(sentRows.map((x) => { try { const d = typeof x.detail === 'string' ? JSON.parse(x.detail) : x.detail;
          return (d.to || []).some((e) => !/@getbitebook\.com$/i.test(e)) ? d.restaurant : null; } catch { return null; } }));
        const started = Date.now(), out = [];
        for (const c of cities) for (const r of restaurantsFor(c, evId)) {
          const to = [...new Set((r.contacts || []).map((x) => x.email))];
          const row = { city: c, restaurant: r.name, id: r.id, to, guide: `/guide/${r.id}` };
          if (done.has(r.id)) { out.push({ ...row, status: 'already sent' }); continue; }
          if (!to.length) { out.push({ ...row, status: 'no email: send the guide link by text or DM' }); continue; }
          if (req.query.send !== '1') { out.push({ ...row, status: 'would send' }); continue; }
          if (Date.now() - started > 45000) { out.push({ ...row, status: 'not yet (time limit): run again' }); continue; }
          try {
            const pdf = await buildStaffSheet(r, {});
            const sent = await sendRestaurantPacket({ to, contactName: r.contacts[0]?.name || '', restaurant: r, pdf, contact: '' });
            await logEvent('packet_sent', { restaurant: r.id, to, resendId: sent.id, via: 'packets' });
            done.add(r.id);
            out.push({ ...row, status: 'sent' });
          } catch (e) { out.push({ ...row, status: 'FAILED: ' + String(e.message || e).slice(0, 120) }); }
          await new Promise((ok) => setTimeout(ok, 650));
        }
        const count = (k) => out.filter((x) => x.status.startsWith(k)).length;
        return res.json({ send: req.query.send === '1', sent: count('sent'), wouldSend: count('would'), already: count('already'), noEmail: count('no email'), rows: out });
      }
      case 'events': {
        const rows = await query('SELECT id, at, kind, detail FROM events ORDER BY id DESC LIMIT 30');
        return res.json(rows);
      }
      case 'resend': {
        return res.json(await emailOrder(String(req.query.order || ''), { force: true, override: req.query.override === '1' }));
      }
      case 'kickoff': {
        return kickoffPage(req, res);
      }
      case 'logos': {
        return logosPage(req, res);
      }
      case 'logoimg': {
        const { proxyImage } = await logoTools();
        if (!proxyImage) return res.status(501).json({ error: 'Logo tools are not set up' });
        const img = await proxyImage(String(req.query.u || ''));
        if (!img) return res.status(404).send('not found');
        res.setHeader('Content-Type', img.type);
        if (req.query.dl) res.setHeader('Content-Disposition', `attachment; filename="${String(req.query.name || 'logo').replace(/[^\w.-]/g, '')}"`);
        return res.send(img.body);
      }
      case 'dashboard':
      default:
        return dashboard(req, res);
    }
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: String(e.message || e) });
  }
}

async function kickoffPage(req, res) {
  const key = encodeURIComponent(String(req.query.key));
  const code = String(req.query.code || '').trim().toLowerCase();
  const shell = (inner) => page({ title: 'Phoenix kickoff', label: 'ADMIN', wide: true, body: `<main><h1>Phoenix kickoff</h1>${inner}<p><a href="/api/admin?action=dashboard&key=${key}">← Dashboard</a></p></main>` });
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (!code) {
    return res.send(shell(`<p>Sends the 11 Phoenix restaurant packets, then the Phoenix buyer passports. Safe to tap twice — anything already sent is skipped.</p>
      <form method="get" action="/api/admin"><input type="hidden" name="key" value="${esc(String(req.query.key))}"><input type="hidden" name="action" value="kickoff">
      <p><label>Code from Claude<br><input name="code" style="font-size:18px;padding:10px;width:100%;max-width:420px" autocomplete="off"></label></p>
      <p><button style="font-size:20px;padding:14px 22px;background:#C8371D;color:#fff;border:0;border-radius:10px">Send Phoenix kickoff</button></p></form>`));
  }
  let list;
  try { list = unlockKickoff(code); } catch { return res.send(shell('<p style="color:#C8371D"><b>That code didn’t work.</b> Copy it again from the chat.</p>')); }
  const { rows, sent, left, problems } = await runKickoff(list);
  return res.send(shell(`<h2>Restaurant packets</h2><table>${rows.map(([n, s]) => `<tr><td>${esc(n)}</td><td>${esc(s)}</td></tr>`).join('')}</table>
    <h2>Buyer passports</h2><p>Sent just now: <b>${sent}</b> · Still waiting: <b>${left}</b>${problems.length ? ` · Problems: ${esc(problems.join(', '))}` : ''}</p>
    ${left ? `<p><a style="font-size:18px" href="/api/admin?action=kickoff&key=${key}&code=${esc(code)}">Send the rest →</a></p>` : '<p><b>All Phoenix passports are out.</b></p>'}`));
}

async function logosPage(req, res) {
  const key = encodeURIComponent(String(req.query.key));
  const list = RESTAURANTS.filter((r) => r.active && (!req.query.city || r.city === req.query.city));
  const { findLogos } = await logoTools();
  if (!findLogos) return res.status(501).json({ error: 'Logo tools are not set up' });
  const results = await Promise.all(list.map(async (r) => ({ r, ...(await findLogos(r.id)) })));
  if (req.query.fmt === 'text') {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.send(results.map(({ r, note, logos }) =>
      `${r.id}: ${logos.length} found${note ? ' (' + note + ')' : ''}\n` +
      logos.map((l) => `   ${l.type} ${Math.round(l.bytes / 1024)}KB ${l.url}`).join('\n')).join('\n'));
  }
  const ext = (t) => ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/svg+xml': 'svg', 'image/webp': 'webp', 'image/avif': 'avif', 'image/gif': 'gif', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico' }[t] || 'img');
  const cards = results.map(({ r, note, logos }) => {
    const imgs = logos.map((l, i) => {
      const src = `/api/admin?key=${key}&action=logoimg&u=${encodeURIComponent(l.url)}`;
      const name = `${r.id}-${i + 1}.${ext(l.type)}`;
      return `<figure><div class="ph"><img src="${src}" alt="" loading="lazy"></div>
        <figcaption>${esc(l.type.replace('image/', ''))} · ${Math.max(1, Math.round(l.bytes / 1024))}KB · <a href="${src}&dl=1&name=${encodeURIComponent(name)}">Download</a></figcaption></figure>`;
    }).join('');
    return `<section><h3>${esc(r.name)} <small>${esc(r.city)}</small></h3>
      ${logos.length ? `<div class="row">${imgs}</div>` : `<p class="miss">Nothing found${note ? ' — ' + esc(note) : ''}. Ask them to send their logo.</p>`}</section>`;
  }).join('');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.send(`<!doctype html><html><head><meta charset="utf-8">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" type="image/png" sizes="48x48" href="/brand/icon-48.png">
<link rel="icon" type="image/png" sizes="192x192" href="/brand/icon-192.png">
<link rel="apple-touch-icon" href="/brand/icon-180.png">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Restaurant logos</title>
<style>body{margin:0;background:#FBF4E4;color:#1F1A15;font-family:Inter,system-ui,sans-serif;padding:20px 16px 60px}h1{margin:0 0 4px}p.sub{color:#5E5246;margin:0 0 20px}
section{background:#fff;border:2px solid #1F1A15;border-radius:12px;padding:14px;margin:0 auto 14px;max-width:980px}h3{margin:0 0 10px}small{font-weight:400;color:#5E5246;text-transform:capitalize}
.row{display:flex;gap:12px;flex-wrap:wrap}figure{margin:0;width:200px}.ph{height:130px;border:1px solid #ddd;border-radius:8px;display:flex;align-items:center;justify-content:center;padding:8px;background:repeating-conic-gradient(#eee 0 25%,#fff 0 50%) 0 0/16px 16px}
.ph img{max-width:100%;max-height:100%}figcaption{font-size:12px;color:#5E5246;margin-top:4px}a{color:#C8371D}.miss{color:#C8371D;margin:0}</style></head>
<body><h1>Restaurant logos</h1><p class="sub">Pulled from each restaurant's own website. Checkered background = transparent. Some are small icons — the bigger file is usually the one to use.</p>${cards}</body></html>`);
}

async function dashboard(req, res) {
  const key = encodeURIComponent(String(req.query.key));
  const totals = await query(`SELECT city, count(*) AS books, count(emailed_at) AS emailed FROM passports WHERE is_test = 0 GROUP BY city ORDER BY city`);
  const byRest = await query(`SELECT c.restaurant_id, count(c.redeemed_at) AS redeemed FROM coupons c JOIN passports p ON p.id = c.passport_id
    WHERE p.is_test = 0 GROUP BY c.restaurant_id`);
  const recent = await query(`SELECT c.token, c.restaurant_id, c.redeemed_at, p.name, p.id AS passport_id, p.city, p.is_test FROM coupons c
    JOIN passports p ON p.id = c.passport_id WHERE c.redeemed_at IS NOT NULL ORDER BY c.redeemed_at DESC LIMIT 100`);
  const redeemedMap = Object.fromEntries(byRest.map((r) => [r.restaurant_id, Number(r.redeemed)]));

  const cityCards = totals.map((t) => `<div class="card" style="flex:1;min-width:180px"><div class="mono">${esc(CITIES[t.city]?.name || t.city)}</div>
    <div style="font-size:30px;font-weight:800;font-family:'Bricolage Grotesque'">${t.books} books</div><div class="muted">${t.emailed} emailed</div></div>`).join('');

  const restRows = RESTAURANTS.filter((r) => r.active).map((r) => `<tr><td>${esc(CITIES[r.city].name)}</td><td>${esc(r.name)}</td><td>${redeemedMap[r.id] || 0}</td>
    <td>${r.confirmed ? '' : '<span style="color:var(--red)">confirm offer</span>'}</td></tr>`).join('');

  const recentRows = recent.map((r) => `<tr><td>${esc(formatLocal(r.redeemed_at, r.city))}</td><td>${esc(restaurantById(r.restaurant_id)?.name || r.restaurant_id)}</td>
    <td>${esc(r.name || '')} · ${esc(passportLabel(r.passport_id))}${Number(r.is_test) ? ' (test)' : ''}</td>
    <td><a href="/api/admin?action=undo&back=1&token=${encodeURIComponent(r.token)}&key=${key}" onclick="return confirm('Undo this redemption? The coupon will work again.')">Undo</a></td></tr>`).join('');

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.status(200).send(page({
    title: 'Dashboard', label: 'ADMIN DASHBOARD', wide: true,
    body: `<main>
  <h1>Burger Blastoff dashboard</h1>
  <p style="margin:0 0 8px"><a href="/api/admin?action=kickoff&key=${key}" style="font-weight:700">Phoenix kickoff (send packets + passports) →</a></p>
  <p style="margin:0 0 8px"><a href="/api/admin?action=logos&key=${key}">Restaurant logos →</a></p>
  <div style="display:flex;gap:12px;flex-wrap:wrap">${cityCards || '<div class="muted">No passports yet.</div>'}</div>
  <h2 style="margin:12px 0 0;font-family:'Bricolage Grotesque'">Redemptions by restaurant</h2>
  <div style="overflow-x:auto"><table><tr><th>CITY</th><th>RESTAURANT</th><th>REDEEMED</th><th></th></tr>${restRows}</table></div>
  <h2 style="margin:12px 0 0;font-family:'Bricolage Grotesque'">Latest redemptions</h2>
  <div style="overflow-x:auto"><table><tr><th>WHEN</th><th>RESTAURANT</th><th>GUEST</th><th></th></tr>${recentRows || '<tr><td colspan="4" class="muted">None yet.</td></tr>'}</table></div>
</main>`,
  }));
}
