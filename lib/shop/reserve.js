// The restaurant "Save your spot" page.
//   /reserve                 -> Wing Month (unchanged)
//   /reserve/monthly         -> restaurants: any menu item, ongoing (no end date)
//   /reserve/coffee          -> coffee shops, ongoing
// Two separate pages on purpose (Will, Dec 30): we send each spot its own link, so nobody has to pick what to join.
// Keep the wording light: free, one deal, change or stop anytime. Never "membership" to a restaurant.
//   ?city=Nashville          -> pre-picks the city on any of them
// The page itself lives in /reserve-page.html (the Wing Month version). For the other books, the wing wording and
// the wing deal builder are swapped out here (their deal builder is in deal-tiles.js), so the Wing Month page stays exactly as it is.
// Each book writes its own Event value to the BiteBook Backend sheet (Restaurants tab), so sign-ups stay apart.
import { readFileSync } from 'node:fs';
import { builder, dealCard, TILE_CSS } from './deal-tiles.js';

const WWW = 'https://www.getbitebook.com';
const CITIES = { denver: 'Denver', nashville: 'Nashville', phoenix: 'Phoenix' };

// Wording for each non-wing book. To rename the coffee book, change `name` (and `sheetEvent` if you want the sheet to
// show the new name for new sign-ups; older rows keep the old text).
const BOOKS = {
  monthly: {
    name: 'BiteBook',
    path: '/reserve/monthly',
    // No month in the name (Will, Dec 30): these spots stay in until they change, pause or stop. Rows that say
    // "February 2027" signed up for February only. The site and the Instagram program match on "Lunch & Later".
    sheetEvent: 'Lunch & Later (spot reserved)',
    title: 'Join BiteBook',
    intro: "BiteBook helps people find new local spots, and it's free for restaurants to be a part of. You offer one deal, on anything on your menu, and we handle the promotion. It takes 30 seconds, and you can stop anytime.",
    metaDesc: 'BiteBook helps people find new local spots. Free for restaurants. Pick one deal, change it or stop anytime.',
    ogDesc: 'Free for restaurants. Pick one deal, on anything on your menu. Takes 30 seconds, and you can stop anytime.',
    foot: 'BiteBook · For restaurants',
    // Pass Holders' Picks categories (Will, Dec 21). Same list as lib/rate.js PICKS.lunch
    picks: ['Best Hang', 'Best Date Night', 'Best Patio', 'Best Vibe', 'Best Drinks', 'Best Signature Dish', 'Best Group Spot', 'Best Hidden Gem', 'Best Service', 'Best Late Night'],
  },
  coffee: {
    name: 'Espresso Yourself',
    path: '/reserve/coffee',
    sheetEvent: 'Espresso Yourself (spot reserved)',
    title: 'Join BiteBook',
    intro: "BiteBook helps people find new local spots, and it's free for coffee shops to be a part of. You offer one deal, and we handle the promotion. It takes 30 seconds, and you can stop anytime.",
    metaDesc: 'BiteBook helps people find new local spots. Free for coffee shops. Pick one deal, change it or stop anytime.',
    ogDesc: 'Free for coffee shops. Pick one deal. Takes 30 seconds, and you can stop anytime.',
    foot: 'BiteBook · For coffee shops',
    shopWord: 'Coffee shop',
    // Same list as lib/rate.js PICKS.coffee
    picks: ['Best Latte', 'Best Specialty Drink', 'Best Pastry', 'Best Work Spot', 'Best Vibe', 'Best Patio', 'Best Hidden Gem', 'Best Morning Ritual'],
  },
};

