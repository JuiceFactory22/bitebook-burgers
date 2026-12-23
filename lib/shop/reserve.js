// The restaurant "Save your spot" page.
//   /reserve                 -> Wing Month (unchanged)
//   /reserve/monthly         -> the all-menu BiteBook (any menu item; the standard book every month from Feb 2027)
//   /reserve/coffee          -> the February 2027 coffee book, Espresso Yourself
//   ?city=Nashville          -> pre-picks the city on any of them
// The page itself lives in /reserve-page.html (the Wing Month version). For the other books, the wing wording and
// the wing deal builder are swapped out here, so the Wing Month page stays exactly as it is.
// Each book writes its own Event value to the BiteBook Backend sheet (Restaurants tab), so sign-ups stay apart.
import { readFileSync } from 'node:fs';

const WWW = 'https://www.getbitebook.com';
const CITIES = { denver: 'Denver', nashville: 'Nashville', phoenix: 'Phoenix' };

// Wording for each non-wing book. To rename the coffee book, change `name` (and `sheetEvent` if you want the sheet to
// show the new name for new sign-ups; older rows keep the old text).
const BOOKS = {
  monthly: {
    name: 'BiteBook',
    path: '/reserve/monthly',
    sheetEvent: 'Lunch & Later — February 2027 (spot reserved)',
    title: 'Join BiteBook for February',
    intro: "February 1 through 28. Locals buy a BiteBook pass and use it to try restaurants near them. You offer one VIP perk for pass holders, on anything on your menu, and we handle all the promotion. It's free for restaurants, takes 30 seconds, and there's no commitment. Someone from our team will reach out to go over the details.",
    metaDesc: "Save your restaurant's spot in BiteBook for February 2027. Free for restaurants.",
    ogDesc: 'Free for restaurants. One VIP perk on anything on your menu. February 1–28, 2027. Takes 30 seconds.',
    foot: 'BiteBook · Lunch & Later · February 1 – 28',
    dealLabel: 'Your VIP perk',
    dealPlaceholder: "e.g. Buy 1 entrée, get 1 free. Dine-in only. Not sure yet? Leave this blank and we'll figure it out together.",
    builderTitle: 'Build your VIP perk',
    builderSub: "Any deal on anything on your menu works. Pick what fits your menu and margins, and we'll fine-tune it together when we talk.",
    askSub: "Before we save your spot: want to pick a perk? It takes 10 seconds, and nothing's locked in. Not sure yet? Skip it and we'll figure it out together.",
    item: 'entrée', itemHint: 'e.g. entrée, burger, pizza, appetizer',
    withItem: ['an entrée', 'an appetizer', 'any food item', '2 drinks', 'a drink'],
    comboItem: ['a drink', 'a draft beer', 'a side', 'a dessert'],
    otherEx: 'e.g. Free dessert with any two entrées',
    // Pass Holders' Picks categories (Will, Dec 21). Same list as lib/rate.js PICKS.lunch
    picks: ['Best Hang', 'Best Date Night', 'Best Patio', 'Best Vibe', 'Best Drinks', 'Best Signature Dish', 'Best Group Spot', 'Best Hidden Gem', 'Best Service', 'Best Late Night'],
  },
  coffee: {
    name: 'Espresso Yourself',
    path: '/reserve/coffee',
    sheetEvent: 'Espresso Yourself (coffee) — February 2027 (spot reserved)',
    title: 'Save your spot in Espresso Yourself',
    intro: "February 1 through 28. Coffee lovers buy a BiteBook pass with VIP perks at local coffee shops, then come try yours. You offer one VIP perk (we suggest a free small coffee), and we handle all the promotion. It's free for coffee shops, takes 30 seconds, and there's no commitment. Someone from our team will reach out to go over the details.",
    metaDesc: "Save your coffee shop's spot in Espresso Yourself, BiteBook's coffee month, February 2027. Free for coffee shops.",
    ogDesc: 'Free for coffee shops. One VIP perk, and we handle the promotion. February 1–28, 2027. Takes 30 seconds.',
    foot: 'BiteBook · Espresso Yourself · February 1 – 28',
    dealLabel: 'Your VIP perk',
    dealPlaceholder: "We suggest: 1 free small drip coffee. Not sure yet? Leave this blank and we'll figure it out together.",
    builderTitle: 'Build your VIP perk',
    builderSub: "We suggest one free small coffee. It's an easy reason for someone new to stop in. If that doesn't fit your shop, pick another one below.",
    askSub: "Before we save your spot: want to pick a perk? We suggest one free small coffee. It takes 10 seconds, and nothing's locked in. Not sure yet? Skip it and we'll figure it out together.",
    dineIn: false, shopWord: 'Coffee shop', freeCoffee: true,
    item: 'drip coffee', itemHint: 'e.g. drip coffee, latte, cold brew, any drink',
    withItem: ['a pastry', 'a breakfast item', 'any food item', 'any drink'], comboPrice: 6,
    comboItem: ['a pastry', 'a muffin', 'a breakfast sandwich', 'a cookie'],
    otherEx: 'e.g. Free cookie with any drink',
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
const opts = (list) => list.map((x) => `<option>${esc(x)}</option>`).join('');

// Swap one exact piece of the page. If the Wing Month page changes and a piece is no longer there, log it
// (so a wing word never slips through unnoticed) and carry on.
function swap(html, from, to, label) {
  if (!html.includes(from)) { console.error(`reserve: wording not found (${label})`); return html; }
  return html.split(from).join(to);
}

function bookPage(html, b) {
  const wingTitle = html.match(/<title>[^<]*<\/title>/)?.[0] || '';
  html = swap(html, wingTitle, `<title>Save Your Spot · ${esc(b.name)} · February · BiteBook</title>`, 'title');
  html = html.replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${esc(b.metaDesc)}">`);
  html = html.replace(/<meta property="og:title" content="[^"]*">/, `<meta property="og:title" content="Save Your Spot · ${esc(b.name)} · BiteBook">`);
  html = html.replace(/<meta property="og:description" content="[^"]*">/, `<meta property="og:description" content="${esc(b.ogDesc)}">`);
  html = html.replace(/<meta property="og:url" content="[^"]*">/, `<meta property="og:url" content="${WWW}${b.path}">`);
  html = html.replace(/<meta property="og:image:alt" content="[^"]*">/, `<meta property="og:image:alt" content="Save your spot in ${esc(b.name)}">`);
  // The wing preview images don't fit these books; use the plain BiteBook image until each book has its own
  html = html.replaceAll(`${WWW}/brand/og-join-wings.png`, `${WWW}/brand/og-join-${b.path.endsWith('coffee') ? 'coffee' : 'monthly'}.png`);

  html = html.replace(/<h1 class="display">[^<]*<\/h1>\s*<p>[^<]*<\/p>/, () =>
    `<h1 class="display">${esc(b.title)}</h1>\n    <p>${esc(b.intro)}</p>`);
  html = swap(html, '<p class="foot-note">BiteBook · Wing Month · Dec 15 – Jan 15</p>', `<p class="foot-note">${esc(b.foot)}</p>`, 'footer');
  html = swap(html, 'Your wing deal <span class="opt">(optional)</span>', `${esc(b.dealLabel)} <span class="opt">(optional)</span>`, 'deal label');
  html = html.replace(/(<textarea id="couponDetails" name="couponDetails" placeholder=")[^"]*(")/, `$1${esc(b.dealPlaceholder)}$2`);
  html = swap(html, "event: 'Wing Month — December 2026 (spot reserved)'", `event: ${JSON.stringify(b.sheetEvent)}`, 'sheet event');

  // Deal builder: same look and steps, but built around any menu item instead of wings
  html = swap(html, '<h2 class="display" id="dealTitle">Build your wing deal</h2>', `<h2 class="display" id="dealTitle">${esc(b.builderTitle)}</h2>`, 'builder title');
  html = html.replace(/<p class="deal-sub">[^<]*<\/p>/, `<p class="deal-sub">${esc(b.builderSub)}</p>`);
  html = html.replace(/<div class="deal-types" role="radiogroup" aria-label="Deal type">[\s\S]*?\n    <\/div>\n/, () =>
`<div class="deal-itembox">
      <label for="dItem"><b>What's the deal on?</b> <span class="ex">${esc(b.itemHint)}</span></label>
      <input id="dItem" type="text" value="${esc(b.item)}">
    </div>
    <div class="deal-types" role="radiogroup" aria-label="Deal type">
${b.freeCoffee ? `      <label class="deal-type"><input type="radio" name="dtype" value="free" checked><b>One free coffee</b> <span class="deal-rec">We suggest this</span>
        <span class="ex">e.g. 1 free small drip coffee.</span>
        <span class="deal-opts">1 free <select id="frSize"><option>small</option><option>small or medium</option><option>medium</option><option>any size</option></select> <span class="it">${esc(b.item)}</span></span>
      </label>
` : ''}      <label class="deal-type"><input type="radio" name="dtype" value="bogo"${b.freeCoffee ? '' : ' checked'}><b>Buy one, get one free</b>
        <span class="ex">${b.freeCoffee ? '' : 'The most popular. '}e.g. Buy 1 ${esc(b.item)}, get 1 free.</span>
      </label>
      <label class="deal-type"><input type="radio" name="dtype" value="withbuy"><b>Free with a purchase</b>
        <span class="ex">e.g. A free ${esc(b.item)} with the purchase of ${esc(b.withItem[0])}.</span>
        <span class="deal-opts">Free <span class="it">${esc(b.item)}</span> with the purchase of <select id="wbItem">${opts(b.withItem)}</select></span>
      </label>
      <label class="deal-type"><input type="radio" name="dtype" value="combo"><b>Combo price</b>
        <span class="ex">e.g. A ${esc(b.item)} + ${esc(b.comboItem[0])} for $${b.comboPrice || 10}.</span>
        <span class="deal-opts"><span class="it">${esc(b.item)}</span> + <select id="coItem">${opts(b.comboItem)}</select> for $<input class="num" id="coPrice" type="number" min="1" step="0.5" value="${b.comboPrice || 10}" inputmode="decimal" aria-label="Combo price"></span>
      </label>
${b.freeCoffee ? `      <label class="deal-type"><input type="radio" name="dtype" value="off"><b>Money off</b>
        <span class="ex">e.g. $2 off any drink.</span>
        <span class="deal-opts"><select id="offKind"><option value="$">$</option><option value="%">%</option></select><input class="num" id="offAmt" type="number" min="1" step="0.5" value="2" inputmode="decimal" aria-label="Amount off"> off any <select id="offOn"><option>drink</option><option>order</option></select></span>
      </label>
` : `      <label class="deal-type"><input type="radio" name="dtype" value="off"><b>Money off</b>
        <span class="ex">e.g. $5 off any order of $20 or more.</span>
        <span class="deal-opts"><select id="offKind"><option value="$">$</option><option value="%">%</option></select><input class="num" id="offAmt" type="number" min="1" step="1" value="5" inputmode="numeric" aria-label="Amount off"> off any order<select id="offMin"><option value="">(no minimum)</option><option value="10">of $10 or more</option><option value="20" selected>of $20 or more</option><option value="30">of $30 or more</option></select></span>
      </label>
`}      <label class="deal-type"><input type="radio" name="dtype" value="other"><b>Something else</b>
        <span class="ex">Describe your own idea.</span>
        <span class="deal-opts"><input class="wide" id="otherText" type="text" placeholder="${esc(b.otherEx)}" aria-label="Your deal idea"></span>
      </label>
    </div>
`);
  html = swap(html, '<label><input type="checkbox" id="fpFlavor"> Premium flavors / sauces extra</label>',
    '<label><input type="checkbox" id="fpFlavor"> Add-ons extra</label>', 'fine print');
  html = swap(html, "if ($('fpFlavor').checked) fine.push('Premium flavors and sauces extra.');",
    "if ($('fpFlavor').checked) fine.push('Add-ons extra.');", 'fine print text');

  // Wording the builder writes into the deal box
  const wingBuild = html.match(/    if \(t === 'bogo'\) d = [\s\S]*?\} else d = \(\$\('otherText'\)\.value \|\| ''\)\.trim\(\);/)?.[0];
  if (wingBuild) {
    html = html.replace(wingBuild, () =>
`    var it = ($('dItem').value || '').trim() || ${JSON.stringify(b.item)};
    var its = document.querySelectorAll('#dealForm .it'); for (var i = 0; i < its.length; i++) its[i].textContent = it;
    var a1 = /^[aeiou]/i.test(it) ? 'an ' : 'a ';
    if (t === 'free') d = '1 free ' + $('frSize').value + ' ' + it + '.';
    else if (t === 'bogo') d = 'Buy 1 ' + it + ', get 1 free.';
    else if (t === 'withbuy') d = 'Free ' + it + ' with the purchase of ' + $('wbItem').value + '.';
    else if (t === 'combo') d = a1.charAt(0).toUpperCase() + a1.slice(1) + it + ' + ' + $('coItem').value + ' for $' + ($('coPrice').value || '?') + '.';
    else if (t === 'off') {
      var k = $('offKind').value, a = $('offAmt').value || '?';
      d = (k === '$' ? '$' + a : a + '%') + ' off any ' + ($('offOn') ? $('offOn').value : 'order') + ($('offMin') && $('offMin').value ? ' of $' + $('offMin').value + ' or more' : '') + '.';
    } else d = ($('otherText').value || '').trim();`);
  } else console.error('reserve: deal builder code not found');
  html = swap(html, `"Before we save your spot: want to pick a wing deal? It takes 10 seconds, and nothing's locked in. Not sure yet? Skip it and we'll figure it out together."`,
    JSON.stringify(b.askSub), 'ask on submit');
  if (b.shopWord) {
    html = swap(html, '<legend>Restaurant info</legend>', `<legend>${b.shopWord} info</legend>`, 'legend');
    html = swap(html, '<label for="restaurantName">Restaurant name</label>', `<label for="restaurantName">${b.shopWord} name</label>`, 'name label');
    html = swap(html, 'Start typing and pick your restaurant.', `Start typing and pick your ${b.shopWord.toLowerCase()}.`, 'name hint');
  }
  html = swap(html, 'Help me build my deal <span aria-hidden="true">→</span>', 'Help me build my perk <span aria-hidden="true">→</span>', 'builder button');
  html = swap(html, 'help you pick a deal that fits your menu.', 'help you pick a perk that fits your menu.', 'success text');
  // Big spender perk (Will, Dec 21): optional, for guests who spend $100+. Saved with the deal text in CouponDetails.
  html = swap(html, '</textarea>\n      </div>\n    </fieldset>', `</textarea>
      </div>
      <div class="field">
        <label for="bigSpender">Big spender perk <span class="opt">(optional)</span></label>
        <input type="text" id="bigSpender" name="bigSpender" placeholder="e.g. Free dessert and a round for the table">
        <p class="hint">Something nice for guests who spend $100 or more.</p>
      </div>
    </fieldset>`, 'big spender field');
  html = swap(html, "couponDetails: [$('couponDetails').value, $('bestTime').value ? 'Best time to reach: ' + $('bestTime').value : ''].filter(Boolean).join(' | ')",
    "couponDetails: [$('couponDetails').value, $('bigSpender') && $('bigSpender').value.trim() ? 'Big spender perk: ' + $('bigSpender').value.trim() : '', $('bestTime').value ? 'Best time to reach: ' + $('bestTime').value : ''].filter(Boolean).join(' | ')",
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
  // Small style for the item box
  html = html.replace('</style>', () => '  .deal-rec{display:inline-block;margin-left:6px;padding:2px 9px;border-radius:999px;background:var(--tomato);color:#fff;font-size:.75rem;font-weight:700}.deal-itembox{margin:0 0 4px}.deal-itembox label{display:block;margin-bottom:6px}.deal-itembox .ex{font-size:.85rem;color:var(--ink-soft);font-weight:400}\n</style>');
  // Coffee is mostly to-go: don't tick dine-in only by default
  if (b.dineIn === false) html = html.replace('<input type="checkbox" id="fpDine" checked>', '<input type="checkbox" id="fpDine">');
  return html;
}

export default function reserve(req, res) {
  let html = page();
  const book = BOOKS[String(req.query.event || '').toLowerCase()];
  if (book) html = bookPage(html, book);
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
