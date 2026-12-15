// "Rate your visit" page behind each coupon's rating button in the coupon book (Will, Dec 14):
// our own short survey first (1-5, and for 1-3 "what could've been better?"), then 4-5 get the Google review link.
// Same split as the after-redeeming rating text (lib/nurture.js, Sam). One row per coupon in book_ratings.
//   GET  /rate/<coupon token>            the page
//   POST /rate/<coupon token>  {rating} | {q, a} | {comment}
// After the 1-5 rating, one-tap questions (Will, Dec 14-15): how was the food? first time there? would you go back? how was redeeming?
import { query, logEvent } from './db.js';
import { getCoupon } from './passports.js';
import { restaurantById, loadLineups } from './restaurants.js';
import { reviewUrl } from './nurture.js';
import { CITIES, SITE_URL } from './config.js';
import { esc } from './html.js';
import { post } from './slack.js';

async function ensureTable() {
  await query(`CREATE TABLE IF NOT EXISTS book_ratings (
    token text PRIMARY KEY, passport_id text NOT NULL, city text, event text, restaurant_id text, restaurant text,
    rating int, rated_at timestamptz, comment text, commented_at timestamptz)`);
  await query(`ALTER TABLE book_ratings ADD COLUMN IF NOT EXISTS food text, ADD COLUMN IF NOT EXISTS first_time text, ADD COLUMN IF NOT EXISTS go_back text, ADD COLUMN IF NOT EXISTS redeem text`);
}

// One-tap questions after the rating: [column, question, [answer value, label]...]
const QUESTIONS = [
  ['food', () => 'How was your food?', [['great', 'Great'], ['good', 'Good'], ['okay', 'Just okay'], ['bad', 'Not good']]],
  ['first_time', (n) => `Was this your first time at ${n}?`, [['yes', 'Yes, first time'], ['no', 'No, I’d been before']]],
  ['go_back', (n) => `Would you go back to ${n} and pay full price?`, [['yes', 'Yes'], ['maybe', 'Maybe'], ['no', 'No']]],
  ['redeem', () => 'How was using your coupon?', [['smooth', 'Smooth and easy'], ['confused', 'Staff were confused'], ['refused', 'They wouldn’t take it']]],
];
const LABEL = Object.fromEntries(QUESTIONS.map(([k, , opts]) => [k, Object.fromEntries(opts)]));

