// Coupon redemption page: getbitebook.com/r/<token>
// GET shows the coupon; POST (the big Redeem button) redeems it once.
import { bonusLine } from '../lib/bonus.js';
import { getCoupon, redeemCoupon, getPassport, redemptionCount } from '../lib/passports.js';
import { slackRedemption } from '../lib/slack.js';
import { syncRedemption } from '../lib/ghl.js';
import { restaurantById, loadLineups } from '../lib/restaurants.js';
import { CITIES, eventOf, eventWindow, formatLocal, SUPPORT_EMAIL } from '../lib/config.js';
import { page, esc, CHECK_SVG, X_SVG } from '../lib/html.js';
import { passportLabel } from '../lib/passports.js';
import { logEvent } from '../lib/db.js';

const DONE_FOR_MS = 15 * 60 * 1000;
// Link previews (texts, Slack, Facebook) open the page too; they aren't people
const BOT_UA = /bot|crawler|spider|preview|facebookexternalhit|whatsapp|slack|discord|telegram|skype|headless|curl|python|node-fetch/i;

function firstName(n) {
  const s = String(n || '').trim();
  if (!s) return 'Guest';
  const parts = s.split(/\s+/);
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : parts[0];
}

// Way back to the buyer's whole coupon book (Will, Dec 16): every coupon page has it, redeemed or not.
// Practice coupons have no book: the test site shows the sample book, the live site shows no link.
function bookUrl(c) {
  if (c.passport_id && /^bb[A-Za-z0-9]{14}$/.test(c.passport_id)) return `/book/${c.passport_id}`; // the page picks the fresh PDF, also after a swap (Dec 26)
  if (process.env.VERCEL_ENV !== 'production' && CITIES[c.city]) return `/book/sample-${c.city}`;
  return '';
}
const backLink = (c) => (bookUrl(c) ? `<a class="bk" href="${esc(bookUrl(c))}">← Back to my pass</a>` : '');
const BACK_CSS = `<style>.bk{align-self:flex-start;font-weight:600;font-size:15px;color:var(--ink);text-decoration:none;border-bottom:2px solid var(--mustard)}</style>`;

const igHandle = (v) => {
  const s = String(v || '').trim();
  if (!s) return '';
  const m = s.match(/instagram\.com\/([A-Za-z0-9._]+)/i);
  return (m ? m[1] : s.replace(/^@/, '')).replace(/\/$/, '');
};

// After a redeem: "Tag us, get 50% off" pop-up for the guest (Will, Dec 16). Same offer as the book's Tag us page.
// It waits a few seconds so the server sees "Redeemed!" first, and it slides up from the bottom so the check stays in view.
function tagPopup(c, r) {
  const ours = CITIES[c.city]?.instagram || 'bitebook';
  const theirs = igHandle(r.instagram);
  const igUrl = `https://www.instagram.com/${ours}/`;
  const back = bookUrl(c);
  return `<div class="tg-bg" id="tg" hidden role="dialog" aria-modal="true" aria-labelledby="tgH">
  <div class="tg">
    <button class="tg-x" type="button" id="tgX" aria-label="Close">×</button>
    <div class="mono" style="color:var(--red)">ENJOY YOUR MEAL</div>
    <h2 id="tgH">Tag us. Get 50% off your next pass.</h2>
    <ol>
      <li>Snap a pic of your meal.</li>
      <li>Post it to your story or feed. Tag <b>@${esc(ours)}</b>${theirs ? ` and <b>@${esc(theirs)}</b>` : ` and ${esc(r.name)}`}.</li>
      <li>We'll DM you a 50% off code for our next event.</li>
    </ol>
    <a class="btn tg-go" href="${esc(igUrl)}" target="_blank" rel="noopener">Open @${esc(ours)}</a>
    ${back ? `<a class="tg-back" href="${esc(back)}">Back to my pass</a>` : `<button class="tg-back" type="button" id="tgL">Maybe later</button>`}
    <p class="muted" style="font-size:12px;margin:0">By tagging us, you're OK with us sharing your post on our website and Instagram, with credit to you.</p>
  </div>
</div>
<style>
  .tg-bg { position:fixed; inset:0; background:rgba(31,26,21,.45); display:flex; align-items:flex-end; justify-content:center; z-index:10; }
  .tg-bg[hidden] { display:none; }
  .tg { position:relative; width:100%; max-width:480px; background:var(--paper); border:2px solid var(--ink); border-bottom:0; border-radius:18px 18px 0 0; padding:22px 20px 26px; display:flex; flex-direction:column; gap:12px; text-align:left; animation:tgUp .35s ease-out; }
  @keyframes tgUp { from { transform:translateY(100%); } to { transform:none; } }
  .tg h2 { margin:0; font-family:'Bricolage Grotesque', sans-serif; font-weight:800; font-size:27px; line-height:1.05; padding-right:28px; }
  .tg ol { margin:0; padding-left:22px; display:flex; flex-direction:column; gap:6px; font-size:16px; }
  .tg-x { position:absolute; top:10px; right:12px; width:40px; height:40px; border:0; background:none; font-size:32px; line-height:1; color:var(--ink); cursor:pointer; }
  .tg-go { height:auto; padding:16px; text-align:center; text-decoration:none; font-size:22px; color:#fff; }
  .tg-back { display:block; text-align:center; font-weight:600; font-size:16px; color:var(--ink); background:none; border:0; padding:6px; cursor:pointer; font-family:inherit; }
</style>
<script>
(function () {
  var bg = document.getElementById('tg'), open = document.getElementById('tgOpen');
  function show() { bg.hidden = false; }
  function hide() { bg.hidden = true; }
  setTimeout(show, 4000);
  document.getElementById('tgX').addEventListener('click', hide);
  var later = document.getElementById('tgL'); if (later) later.addEventListener('click', hide);
  bg.addEventListener('click', function (e) { if (e.target === bg) hide(); });
  if (open) open.addEventListener('click', show);
})();
</script>`;
}

