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
  await query(`ALTER TABLE book_ratings ADD COLUMN IF NOT EXISTS food text, ADD COLUMN IF NOT EXISTS first_time text, ADD COLUMN IF NOT EXISTS go_back text, ADD COLUMN IF NOT EXISTS redeem text, ADD COLUMN IF NOT EXISTS review_ok boolean, ADD COLUMN IF NOT EXISTS picks text`);
}

// One-tap questions after the rating: [column, question, [answer value, label]...]
const QUESTIONS = [
  // Food: a 1-5 score in tenths, like Google stars (Will, Dec 15), so it lines up with the restaurant's Google rating
  ['food', () => 'How was your food?', 'scale'],
  ['first_time', (n) => `Was this your first time at ${n}?`, [['yes', 'Yes, first time'], ['no', 'No, I’d been before']]],
  ['go_back', (n) => `Would you go back to ${n} and pay full price?`, [['yes', 'Yes'], ['maybe', 'Maybe'], ['no', 'No']]],
  ['redeem', () => 'How was using your coupon?', [['smooth', 'Smooth and easy'], ['confused', 'Staff were confused'], ['refused', 'They wouldn’t take it']]],
];
// Pass Holders' Picks (Will, Dec 21): after the questions, pass holders nominate the spot for up to 2 categories.
// Only for events sold as passes. Same lists as lib/shop/reserve.js (restaurants pick theirs after signing up).
export const PICKS = {
  lunch: ['Best Hang', 'Best Date Night', 'Best Patio', 'Best Vibe', 'Best Drinks', 'Best Signature Dish', 'Best Group Spot', 'Best Hidden Gem', 'Best Service', 'Best Late Night'],
  coffee: ['Best Latte', 'Best Specialty Drink', 'Best Pastry', 'Best Work Spot', 'Best Vibe', 'Best Patio', 'Best Hidden Gem', 'Best Morning Ritual'],
};
const LABEL = Object.fromEntries(QUESTIONS.filter(([, , o]) => Array.isArray(o)).map(([k, , opts]) => [k, Object.fromEntries(opts)]));
// Google review only when every answer is good (Will, Dec 15): overall 4-5, food 4.2+, would go back at full price, and
// the coupon went smoothly. Anything lower is kept in-house: we thank them and share it with the restaurant.
export const FOOD_MIN_FOR_REVIEW = 4.2;
const reviewOk = (row) => !!row && Number(row.rating) >= 4 && Number(row.food) >= FOOD_MIN_FOR_REVIEW && row.go_back === 'yes' && row.redeem === 'smooth';
const answerText = (k, v) => (v == null || v === '' ? '–' : LABEL[k] ? LABEL[k][v] || v : `${v}/5`);