const shell = (title, inner) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><link rel="icon" href="/favicon.ico"><style>
  body{margin:0;background:#FFF8EE;color:#1F1A15;font-family:Inter,system-ui,-apple-system,sans-serif}main{max-width:440px;margin:0 auto;padding:28px 22px 40px}
  .logo{height:24px;margin-bottom:28px}h1{font-size:30px;line-height:1.1;margin:0 0 10px;font-weight:800}p{font-size:17px;line-height:1.45;margin:0 0 18px;color:#3d342c}
  .stars{display:flex;gap:8px;margin:22px 0 8px}.stars button{flex:1;height:64px;border:2px solid #1F1A15;border-radius:14px;background:#fff;font-size:24px;font-weight:800;cursor:pointer}
  .stars button:active,.stars button.on{background:#F26A0A;color:#fff}.scale{display:flex;justify-content:space-between;font-size:13px;color:#7a6b5d;margin-bottom:18px}
  textarea{width:100%;box-sizing:border-box;min-height:120px;font:inherit;font-size:17px;padding:14px;border:2px solid #1F1A15;border-radius:12px;background:#fff}
  .btn{display:block;box-sizing:border-box;width:100%;margin-top:16px;padding:18px;border:2px solid #1F1A15;border-radius:14px;background:#F26A0A;color:#fff;font-size:19px;font-weight:800;text-align:center;text-decoration:none;cursor:pointer;box-shadow:0 4px 0 #1F1A15}
  .ghost{background:#fff;color:#1F1A15;box-shadow:none;font-size:16px}.step{font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#F26A0A;margin-bottom:10px}
  .opts{display:flex;flex-direction:column;gap:10px;margin-top:22px}.opts button{padding:18px;border:2px solid #1F1A15;border-radius:14px;background:#fff;font:inherit;font-size:18px;font-weight:700;text-align:left;cursor:pointer;color:#1F1A15}
  .opts button:active,.opts button.on{background:#F26A0A;color:#fff}.hide{display:none}.err{color:#B3261E;font-weight:600;min-height:20px}</style></head>
  <body><main><img class="logo" src="/img/bitebook-logo-dark.png" alt="BiteBook">${inner}</main></body></html>`;

export async function ratePage(req, res) {
  const token = String(req.query.t || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  const c = token ? await getCoupon(token).catch(() => null) : null;
  if (!c) return res.status(404).send(shell('BiteBook', '<h1>This link isn’t active</h1><p>Open your coupon book and tap the rating button on a coupon.</p>'));
  await loadLineups();
  const r = restaurantById(c.restaurant_id);
  const name = r?.name || 'this spot';
  await ensureTable();
  const review = reviewUrl(r);
  const bookUrl = `${SITE_URL}/book/${c.passport_id}`;

  if (req.method === 'POST') {
    let raw = '';
    try { for await (const ch of req) raw += ch; } catch { raw = ''; }
    let b = {};
    try { b = raw ? JSON.parse(raw) : {}; } catch { b = {}; }
    const city = CITIES[c.city]?.name || c.city;
    if (b.rating != null) {
      const rating = Math.max(1, Math.min(5, parseInt(b.rating, 10) || 0));
      if (!rating) return res.status(400).json({ ok: false });
      await query(`INSERT INTO book_ratings (token, passport_id, city, event, restaurant_id, restaurant, rating, rated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, now())
        ON CONFLICT (token) DO UPDATE SET rating = EXCLUDED.rating, rated_at = now()`,
        [token, c.passport_id, c.city, c.event, c.restaurant_id, name, rating]);
      await logEvent('book_rating', { token, passport: c.passport_id, restaurant: c.restaurant_id, rating });
      return res.json({ ok: true, rating, review: rating >= 4 ? review : null });
    }
    if (b.q != null) {
      const q = QUESTIONS.find(([k]) => k === b.q);
      const a = q && q[2].find(([v]) => v === b.a);
      if (!a) return res.status(400).json({ ok: false });
      const row = (await query(`UPDATE book_ratings SET ${q[0]} = $2 WHERE token = $1 RETURNING rating, food, first_time, go_back, redeem`, [token, a[0]]))[0];
      await logEvent('book_rating_answer', { token, passport: c.passport_id, restaurant: c.restaurant_id, q: q[0], a: a[0] });
      // One Slack post once the last question is answered
      if (row && q[0] === QUESTIONS[QUESTIONS.length - 1][0]) {
        const line = QUESTIONS.map(([k]) => row[k] ? LABEL[k][row[k]] : '–');
        await post('SLACK_FEEDBACK_WEBHOOK', `${row.redeem === 'refused' ? ':rotating_light:' : ':star:'} *Coupon book rating – ${city}*\n${c.name || 'A buyer'} rated *${name}* ${row.rating}/5${row.rating >= 4 ? ' (sent to Google reviews)' : ''}${c.redeemed_at ? '' : ' (coupon not redeemed yet)'}\nFood: ${line[0]} · First time: ${line[1]} · Go back at full price: ${line[2]} · Coupon: ${line[3]}`).catch(() => {});
      }
      return res.json({ ok: true });
    }
    if (b.comment != null) {
      const comment = String(b.comment).trim().slice(0, 2000);
      await query(`UPDATE book_ratings SET comment = $2, commented_at = now() WHERE token = $1`, [token, comment]);
      await logEvent('book_rating_comment', { token, passport: c.passport_id, restaurant: c.restaurant_id });
      if (comment) await post('SLACK_FEEDBACK_WEBHOOK', `:speech_balloon: *Coupon book rating – ${city}*\n${c.name || 'A buyer'} on *${name}*: "${comment.slice(0, 500)}"`).catch(() => {});
      return res.json({ ok: true });
    }
    return res.status(400).json({ ok: false });
  }

  const prev = (await query('SELECT rating FROM book_ratings WHERE token = $1', [token]))[0];
  return res.status(200).send(shell(`How was ${name}?`, `
  <div id="s1"${prev?.rating ? ' class="hide"' : ''}>
    <div class="step">Question 1 of ${QUESTIONS.length + 1}</div>
    <h1>How was ${esc(name)}?</h1>
    <p>5 quick taps. It helps us pick the best spots for your next book.</p>
    <div class="stars">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-n="${n}">${n}</button>`).join('')}</div>
    <div class="scale"><span>1 = not great</span><span>5 = loved it</span></div>
    <div class="err" id="e"></div>
  </div>
  ${QUESTIONS.map(([k, q, opts], i) => `<div id="q${i}" class="hide q">
    <div class="step">Question ${i + 2} of ${QUESTIONS.length + 1}</div>
    <h1>${esc(q(name))}</h1>
    <div class="opts">${opts.map(([v, l]) => `<button type="button" data-q="${k}" data-a="${v}" data-i="${i}">${esc(l)}</button>`).join('')}</div>
  </div>`).join('')}
  <div id="hi" class="hide">
    <h1>So glad you loved it!</h1>
    <p>Would you leave ${esc(name)} a quick Google review? It’s the best thank-you a local restaurant can get.</p>
    <a class="btn" href="${esc(review)}" target="_blank" rel="noopener">Leave a Google review</a>
    <a class="btn ghost" href="${esc(bookUrl)}">Back to my coupon book</a>
  </div>
  <div id="lo" class="hide">
    <h1>Thanks for telling us</h1>
    <p>What could’ve made it better? We read every answer.</p>
    <textarea id="c" placeholder="Type here…"></textarea>
    <button class="btn" id="send" type="button">Send</button>
  </div>
  <div id="done"${prev?.rating ? '' : ' class="hide"'}>
    <h1>Thank you!</h1>
    <p>Your answer helps us make the next book even better.</p>
    ${prev?.rating >= 4 ? `<a class="btn" href="${esc(review)}" target="_blank" rel="noopener">Leave ${esc(name)} a Google review</a>` : ''}
    <a class="btn ghost" href="${esc(bookUrl)}">Back to my coupon book</a>
  </div>
  <script>
  const ids = ['s1','hi','lo','done'${QUESTIONS.map((_, i) => `,'q${i}'`).join('')}];
  const show = (id) => { ids.forEach((x) => document.getElementById(x).classList.toggle('hide', x !== id)); scrollTo(0, 0); };
  let stars = 0;
  const send = (body) => fetch(location.pathname, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  document.querySelectorAll('.stars button').forEach((b) => b.onclick = async () => {
    b.classList.add('on');
    try { const j = await send({ rating: +b.dataset.n }); if (!j.ok) throw 0; stars = j.rating; show('q0'); }
    catch { b.classList.remove('on'); document.getElementById('e').textContent = 'That didn’t go through. Please try again.'; }
  });
  document.querySelectorAll('.opts button').forEach((b) => b.onclick = async () => {
    b.classList.add('on');
    try { await send({ q: b.dataset.q, a: b.dataset.a }); } catch {}
    const n = +b.dataset.i + 1;
    show(n < ${QUESTIONS.length} ? 'q' + n : (stars >= 4 ? 'hi' : 'lo'));
  });
  document.getElementById('send').onclick = async () => { try { await send({ comment: document.getElementById('c').value }); } catch {} show('done'); };
  </script>`));
}