function dealBlock(r) {
  return `<div class="deal"><div class="big">${esc(r.deal)}</div><div style="font-size:15px;font-weight:500">${esc(r.condition)}</div>${
    r.terms.length ? `<div class="mono" style="color:var(--ink);letter-spacing:.5px">${esc(r.terms.join(' · '))}</div>` : ''}${
    r.bonus ? `<div style="border-top:1.5px solid var(--ink);margin-top:10px;padding-top:9px;font-size:16px;font-weight:700">${esc(bonusLine(r.bonus))}</div>` : ''}</div>`;
}

function notFound() {
  return page({
    title: 'Pass not found',
    body: `<div class="banner" style="background:var(--usedred)">${X_SVG}<h1>Pass not found</h1><div style="font-weight:600">Do not honor this code.</div></div>
<main><p class="muted">This QR code doesn't match any BiteBook pass. If the guest thinks this is a mistake, they can email ${esc(SUPPORT_EMAIL)}.</p></main>`,
  });
}

function readyPage(c, r, token, note) {
  const city = CITIES[c.city];
  return page({
    title: `Redeem – ${r.name}`,
    body: `<main>${BACK_CSS}
  ${backLink(c)}
  <span class="pill" style="background:var(--green)">✓ VALID · NOT YET USED</span>
  ${note ? `<div class="card" style="border-color:var(--red)"><b>${esc(note)}</b></div>` : ''}
  <div style="display:flex;flex-direction:column;gap:6px">
    <div class="mono">THIS PERK IS FOR</div>
    <h1>${esc(r.name)}</h1>
    <div class="muted" style="font-size:14px">${esc(r.address)}</div>
  </div>
  ${dealBlock(r)}
  <div class="row" style="border-top:1.5px dashed var(--ink);padding-top:14px"><span class="muted">Guest</span><b>${esc(firstName(c.name))} · ${esc(passportLabel(c.passport_id))}</b></div>
  <div class="row"><span class="muted">Valid through</span><b>${esc(eventOf(c).endLabel)}</b></div>
  <div class="mono" style="text-align:center;margin-top:6px;color:var(--ink)">SLIDE WHILE YOUR SERVER IS WITH YOU</div>
  <form method="post" id="rf" style="margin:0">
    <noscript><button class="btn" type="submit">REDEEM</button></noscript>
    <div class="slide" id="sl" hidden role="slider" tabindex="0" aria-label="Slide to redeem" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
      <span class="slide-txt">SLIDE TO REDEEM</span>
      <span class="slide-knob" id="sk" aria-hidden="true">→</span>
    </div>
    <div id="again" hidden style="margin-top:16px;text-align:center">
      <div style="font-weight:600;margin-bottom:8px">Didn't go through? Tap here instead.</div>
      <button class="btn" type="submit">REDEEM</button>
    </div>
  </form>
  <p class="muted" style="text-align:center;font-size:13px;margin:0">Slide once, when you order. Guest or server can do it.<br>Not ${esc(r.name)}? Don't slide — this perk is for them.</p>
<style>
  .slide { position:relative; height:72px; border:2px solid var(--ink); border-radius:999px; background:var(--red); box-shadow:0 5px 0 var(--ink); overflow:hidden; touch-action:none; user-select:none; -webkit-user-select:none; }
  .slide-txt { position:absolute; inset:0; display:flex; align-items:center; justify-content:center; padding-left:56px; color:#fff; font-family:'Bricolage Grotesque', sans-serif; font-weight:800; font-size:22px; letter-spacing:.5px; pointer-events:none; }
  .slide-knob { position:absolute; top:5px; left:5px; width:58px; height:58px; border-radius:999px; background:var(--paper); border:2px solid var(--ink); display:flex; align-items:center; justify-content:center; font-size:28px; font-weight:800; color:var(--ink); cursor:grab; }
  .slide.back .slide-knob { transition:transform .25s ease; }
  .slide.done { background:var(--green); }
</style>
<script>
(function () {
  var sl = document.getElementById('sl'), k = document.getElementById('sk'), f = document.getElementById('rf');
  sl.hidden = false;
  var x0 = null, dx = 0, sent = false;
  function max() { return sl.clientWidth - k.offsetWidth - 10; }
  function set(v) { dx = Math.max(0, Math.min(v, max())); k.style.transform = 'translateX(' + dx + 'px)'; sl.setAttribute('aria-valuenow', Math.round(100 * dx / max())); }
  function go() {
    if (sent) return; sent = true;
    set(max()); sl.classList.add('done'); sl.querySelector('.slide-txt').textContent = 'REDEEMING…'; k.textContent = '✓';
    send(1);
  }
  // Will's iPhone sat on "REDEEMING..." forever (Dec 27): a form submit has no time limit and never tries again.
  // This sends it in the background, gives each try 5 seconds, tries 3 times, then shows a plain button.
  // Sending twice is safe: the server redeems once and answers a repeat with the same green screen.
  function send(n) {
    var ended = false, ac = window.AbortController ? new AbortController() : null;
    function next() { if (ended) return; ended = true; if (ac) ac.abort(); if (n < 3) send(n + 1); else stuck(); }
    var t = setTimeout(next, 5000);
    fetch(location.pathname + '?bg=1', { method: 'POST', cache: 'no-store', signal: ac ? ac.signal : undefined }).then(function (r) {
      if (ended) return; clearTimeout(t);
      if (!r.ok) return setTimeout(next, 800);
      ended = true; setTimeout(stuck, 8000); location.replace(location.pathname + '?done=1');
    }, function () { clearTimeout(t); setTimeout(next, 800); });
  }
  function stuck() {
    sent = false; sl.classList.remove('done'); sl.classList.add('back'); set(0);
    sl.querySelector('.slide-txt').textContent = 'SLIDE TO REDEEM'; k.textContent = '→';
    document.getElementById('again').hidden = false;
  }
  window.addEventListener('pageshow', function (e) { if (e.persisted && sent) stuck(); });
  sl.addEventListener('pointerdown', function (e) { if (sent) return; x0 = e.clientX - dx; sl.classList.remove('back'); sl.setPointerCapture(e.pointerId); });
  sl.addEventListener('pointermove', function (e) { if (x0 === null) return; set(e.clientX - x0); });
  function up() { if (x0 === null) return; x0 = null; if (dx >= max() * 0.9) go(); else { sl.classList.add('back'); set(0); } }
  sl.addEventListener('pointerup', up); sl.addEventListener('pointercancel', up);
  sl.addEventListener('keydown', function (e) { if (e.key === 'ArrowRight' || e.key === 'End') { e.preventDefault(); set(dx + max() / 4); if (dx >= max()) go(); } });
})();
</script>
</main>`,
  });
}

