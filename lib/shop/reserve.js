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
    intro: "February 1 through 28. Locals buy a BiteBook coupon book and use it to try restaurants near them. You offer one deal on anything on your menu, and we handle all the promotion. It's free for restaurants, takes 30 seconds, and there's no commitment. Someone from our team will reach out to go over the details.",
    metaDesc: "Save your restaurant's spot in BiteBook for February 2027. Free for restaurants.",
    ogDesc: 'Free for restaurants. One deal on anything on your menu. February 1–28, 2027. Takes 30 seconds.',
    foot: 'BiteBook · Lunch & Later · February 1 – 28',
    dealLabel: 'Your deal',
    dealPlaceholder: "e.g. Buy 1 entrée, get 1 free. Dine-in only. Not sure yet? Leave this blank and we'll figure it out together.",
    builderTitle: 'Build your deal',
    builderSub: "Any deal on anything on your menu works. Pick what fits your menu and margins, and we'll fine-tune it together when we talk.",
    askSub: "Before we save your spot: want to pick a deal? It takes 10 seconds, and nothing's locked in. Not sure yet? Skip it and we'll figure it out together.",
    item: 'entrée', itemHint: 'e.g. entrée, burger, pizza, appetizer',
    withItem: ['an entrée', 'an appetizer', 'any food item', '2 drinks', 'a drink'],
    comboItem: ['a drink', 'a draft beer', 'a side', 'a dessert'],
    otherEx: 'e.g. Free dessert with any two entrées',
  },
  coffee: {
    name: 'Espresso Yourself',
    path: '/reserve/coffee',
    sheetEvent: 'Espresso Yourself (coffee) — February 2027 (spot reserved)',
    title: 'Save your spot in Espresso Yourself',
    intro: "February 1 through 28. Coffee lovers buy a coupon book full of deals at local coffee shops, then come try yours. You offer one deal, and we handle all the promotion. It's free for coffee shops, takes 30 seconds, and there's no commitment. Someone from our team will reach out to go over the details.",
    metaDesc: "Save your coffee shop's spot in Espresso Yourself, BiteBook's coffee coupon book for February 2027. Free for coffee shops.",
    ogDesc: 'Free for coffee shops. One deal, and we handle the promotion. February 1–28, 2027. Takes 30 seconds.',
    foot: 'BiteBook · Espresso Yourself · February 1 – 28',
    dealLabel: 'Your coffee deal',
    dealPlaceholder: "e.g. 1 free small or medium drip coffee. Not sure yet? Leave this blank and we'll figure it out together.",
    builderTitle: 'Build your coffee deal',
    builderSub: "Any deal works. Pick what fits your menu and margins, and we'll fine-tune it together when we talk.",
    askSub: "Before we save your spot: want to pick a coffee deal? It takes 10 seconds, and nothing's locked in. Not sure yet? Skip it and we'll figure it out together.",
    dineIn: false, shopWord: 'Coffee shop', freeCoffee: true,
    item: 'drip coffee', itemHint: 'e.g. drip coffee, latte, cold brew, any drink',
    withItem: ['a pastry', 'a breakfast item', 'any food item', 'any drink'], comboPrice: 6,
    comboItem: ['a pastry', 'a muffin', 'a breakfast sandwich', 'a cookie'],
    otherEx: 'e.g. Free size upgrade on any drink',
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
  html = html.replaceAll(`${WWW}/brand/og-reserve.png`, `${WWW}/brand/og-passport.png`);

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
${b.freeCoffee ? `      <label class="deal-type"><input type="radio" name="dtype" value="free" checked><b>One free coffee</b>
        <span class="ex">The most popular. e.g. 1 free small or medium drip coffee.</span>
        <span class="deal-opts">1 free <select id="frSize"><option>small or medium</option><option>small</option><option>medium</option><option>any size</option></select> <span class="it">${esc(b.item)}</span></span>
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
      <label class="deal-type"><input type="radio" name="dtype" value="off"><b>Money off</b>
        <span class="ex">e.g. $5 off any order of $20 or more.</span>
        <span class="deal-opts"><select id="offKind"><option value="$">$</option><option value="%">%</option></select><input class="num" id="offAmt" type="number" min="1" step="1" value="5" inputmode="numeric" aria-label="Amount off"> off any order<select id="offMin"><option value="">(no minimum)</option><option value="10">of $10 or more</option><option value="20" selected>of $20 or more</option><option value="30">of $30 or more</option></select></span>
      </label>
      <label class="deal-type"><input type="radio" name="dtype" value="other"><b>Something else</b>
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
      d = (k === '$' ? '$' + a : a + '%') + ' off any order' + ($('offMin').value ? ' of $' + $('offMin').value + ' or more' : '') + '.';
    } else d = ($('otherText').value || '').trim();`);
  } else console.error('reserve: deal builder code not found');
  html = swap(html, `"Before we save your spot: want to pick a wing deal? It takes 10 seconds, and nothing's locked in. Not sure yet? Skip it and we'll figure it out together."`,
    JSON.stringify(b.askSub), 'ask on submit');
  if (b.shopWord) {
    html = swap(html, '<legend>Restaurant info</legend>', `<legend>${b.shopWord} info</legend>`, 'legend');
    html = swap(html, '<label for="restaurantName">Restaurant name</label>', `<label for="restaurantName">${b.shopWord} name</label>`, 'name label');
    html = swap(html, 'Start typing and pick your restaurant.', `Start typing and pick your ${b.shopWord.toLowerCase()}.`, 'name hint');
  }
  // Small style for the item box
  html = html.replace('</style>', () => '  .deal-itembox{margin:0 0 4px}.deal-itembox label{display:block;margin-bottom:6px}.deal-itembox .ex{font-size:.85rem;color:var(--ink-soft);font-weight:400}\n</style>');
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
        .replaceAll(`${WWW}/brand/og-reserve.png`, `${WWW}/brand/og-reserve-${id}.png`)
        .replace('content="Save Your Spot · Wing Month · BiteBook"', `content="Save Your Spot · Wing Month · ${name} · BiteBook"`)
        .replace(`content="${WWW}/reserve"`, `content="${WWW}/reserve?city=${encodeURIComponent(name)}"`);
    }
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=86400');
  res.status(200).send(html);
}