let PAGE = null;
function page() {
  if (PAGE === null) PAGE = readFileSync(new URL('../../reserve-page.html', import.meta.url), 'utf8');
  return PAGE;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Swap one exact piece of the page. If the Wing Month page changes and a piece is no longer there, log it
// (so a wing word never slips through unnoticed) and carry on.
function swap(html, from, to, label) {
  if (!html.includes(from)) { console.error(`reserve: wording not found (${label})`); return html; }
  return html.split(from).join(to);
}

// Replace everything from one marker up to (not including) the next one.
function cut(html, from, until, to, label) {
  const a = html.indexOf(from), z = a < 0 ? -1 : html.indexOf(until, a);
  if (z < 0) { console.error(`reserve: section not found (${label})`); return html; }
  return html.slice(0, a) + to + html.slice(z);
}

// Test links (anything that isn't the live site): the whole form works, but nothing is saved, emailed or tracked.
function testMode(html) {
  html = html.replace('<nav>', () => '<div style="background:#127e73;color:#fff;text-align:center;padding:9px 14px;font:600 .9rem Inter,sans-serif">Test version. Nothing you enter here is saved or sent.</div>\n<nav>');
  html = swap(html, 'function track(stage, extra) {', 'function track(stage, extra) { return;', 'test: tracking');
  html = swap(html, "    try {\n      await fetch(APPS_SCRIPT_URL, {", `    submitted = true;
    form.style.display = 'none';
    $('successMsg').style.display = 'block';
    { const pre = document.createElement('pre');
      pre.id = 'testPayload';
      pre.style.cssText = 'text-align:left;white-space:pre-wrap;overflow-wrap:anywhere;background:#fff;border:2px dashed #1c140f;padding:14px;margin:24px 0 0;font-size:.85rem';
      pre.textContent = 'Test only. The live form would send this to the sheet:\\n\\n' + ['event', 'location', 'restaurantName', 'couponDetails'].map((k) => k + ': ' + payload[k]).join('\\n');
      $('successMsg').append(pre); window.scrollTo(0, 0); return; }
    try {
      await fetch(APPS_SCRIPT_URL, {`, 'test: submit');
  return html.replace("fetch('/api/signup-notify?op=picks'", "(async () => {})('/api/signup-notify?op=picks'");
}

function bookPage(html, b, id, layout) {
  const wingTitle = html.match(/<title>[^<]*<\/title>/)?.[0] || '';
  html = swap(html, wingTitle, `<title>Join BiteBook · ${esc(b.shopWord ? 'Coffee shops' : 'Restaurants')}</title>`, 'title');
  html = html.replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${esc(b.metaDesc)}">`);
  html = html.replace(/<meta property="og:title" content="[^"]*">/, `<meta property="og:title" content="Join BiteBook">`);
  html = html.replace(/<meta property="og:description" content="[^"]*">/, `<meta property="og:description" content="${esc(b.ogDesc)}">`);
  html = html.replace(/<meta property="og:url" content="[^"]*">/, `<meta property="og:url" content="${WWW}${b.path}">`);
  html = html.replace(/<meta property="og:image:alt" content="[^"]*">/, `<meta property="og:image:alt" content="Join BiteBook, free for ${b.shopWord ? 'coffee shops' : 'restaurants'}">`);
  // The wing preview images don't fit these books; use the plain BiteBook image until each book has its own
  html = html.replaceAll(`${WWW}/brand/og-join-wings.png`, `${WWW}/brand/og-join-${b.path.endsWith('coffee') ? 'coffee' : 'monthly'}.png`);

  html = html.replace(/<h1 class="display">[^<]*<\/h1>\s*<p>[^<]*<\/p>/, () =>
    `<h1 class="display">${esc(b.title)}</h1>\n    <p>${esc(b.intro)}</p>`);
  html = swap(html, '<p class="foot-note">BiteBook · Wing Month · Dec 15 – Jan 15</p>', `<p class="foot-note">${esc(b.foot)}</p>`, 'footer');
  html = swap(html, "event: 'Wing Month — December 2026 (spot reserved)'", `event: ${JSON.stringify(b.sheetEvent)}`, 'sheet event');

  // Deal builder: tap a ready-made deal, set the limits, add a big spender bonus (deal-tiles.js). A deal is required.
  html = cut(html, '<dialog class="deal" id="dealDialog"', '</body>', builder(id, layout), 'deal builder');
  html = cut(html, '      <div class="field">\n        <label for="couponDetails">', '    <button type="submit"', `    </fieldset>\n\n${dealCard()}\n    <div class="save-area">\n`, 'deal field');
  html = cut(html, '    <div class="err" id="errMsg">', '  </form>', `    <p class="free">Free to join, and we confirm everything with you first.</p>
    <div class="err" id="errMsg">Please fill in all required fields.</div>
    <p class="hint" style="margin-top:14px">Our team may follow up using the info you enter here, even if you don't finish the form.</p>
    </div>
`, 'save area');
  html = cut(html, "    // No deal yet? Pop up the deal builder once", "    submitBtn.textContent = 'Submitting...';", `    if (!$('couponDetails').value.trim()) {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Join BiteBook →';
      window.bbNeedDeal();
      return;
    }
`, 'deal required');
  if (b.shopWord) {
    html = swap(html, '<legend>Restaurant info</legend>', `<legend>${b.shopWord} info</legend>`, 'legend');
    html = swap(html, '<label for="restaurantName">Restaurant name</label>', `<label for="restaurantName">${b.shopWord} name</label>`, 'name label');
    html = swap(html, 'Start typing and pick your restaurant.', `Start typing and pick your ${b.shopWord.toLowerCase()}.`, 'name hint');
  }
  html = swap(html, 'walk you through the details and help you pick a deal that fits your menu.', 'confirm your deal and go over the details.', 'success text');
  html = html.replaceAll('Save my spot <span>→</span>', 'Join BiteBook <span>→</span>').replaceAll("'Save my spot →'", "'Join BiteBook →'");
  html = swap(html, 'Your spot is saved!', 'Thanks for joining!', 'success title');
  html = swap(html, "Nothing's locked in yet.", "Nothing's final yet.", 'success note');
  // Big spender bonus (Will, Dec 21): optional, for guests who spend $100+ ($50+ for coffee). Saved with the deal text in CouponDetails.
  // Keep the "Big spender perk:" label: signup-notify.js uses it to tell the bonus from the deal.
  html = swap(html, "couponDetails: [$('couponDetails').value, $('bestTime').value ? 'Best time to reach: ' + $('bestTime').value : ''].filter(Boolean).join(' | ')",
    "couponDetails: [$('couponDetails').value, $('bigSpender') && $('bigSpender').value.trim() ? 'Big spender perk: ' + $('bigSpender').value.trim() : '', $('slowDay') && $('slowDay').value ? 'Slow day special: ' + $('slowDay').value : '', $('bestTime').value ? 'Best time to reach: ' + $('bestTime').value : ''].filter(Boolean).join(' | ')",
    'big spender in payload');
  // Pass Holders' Picks (Will, Dec 21): after saving their spot, restaurants pick up to 2 categories they think they'd win
  if (b.picks) {
    html = swap(html, '<a class="btn" href="/" style="max-width:280px;margin:28px auto 0;">Back to homepage <span>→</span></a>\n  </div>',
`<div class="picks" id="picksBox">
      <h3 class="display">Which Pass Holders' Pick do you think you'd win?</h3>
      <p>Pick up to 2. Pass holders vote after they visit.</p>
      <div class="pick-grid">${b.picks.map((c) => `<button type="button" class="pick" aria-pressed="false">${esc(c)}</button>`).join('')}</div>
      <button type="button" class="btn" id="picksSave" style="max-width:280px;margin:18px auto 0;" disabled>Send my picks <span>→</span></button>
      <p class="picks-done" id="picksDone" hidden>Got it, thanks!</p>
    </div>
    <a class="btn" href="/" style="max-width:280px;margin:28px auto 0;">Back to homepage <span>→</span></a>
  </div>`, 'picks box');
    html = html.replace('</style>', () => `  .picks{margin:34px auto 0;max-width:520px;padding:22px 18px;border:2.5px solid var(--ink);border-radius:16px;background:#fff}
  .picks h3{font-size:1.25rem;font-weight:800;margin:0 0 6px}.picks p{margin:0 0 12px}
  .pick-grid{display:flex;flex-wrap:wrap;gap:8px;justify-content:center}
  .pick{border:2px solid var(--ink);border-radius:999px;background:#fff;padding:9px 14px;font:600 .95rem Inter,sans-serif;cursor:pointer}
  .pick[aria-pressed="true"]{background:var(--ink);color:#f8efdd}
  .picks-done{font-weight:700;color:var(--teal)}
</style>`);
    html = html.replace('</body>', () => `<script>
(function () {
  var box = document.getElementById('picksBox'); if (!box) return;
  var btns = box.querySelectorAll('.pick'), save = document.getElementById('picksSave');
  function chosen() { return Array.prototype.filter.call(btns, function (b) { return b.getAttribute('aria-pressed') === 'true'; }); }
  Array.prototype.forEach.call(btns, function (b) {
    b.addEventListener('click', function () {
      var on = b.getAttribute('aria-pressed') === 'true';
      if (!on && chosen().length >= 2) return;
      b.setAttribute('aria-pressed', on ? 'false' : 'true');
      save.disabled = chosen().length === 0;
    });
  });
  save.addEventListener('click', function () {
    var picks = chosen().map(function (b) { return b.textContent; });
    save.disabled = true;
    fetch('/api/signup-notify?op=picks', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ restaurantName: (document.getElementById('restaurantName') || {}).value || '', location: (document.getElementById('location') || {}).value || '',
        email: (document.getElementById('p_email') || {}).value || '', event: ${JSON.stringify(b.name)}, picks: picks }) }).catch(function () {});
    save.hidden = true; document.getElementById('picksDone').hidden = false;
  });
})();
</script>
</body>`);
  }
  html = html.replace('</style>', () => `${TILE_CSS}</style>`);
  return html;
}

export default function reserve(req, res) {
  let html = page();
  const eventId = String(req.query.event || '').toLowerCase();
  const book = Object.hasOwn(BOOKS, eventId) ? BOOKS[eventId] : null;
  if (book) html = bookPage(html, book, eventId, req.query.slow === 'a' ? 'a' : 'b');
  if (process.env.VERCEL_ENV !== 'production') html = testMode(html);
  const raw = String(req.query.city || '');
  const id = raw.toLowerCase().trim();
  if (CITIES[id]) {
    const name = CITIES[id];
    if (book) {
      html = html.replace(`content="${WWW}${book.path}"`, `content="${WWW}${book.path}?city=${encodeURIComponent(name)}"`);
    } else {
      html = html
        .replaceAll(`${WWW}/brand/og-join-wings.png`, `${WWW}/brand/og-join-wings-${id}.png`)
        .replace('content="Save Your Spot · Wing Month · BiteBook"', `content="Save Your Spot · Wing Month · ${name} · BiteBook"`)
        .replace(`content="${WWW}/reserve"`, `content="${WWW}/reserve?city=${encodeURIComponent(name)}"`);
    }
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=86400');
  res.status(200).send(html);
}