function donePage(c, r, when) {
  return page({
    title: 'Redeemed',
    body: `<main style="text-align:center;align-items:stretch">${BACK_CSS}
  <div class="check">${CHECK_SVG}</div>
  <h1 style="font-size:44px;margin-top:8px">Redeemed!</h1>
  <div>Give the guest their deal:</div>
  ${dealBlock(r)}
  <div class="stamp"><div style="font-size:12px;letter-spacing:2px">${esc(r.name.toUpperCase())}</div><div style="font-size:16px">${esc(formatLocal(when, c.city))}</div></div>
  <div class="muted" style="font-size:14px">${esc(firstName(c.name))} · Pass ${esc(passportLabel(c.passport_id))}</div>
  <p class="muted" style="font-size:13px;margin:0">This perk can't be used again.</p>
  <button class="tg-card" type="button" id="tgOpen"><b>Tag us. Get 50% off your next pass.</b><span>See how →</span></button>
  ${bookUrl(c) ? `<a class="btn" style="height:auto;padding:16px;text-decoration:none;color:#fff;font-size:22px" href="${esc(bookUrl(c))}">Back to my pass</a>` : ''}
<style>
  .tg-card { display:flex; flex-direction:column; gap:4px; text-align:left; border:2px dashed var(--ink); border-radius:12px; background:var(--stub); padding:14px 16px; font-family:inherit; font-size:16px; color:var(--ink); cursor:pointer; }
  .tg-card span { color:var(--red); font-weight:600; font-size:14px; }
</style>
</main>
${tagPopup(c, r)}`,
  });
}