const shell = (title, inner) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><link rel="icon" href="/favicon.ico"><style>
  body{margin:0;background:#FFF8EE;color:#1F1A15;font-family:Inter,system-ui,-apple-system,sans-serif}main{max-width:440px;margin:0 auto;padding:28px 22px 40px}
  .logo{height:24px;margin-bottom:28px}h1{font-size:30px;line-height:1.1;margin:0 0 10px;font-weight:800}p{font-size:17px;line-height:1.45;margin:0 0 18px;color:#3d342c}
  .stars{display:flex;gap:8px;margin:22px 0 8px}.stars button{flex:1;height:64px;border:2px solid #1F1A15;border-radius:14px;background:#fff;font-size:24px;font-weight:800;cursor:pointer}
  .stars button:active,.stars button.on{background:#F26A0A;color:#fff}.scale{display:flex;justify-content:space-between;font-size:13px;color:#7a6b5d;margin-bottom:18px}
  textarea{width:100%;box-sizing:border-box;min-height:120px;font:inherit;font-size:17px;padding:14px;border:2px solid #1F1A15;border-radius:12px;background:#fff}
  .btn{display:block;box-sizing:border-box;width:100%;margin-top:16px;padding:18px;border:2px solid #1F1A15;border-radius:14px;background:#F26A0A;color:#fff;font-size:19px;font-weight:800;text-align:center;text-decoration:none;cursor:pointer;box-shadow:0 4px 0 #1F1A15}
  .ghost{background:#fff;color:#1F1A15;box-shadow:none;font-size:16px}.step{font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#F26A0A;margin-bottom:10px}
  .opts{display:flex;flex-direction:column;gap:10px;margin-top:22px}.opts button{padding:18px;border:2px solid #1F1A15;border-radius:14px;background:#fff;font:inherit;font-size:18px;font-weight:700;text-align:left;cursor:pointer;color:#1F1A15}
  .opts button:active,.opts button.on{background:#F26A0A;color:#fff}.hide{display:none}
  .sc{margin-top:18px}.val{font-size:52px;font-weight:800;line-height:1}.val small{font-size:20px;color:#7a6b5d}
  .st{position:relative;font-size:38px;letter-spacing:4px;line-height:1.2;margin:8px 0 6px;color:#E7D9C4;width:max-content}.st:before{content:'★★★★★'}
  .stf{position:absolute;top:0;left:0;width:0;overflow:hidden;white-space:nowrap;color:#F5A300}.stf:before{content:'★★★★★'}
  #pkOpts{display:grid;grid-template-columns:1fr 1fr;gap:8px}#pkOpts button{padding:14px 10px;font-size:16px;text-align:center}input[type=range]{width:100%;height:44px;accent-color:#F26A0A;margin:6px 0 2px}.btn:disabled{opacity:.45;cursor:default}.err{color:#B3261E;font-weight:600;min-height:20px}</style></head>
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
  const picksList = PICKS[c.event] || [];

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
      return res.json({ ok: true, rating });
    }
    if (b.q != null) {
      const q = QUESTIONS.find(([k]) => k === b.q);
      const n = Number(b.a);
      const a = q && (q[2] === 'scale' ? (n >= 1 && n <= 5 && Math.abs(n * 10 - Math.round(n * 10)) < 1e-9 ? [(Math.round(n * 10) / 10).toFixed(1)] : null) : q[2].find(([v]) => v === b.a));
      if (!a) return res.status(400).json({ ok: false });
      const row = (await query(`UPDATE book_ratings SET ${q[0]} = $2 WHERE token = $1 RETURNING rating, food, first_time, go_back, redeem`, [token, a[0]]))[0];
      await logEvent('book_rating_answer', { token, passport: c.passport_id, restaurant: c.restaurant_id, q: q[0], a: a[0] });
      // Last question: decide Google review or in-house, and one Slack post with everything
      if (row && q[0] === QUESTIONS[QUESTIONS.length - 1][0]) {
        const ok = reviewOk(row);
        await query('UPDATE book_ratings SET review_ok = $2 WHERE token = $1', [token, ok]);
        const line = QUESTIONS.map(([k]) => answerText(k, row[k]));
        await post('SLACK_FEEDBACK_WEBHOOK', `${row.redeem === 'refused' ? ':rotating_light:' : ok ? ':star:' : ':warning:'} *Coupon book rating – ${city}*\n${c.name || 'A buyer'} rated *${name}* ${row.rating}/5 · ${ok ? 'sent to Google reviews' : 'kept in-house (share with the restaurant)'}${c.redeemed_at ? '' : ' · coupon not redeemed yet'}\nFood: ${line[0]} · First time: ${line[1]} · Go back at full price: ${line[2]} · Coupon: ${line[3]}`).catch(() => {});
        return res.json({ ok: true, done: true, review: ok ? review : null });
      }
      return res.json({ ok: true });
    }
    if (Array.isArray(b.picks)) {
      const list = PICKS[c.event] || [];
      const picks = [...new Set(b.picks.map(String))].filter((x) => list.includes(x)).slice(0, 2);
      if (!picks.length) return res.json({ ok: true, skipped: true });
      await query('UPDATE book_ratings SET picks = $2 WHERE token = $1', [token, picks.join(', ')]);
      await logEvent('book_rating_picks', { token, passport: c.passport_id, restaurant: c.restaurant_id, picks });
      await post('SLACK_FEEDBACK_WEBHOOK', `:trophy: *Pass Holders' Picks – ${city}*\n${c.name || 'A pass holder'} nominated *${name}* for ${picks.join(' and ')}`).catch(() => {});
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

  const prev = (await query('SELECT rating, food, go_back, redeem FROM book_ratings WHERE token = $1', [token]))[0];
  // ?r=1..5 from the "How was it?" email (Sam, Dec 15): save that rating and open on the next question
  const pre = parseInt(req.query.r, 10);
  let start = false;
  if (!prev?.rating && pre >= 1 && pre <= 5) {
    await query(`INSERT INTO book_ratings (token, passport_id, city, event, restaurant_id, restaurant, rating, rated_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, now()) ON CONFLICT (token) DO UPDATE SET rating = EXCLUDED.rating, rated_at = now()`,
      [token, c.passport_id, c.city, c.event, c.restaurant_id, name, pre]);
    await logEvent('book_rating', { token, passport: c.passport_id, restaurant: c.restaurant_id, rating: pre, from: 'email' });
    start = true;
  }
  return res.status(200).send(shell(`How was ${name}?`, `
  <div id="s1"${prev?.rating || start ? ' class="hide"' : ''}>
    <div class="step">Question 1 of ${QUESTIONS.length + 1}</div>
    <h1>How was ${esc(name)}?</h1>
    <p>5 quick taps. It helps us pick the best spots for your next book.</p>
    <div class="stars">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-n="${n}">${n}</button>`).join('')}</div>
    <div class="scale"><span>1 = not great</span><span>5 = loved it</span></div>
    <div class="err" id="e"></div>
  </div>
  ${QUESTIONS.map(([k, q, opts], i) => `<div id="q${i}" class="${start && i === 0 ? '' : 'hide '}q">
    <div class="step">Question ${i + 2} of ${QUESTIONS.length + 1}</div>
    <h1>${esc(q(name))}</h1>
    ${opts === 'scale' ? `<div class="sc"><p>Slide to score it, like a Google review. Decimals are fine.</p><div class="val"><span id="v${i}">–</span><small> / 5</small></div>
      <div class="st" id="st${i}"><div class="stf"></div></div>
      <input type="range" min="1" max="5" step="0.1" value="3" data-i="${i}" aria-label="Food score from 1 to 5">
      <div class="scale"><span>1 = not good</span><span>5 = amazing</span></div>
      <button class="btn" type="button" data-next="${i}" data-q="${k}" disabled>Next</button></div>`
    : `<div class="opts">${opts.map(([v, l]) => `<button type="button" data-q="${k}" data-a="${v}" data-i="${i}">${esc(l)}</button>`).join('')}</div>`}
  </div>`).join('')}
  ${picksList.length ? `<div id="pk" class="hide">
    <div class="step">One more</div>
    <h1>Nominate ${esc(name)} for a Pass Holders' Pick</h1>
    <p>Pick up to 2.</p>
    <div class="opts" id="pkOpts">${picksList.map((x) => `<button type="button" data-pk="${esc(x)}">${esc(x)}</button>`).join('')}</div>
    <button class="btn" id="pkSend" type="button" disabled>Nominate</button>
    <button class="btn ghost" id="pkSkip" type="button">Skip</button>
  </div>` : ''}
  <div id="hi" class="hide">
    <h1>So glad you loved it!</h1>
    <p>Would you leave ${esc(name)} a quick Google review? It’s the best thank-you a local restaurant can get.</p>
    <a class="btn" id="gr" href="#" target="_blank" rel="noopener">Leave a Google review</a>
    <a class="btn ghost" href="${esc(bookUrl)}">Back to my coupon book</a>
  </div>
  <div id="lo" class="hide">
    <h1>Thank you for the feedback</h1>
    <p>We’ll share it with ${esc(name)} so they can make improvements. Anything else you’d like them to know?</p>
    <textarea id="c" placeholder="Type here (optional)…"></textarea>
    <button class="btn" id="send" type="button">Send</button>
    <a class="btn ghost" href="${esc(bookUrl)}">Back to my coupon book</a>
  </div>
  <div id="done"${prev?.rating ? '' : ' class="hide"'}>
    <h1>Thank you!</h1>
    <p>Your answer helps us make the next book even better.</p>
    ${reviewOk(prev) ? `<a class="btn" href="${esc(review)}" target="_blank" rel="noopener">Leave ${esc(name)} a Google review</a>` : ''}
    <a class="btn ghost" href="${esc(bookUrl)}">Back to my coupon book</a>
  </div>
  <script>
  const ids = ['s1','hi','lo','done'${picksList.length ? ",'pk'" : ''}${QUESTIONS.map((_, i) => `,'q${i}'`).join('')}];
  const show = (id) => { ids.forEach((x) => document.getElementById(x).classList.toggle('hide', x !== id)); scrollTo(0, 0); };
  let stars = 0;
  const send = (body) => fetch(location.pathname, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  document.querySelectorAll('.stars button').forEach((b) => b.onclick = async () => {
    b.classList.add('on');
    try { const j = await send({ rating: +b.dataset.n }); if (!j.ok) throw 0; stars = j.rating; show('q0'); }
    catch { b.classList.remove('on'); document.getElementById('e').textContent = 'That didn’t go through. Please try again.'; }
  });
  // After the last answer the server says whether to offer Google (only when every answer is good); if it can't be
  // reached, we never show the Google button
  const finish0 = (j) => { if (j && j.review) { document.getElementById('gr').href = j.review; show('hi'); } else show('lo'); };
  // Pass Holders' Picks screen first (pass events only), then Google / feedback as before
  const finish = (j) => {
    const pk = document.getElementById('pk');
    if (!pk) return finish0(j);
    show('pk');
    const btns = pk.querySelectorAll('[data-pk]'), go = document.getElementById('pkSend');
    const on = () => Array.prototype.filter.call(btns, (b) => b.classList.contains('on'));
    btns.forEach((b) => b.onclick = () => { if (!b.classList.contains('on') && on().length >= 2) return; b.classList.toggle('on'); go.disabled = !on().length; });
    go.onclick = async () => { go.disabled = true; try { await send({ picks: on().map((b) => b.dataset.pk) }); } catch {} finish0(j); };
    document.getElementById('pkSkip').onclick = () => finish0(j);
  };
  const answer = async (body, i) => { let j = null; try { j = await send(body); } catch {} if (i + 1 < ${QUESTIONS.length}) show('q' + (i + 1)); else finish(j); };
  // 1-5 slider in tenths (food): moving it shows the number and stars, then Next is enabled
  document.querySelectorAll('input[type=range]').forEach((r) => {
    const i = r.dataset.i, btn = document.querySelector('[data-next="' + i + '"]');
    const upd = () => { document.getElementById('v' + i).textContent = (+r.value).toFixed(1); document.querySelector('#st' + i + ' .stf').style.width = (r.value / 5 * 100) + '%'; btn.disabled = false; };
    r.addEventListener('input', upd); r.addEventListener('change', upd); r.addEventListener('pointerup', upd); r.addEventListener('click', upd);
    btn.onclick = async () => { btn.disabled = true; await answer({ q: btn.dataset.q, a: r.value }, +i); };
  });
  document.querySelectorAll('.q .opts button').forEach((b) => b.onclick = async () => {
    b.classList.add('on');
    await answer({ q: b.dataset.q, a: b.dataset.a }, +b.dataset.i);
  });
  document.getElementById('send').onclick = async () => { try { await send({ comment: document.getElementById('c').value }); } catch {} show('done'); };
  </script>`));
}