function usedPage(c, r) {
  return page({
    title: 'Already redeemed',
    body: `<div class="banner" style="background:var(--usedred)">${X_SVG}<h1>Already redeemed</h1><div style="font-weight:600;font-size:16px">Do not honor this perk.</div></div>
<main>${BACK_CSS}
  ${backLink(c)}
  <div class="mono">FIRST USED</div>
  <div class="card">
    <div class="row"><span class="muted">Date</span><b>${esc(formatLocal(c.redeemed_at, c.city))}</b></div>
    <div class="row"><span class="muted">Restaurant</span><b>${esc(r.name)}</b></div>
    <div class="row"><span class="muted">Deal</span><b>${esc(r.deal)}</b></div>
    <div class="row"><span class="muted">Guest</span><b>${esc(firstName(c.name))} · ${esc(passportLabel(c.passport_id))}</b></div>
  </div>
  <p class="muted" style="font-size:14px">Each BiteBook perk works once. If the guest thinks this is a mistake, they can contact BiteBook at ${esc(SUPPORT_EMAIL)}.</p>
</main>`,
  });
}

function windowPage(r, msg, ev, c) {
  return page({
    title: msg,
    body: `<div class="banner" style="background:var(--ink)"><h1 style="color:var(--paper)">${esc(msg)}</h1></div>
<main>${BACK_CSS}
  ${c ? backLink(c) : ''}
  <div class="mono">THIS PERK IS FOR</div>
  <h1>${esc(r.name)}</h1>
  ${dealBlock(r)}
  <p class="muted" style="font-size:14px">${esc(ev.name)} passes work ${esc(ev.datesLabel)}. ${msg.includes('cancelled') ? 'This pass is no longer valid. Please don’t honor it.' : 'Please don’t honor this pass today.'}</p>
</main>`,
  });
}

export default async function handler(req, res) {
  await loadLineups(); // wheel + coupons from the backend sheet (lib/restaurants.js)
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  const token = String(req.query.t || '').trim();
  // Practice coupons for staff training: /r/demo-<restaurantId>. Never touches the database.
  if (token.startsWith('demo-')) {
    const r = restaurantById(token.slice(5));
    if (!r || !r.active) return res.status(404).send(notFound());
    const fake = { city: r.city, event: r.event, name: 'Practice Guest', passport_id: 'bbPRACTICE00000000' };
    if (req.method === 'POST' || req.query.done) return res.status(200).send(donePage(fake, r, new Date()));
    return res.status(200).send(readyPage(fake, r, token, 'PRACTICE — nothing gets used up. Scan & slide as much as you like.'));
  }
  try {
    const c = token ? await getCoupon(token) : null;
    const r = c && restaurantById(c.restaurant_id);
    if (!c || !r) return res.status(404).send(notFound());

    const ev = eventOf(c);
    if (c.voided_at) return res.status(200).send(windowPage(r, 'This pass was cancelled', ev));
    const isTest = Number(c.is_test) === 1;
    const now = new Date();
    const { start, end } = eventWindow(c.city, ev.id);
    if (!isTest && now < start) return res.status(200).send(windowPage(r, `Not valid yet — starts ${ev.startShort}`, ev, c));
    if (!isTest && now >= end) return res.status(200).send(windowPage(r, 'This event has ended', ev, c));

    if (req.method === 'POST') {
      const done = await redeemCoupon(token);
      if (done) {
        await logEvent('redeem', { token, restaurant: r.id, passport: c.passport_id });
        // Slack and GHL finish in the background, so the green screen comes up right away (Will, Dec 27)
        const after = Promise.all([
          Promise.all([getPassport(c.passport_id), redemptionCount(c.passport_id)]).then(([p, n]) => slackRedemption({
            cityName: CITIES[c.city]?.name || c.city, eventName: ev.name, name: p?.name, phone: p?.phone, restaurant: r.name,
            count: n.redeemed, total: n.total, kind: n.has_book ? 'book buyer' : 'free spin coupon', test: isTest,
          })).catch((e) => console.error('Slack redemption', e)),
          // GHL: redemption fields + "new redemption" tag (starts the feedback text)
          isTest ? null : getPassport(c.passport_id).then((p) => p && syncRedemption({ passport: p, restaurantId: r.id }))
            .catch((e) => console.error('GHL redemption', e)),
        ]);
        const ctx = globalThis[Symbol.for('@vercel/request-context')]?.get?.();
        if (ctx?.waitUntil) ctx.waitUntil(after);
        else await Promise.race([after, new Promise((ok) => setTimeout(ok, 6000))]);
        // Its own page (Will, Dec 16): a refresh or a trip back from the book shows "Redeemed!" again, not a re-submit
        if (req.query.bg) return res.status(200).send('ok');
        return res.redirect(303, `/r/${encodeURIComponent(token)}?done=1`);
      }
      const fresh = await getCoupon(token);
      // Second try right after a first one that did go through: show the green screen, not "Already redeemed"
      if (fresh?.redeemed_at && Date.now() - new Date(fresh.redeemed_at).getTime() < 60 * 1000) {
        if (req.query.bg) return res.status(200).send('ok');
        return res.redirect(303, `/r/${encodeURIComponent(token)}?done=1`);
      }
      return res.status(200).send(usedPage(fresh, r));
    }

    // The after-redeem page, for 15 minutes after the slide. Later the link shows "Already redeemed" as before.
    if (c.redeemed_at && req.query.done && Date.now() - new Date(c.redeemed_at).getTime() < DONE_FOR_MS) {
      return res.status(200).send(donePage(c, r, c.redeemed_at));
    }
    if (c.redeemed_at) return res.status(200).send(usedPage(c, r));
    // Will, Dec 19: note every time a live, unused coupon is opened, so the nightly email can list coupons that were
    // opened at meal time but never slid. This only records the opening. It never redeems anything, so no follow-up
    // texts or emails start from it. via=tap: tapped inside the coupon book; anything else: a camera scan.
    if (!isTest && req.method === 'GET' && !BOT_UA.test(String(req.headers['user-agent'] || ''))) {
      await Promise.race([logEvent('coupon_open', {
        token, restaurant: r.id, passport: c.passport_id, city: c.city,
        via: req.query.via === 'tap' ? 'tap' : 'scan',
      }), new Promise((ok) => setTimeout(ok, 1500))]);
    }
    return res.status(200).send(readyPage(c, r, token, isTest ? 'TEST PASSPORT — not a real purchase' : ''));
  } catch (e) {
    console.error(e);
    await logEvent('coupon_page_error', { error: String(e.message || e).slice(0, 200) });
    return res.status(500).send(page({
      title: 'Something went wrong',
      body: `<main><h1>Something went wrong</h1><p class="muted">Please try again in a moment. If it keeps happening, honor the pass if it looks right and email ${esc(SUPPORT_EMAIL)}.</p></main>`,
    }));
  }
}
