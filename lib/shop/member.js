// Membership version of the event pages (Will, Dec 21, 7:33 PM: "$20 with the subscription language, first month
// discount", PREVIEW ONLY). $1 for the first month, then $20 a month. Shown only when memberPreview() is true, so the
// live site keeps its current pages. Joining isn't connected to Stripe yet: the button says so.
import { esc } from '../html.js';
import { SUPPORT_EMAIL } from '../config.js';

export const memberPreview = () => process.env.VERCEL_ENV !== 'production';
// Will, Dec 21, 7:52 PM: buy the pass or subscribe; subscribing is the lower price.
// Will, Dec 21, 9:14 PM: Espresso Yourself is sold separately; subscribe to one February event and add the other at a
// big saving. The $10 add-on price is a PLACEHOLDER until Will picks it.
export const MEMBER = { first: '$1', monthly: '$20', addOn: '$10' };
// One-event pass prices. Espresso Yourself $19.99 (Will, Dec 21, 9:21 PM); the others $30.
const PASS = { wings: '$30', lunch: '$30', coffee: '$19.99' };
const usd = (s) => Number(s.replace('$', ''));

// Espresso Yourself has no checkout page yet, so it lives here only (not in config.js EVENTS)
export const ESPRESSO = {
  id: 'coffee', name: 'Espresso Yourself', slug: 'espresso-yourself', cities: ['denver', 'nashville', 'phoenix'],
  startDate: '2027-02-01', endDate: '2027-02-28', datesLabel: 'Feb 1 – 28, 2027',
};

const LOOK = {
  wings: { a: 'Wing', b: 'Month', bright: '#ff7a55', accent: '#e0442a', on: '#fff8ea', line: 'The city’s wing spots, one month, VIP at every one.', spot: 'spots' },
  lunch: { a: 'Lunch', b: '& Later', accent: '#f2ac1d', on: '#1c140f', line: 'Lunch, dinner, whatever comes after. VIP at local spots all February.', spot: 'spots' },
  coffee: { a: 'Espresso', b: 'Yourself', accent: '#2fa396', on: '#1c140f', line: 'A month of local coffee shops. VIP at every counter.', spot: 'coffee shops' },
};
const EVENTS_LINE = [
  { id: 'wings', name: 'Wing Month', dates: 'Dec 15 – Jan 15', slug: 'wings' },
  { id: 'lunch', name: 'Lunch & Later', dates: 'Feb 1 – 28', slug: 'lunch-and-later' },
  { id: 'coffee', name: 'Espresso Yourself', dates: 'Feb 1 – 28', slug: 'espresso-yourself' },
];

// proof = the city's Wing Month spots, shown on the February pages until their own lineup is big enough
export function memberPage({ ev, city, spots = [], cards = [], proof = [], shell, today }) {
  const L = LOOK[ev.id];
  const { first, monthly, addOn } = MEMBER;
  const pass = PASS[ev.id];
  const other = ev.id === 'lunch' ? EVENTS_LINE[2] : ev.id === 'coffee' ? EVENTS_LINE[1] : null; // bundle partner
  const otherPass = other ? PASS[other.id] : '';
  const saves = other ? `$${(usd(otherPass) - usd(addOn)).toFixed(2).replace('.00', '')}` : '';
  const bundle = `$${usd(first) + usd(addOn)}`;
  const own = spots.length >= 12 || !proof.length;
  const shown = (own ? spots : proof).slice().sort((a, b) => a.name.localeCompare(b.name));
  const pins = shown.filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng));
  // Will, Dec 21, 7:50 PM: the $1 covers the event they join from, whatever day they join. The first full-price
  // charge is the 1st of the month after that event ends. BUILD NOTE: Stripe needs trial_end / billing anchor = nextBill.
  const terms = `Buy the pass for ${pass}, or subscribe: ${first} for ${ev.name}, then ${monthly} a month.`;
  const [ey, em] = ev.endDate.split('-').map(Number);
  const nextBill = new Date(Date.UTC(ey, em, 1)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
  const dates = String(ev.datesLabel).replace(/,\s*\d{4}/g, '');
  const n = spots.length;
  const mail = `<a href="mailto:${esc(SUPPORT_EMAIL)}">${esc(SUPPORT_EMAIL)}</a>`;
  const go = (label) => `<a class="m-btn" href="#buy">${label}</a>`;
  const row = (r) => `<li data-q="${esc(`${r.name} ${r.area || ''}`.toLowerCase())}"><b>${esc(r.name)}</b>${r.area ? `<i>${esc(r.area)}</i>` : ''}${own ? `<span>${esc(r.deal || 'Perk being finalized')}</span>` : ''}</li>`;

  const faq = [
    ['What’s the difference?', `The pass is ${pass}, one time, for ${esc(ev.name)} only. Subscribing gets you ${esc(ev.name)} for ${first}, then the new event each month for ${monthly} a month.${other ? ` Subscribers can also add ${esc(other.name)} for ${addOn}. On its own it’s ${otherPass}.` : ''}`],
    ['When am I charged if I subscribe?', `${first} today${other ? `, plus ${addOn} if you add ${esc(other.name)}` : ''}. That covers all of ${esc(ev.name)}, no matter what day you join. Your first ${monthly} charge is ${nextBill}, then ${monthly} each month until you cancel.`],
    ['Can I cancel?', 'Yes, anytime. You keep your perks through the end of the month you paid for.'],
    ['How do I use a perk?', 'Open your pass on your phone and show it to the staff. Each perk works once per event and comes with a purchase.'],
    ['Can my whole table use one pass?', 'Many perks are one per group. Each perk tells you its rule before you go.'],
    ['How do I reach you?', `Email ${mail}${city.instagram ? ` or DM <a href="https://www.instagram.com/${esc(city.instagram)}/" target="_blank" rel="noopener">@${esc(city.instagram)}</a>` : ''}.`],
  ];

  const css = `<style>
  body.member{background:#f8efdd}
  .member .m-hero{--ac:${L.bright || L.accent};background:#1c140f;color:#f8efdd}
  .m-hero .in{max-width:1140px;margin:0 auto;padding:44px 24px 52px;display:grid;grid-template-columns:1fr 1fr;gap:48px;align-items:center}
  .m-hero .m-btn{display:inline-block;width:auto;margin-top:26px;padding:16px 34px}
  .m-map{height:430px;border-radius:18px;background:#e9dfc8;overflow:hidden;z-index:0}
  .m-map .leaflet-tile-pane{filter:grayscale(1) sepia(.5) saturate(1.25) brightness(1.04) contrast(.9)}
  .m-cap{margin-top:12px;font-size:1rem;color:#eadfc9}.m-cap a{color:inherit}
  .m-date{font-weight:600;font-size:1rem;color:var(--ac);margin-bottom:14px}
  .m-hero h1{font-size:clamp(3.5rem,10.5vw,7.4rem);line-height:.86;letter-spacing:-.045em}
  .m-hero h1 span{display:block}.m-hero h1 span+span{color:var(--ac)}
  .m-line{font-size:1.2rem;line-height:1.5;max-width:32ch;margin-top:22px;color:#eadfc9}
  .m-buy{display:grid;grid-template-columns:1fr 1fr;gap:56px;align-items:start}
  .m-join{background:#fffaf0;color:#1c140f;border-radius:20px;padding:26px 24px 22px}
  .member .m-join h2{text-align:left!important;font-size:1.35rem;margin:0 0 14px;letter-spacing:-.01em}
  .m-opts{display:grid;gap:10px;margin-bottom:16px}
  .m-opt{display:grid;grid-template-columns:22px 1fr auto;column-gap:12px;align-items:center;border:2px solid rgba(28,20,15,.22);border-radius:14px;padding:15px 16px;cursor:pointer}
  .m-opt:has(input:checked){border-color:#1c140f;background:#f8efdd;box-shadow:inset 0 0 0 1px #1c140f}
  .m-opt input{width:20px;height:20px;accent-color:#e0442a;margin:0}
  .m-opt:focus-within{outline:3px solid #127e73;outline-offset:2px}
  .m-opt i{font-style:normal;font-size:.93rem;color:#3a2c22;display:block}.m-opt .t b{font:700 1.2rem/1.2 'Bricolage Grotesque',sans-serif}
  .m-opt .p{text-align:right;font-size:.9rem;color:#3a2c22}.m-opt .p b{display:block;font:800 1.9rem/1 'Bricolage Grotesque',sans-serif;letter-spacing:-.03em;color:#1c140f}
  .m-opt em{grid-column:1/-1;font-style:normal;font-size:.97rem;line-height:1.4;margin-top:11px;padding-top:11px;border-top:1.5px solid rgba(28,20,15,.16)}
  .m-add{display:grid;grid-template-columns:22px 1fr auto;column-gap:12px;align-items:center;border:2px dashed rgba(28,20,15,.35);border-radius:14px;padding:14px 16px;margin-bottom:16px;cursor:pointer}
  .m-add:has(input:checked){border:2px solid #127e73;background:#e3f0ea}.m-add input{width:20px;height:20px;accent-color:#127e73;margin:0}.m-add:focus-within{outline:3px solid #127e73;outline-offset:2px}
  .m-add b{display:block;font:700 1.08rem/1.25 'Bricolage Grotesque',sans-serif}.m-add i{font-style:normal;font-size:.93rem;color:#3a2c22}.m-add .p b{font:800 1.5rem/1 'Bricolage Grotesque',sans-serif}
  .m-add[hidden]{display:none}
  .m-tot{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:12px;font-size:1.05rem}.m-tot b{font:800 1.6rem/1 'Bricolage Grotesque',sans-serif}
  .m-find{width:100%;max-width:460px;font:500 1.08rem 'Inter',sans-serif;padding:15px 16px;border:2px solid #1c140f;border-radius:12px;background:#fffaf0;color:#1c140f;margin-bottom:12px}.m-find:focus-visible{outline:3px solid #127e73;outline-offset:2px}
  .m-list{list-style:none;columns:2;column-gap:52px}.m-list li{break-inside:avoid;padding:12px 0;border-bottom:1.5px solid rgba(28,20,15,.14)}.m-list li[hidden]{display:none}
  .m-list i{font-style:normal;color:#5f5044;font-size:.93rem;margin-left:8px}.m-list span{display:block;color:#3a2c22}
  .m-more{background:none;border:0;padding:14px 0;font:700 1.08rem 'Bricolage Grotesque',sans-serif;color:#1c140f;text-decoration:underline;text-underline-offset:4px;cursor:pointer}
  .m-sub{max-width:58ch;margin:-10px 0 22px;color:#3a2c22;font-size:1.08rem}
  .m-why{display:grid;grid-template-columns:1.1fr .9fr;gap:52px;align-items:start}.m-why p{font-size:1.15rem;line-height:1.6;max-width:50ch}.m-why p+p{margin-top:14px}
  .m-why ul{list-style:none;border-top:2px solid #1c140f}.m-why li{padding:15px 0;border-bottom:1.5px solid rgba(28,20,15,.18);font:700 1.15rem/1.3 'Bricolage Grotesque',sans-serif}
  .m-gets small{display:inline-block;font:600 .85rem 'Inter',sans-serif;color:#0e655d;margin-top:7px}
  .m-btn{display:block;text-decoration:none;width:100%;border:0;border-radius:12px;background:#e0442a;color:#fff;font:700 1.2rem 'Bricolage Grotesque',sans-serif;padding:17px 20px;cursor:pointer;text-align:center}
  .m-btn:hover{background:#c63a22}.m-btn:focus-visible{outline:3px solid #127e73;outline-offset:3px}
  .m-note{font-size:.92rem;color:#3a2c22;margin-top:11px;text-align:center}
  .m-prev{margin-top:12px;background:#f1e4c9;border-radius:10px;padding:11px 14px;font-size:.95rem}
  .member main{padding:0}
  .m-sec{max-width:1140px;margin:0 auto;padding:64px 24px 0}
  .member .m-sec h2{text-align:left!important;margin-bottom:22px;text-wrap:balance}
  .m-gets{list-style:none;border-top:2px solid #1c140f}
  .m-gets li{padding:20px 0;border-bottom:1.5px solid rgba(28,20,15,.18)}
  .m-gets b{display:block;font:700 1.35rem/1.15 'Bricolage Grotesque',sans-serif;margin-bottom:5px}
  .m-gets span{color:#3a2c22;display:block;max-width:44ch}
  .m-cards{display:grid;grid-template-columns:repeat(3,1fr);gap:18px;list-style:none}
  .m-cards img{display:block;width:100%;height:auto;aspect-ratio:4/3;object-fit:cover;border-radius:14px}
  .m-cards div{padding:11px 2px 0}.m-cards b{display:block;font:700 1.12rem/1.2 'Bricolage Grotesque',sans-serif}.m-cards span{color:#3a2c22;font-size:.97rem}
  .m-soon{font-size:1.15rem;max-width:46ch}
  .m-evs{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px;list-style:none}
  .m-evs a{display:block;height:100%;border-radius:16px;padding:22px 20px;text-decoration:none}
  .m-evs b{display:block;font:800 1.75rem/1 'Bricolage Grotesque',sans-serif;letter-spacing:-.02em;margin-bottom:8px}
  .m-evs a[aria-current]{outline:3px solid #1c140f;outline-offset:3px}
  .m-faq{max-width:760px}.member .m-faq details{border:0;border-bottom:1.5px solid rgba(28,20,15,.18);background:none;padding:0;margin:0}
  .member .m-faq summary{cursor:pointer;padding:17px 0;font:700 1.12rem 'Bricolage Grotesque',sans-serif}.m-faq p{padding:0 0 18px;color:#3a2c22}
  .m-end{background:#1c140f;color:#f8efdd;margin-top:72px}.m-end .in{max-width:620px;margin:0 auto;padding:58px 24px 64px;text-align:center}
  .m-end h2{margin-bottom:10px}.m-end p{color:#eadfc9;margin-bottom:22px}.m-end .m-prev{color:#1c140f}
  .m-bar{position:fixed;left:0;right:0;bottom:0;background:#fffaf0;border-top:1.5px solid rgba(28,20,15,.2);padding:10px 16px calc(10px + env(safe-area-inset-bottom));display:none;align-items:center;gap:14px;z-index:40}
  .m-bar span{font-size:.88rem;line-height:1.3;flex:1}.m-bar .m-btn{width:auto;font-size:1.05rem;padding:13px 18px;white-space:nowrap}
  @media(max-width:860px){.m-hero .in{grid-template-columns:1fr;gap:26px;padding:30px 20px 30px}.m-map{height:300px}.m-buy,.m-why{grid-template-columns:1fr;gap:30px}.m-list{columns:1}.m-line{margin-top:16px;font-size:1.1rem}
    .m-sec{padding:50px 20px 0}.m-cards{grid-template-columns:1fr 1fr;gap:18px 12px}
    .m-evs{grid-template-columns:1fr}.m-evs a{min-height:0}.m-bar.on{display:flex}}
  </style>`;

  const count = own ? `${n} local ${L.spot} in ${esc(ev.name)}` : `${shown.length} local spots are on BiteBook right now`;
  const body = `<main>
  <div class="m-hero"><div class="in">
    <div>
      <p class="m-date">${esc(dates)}</p>
      <h1><span>${esc(L.a)}</span><span>${esc(L.b)}</span></h1>
      <p class="m-line">${esc(L.line)}</p>
      ${go('Get in')}
    </div>
    ${pins.length ? `<div><div class="m-map" id="mMap" aria-label="Map of participating spots"></div><p class="m-cap">${count}. <a href="#spots">Find one near you</a></p></div>` : ''}
  </div></div>

  <section class="m-sec" id="spots"><h2>${shown.length ? 'Find a spot near you' : `Who’s in ${esc(ev.name)}`}</h2>
    ${own ? '' : `<p class="m-sub">These ${shown.length} spots are in Wing Month now. The ${esc(ev.name)} lineup is being added as ${ev.id === 'coffee' ? 'coffee shops' : 'restaurants'} join.</p>`}
    ${shown.length ? `<input class="m-find" id="mFind" type="search" placeholder="Your town or a restaurant" aria-label="Search by town or restaurant">
    <ul class="m-list" id="mList">${shown.map(row).join('')}</ul><p id="mNone" hidden>Nothing there yet. Try a nearby town.</p>
    ${shown.length > 8 ? `<button type="button" class="m-more" id="mMore">See all ${shown.length} spots</button>` : ''}` : `<p class="m-soon">The lineup is being announced now. Every spot that joins is added to your pass automatically.</p>`}
  </section>

  ${cards.length && ev.id !== 'coffee' ? `<section class="m-sec"><h2>${own ? 'A few of the perks' : 'What pass holders are getting this month'}</h2>
    <ul class="m-cards">${cards.slice(0, own ? 6 : 3).map((c) => `<li><img src="${esc(c.img)}" alt="${esc(c.name)}" loading="lazy" width="400" height="300"${c.pos ? ` style="object-position:${esc(c.pos)}"` : ''}><div><b>${esc(c.name)}</b><span>${esc(c.deal)}</span></div></li>`).join('')}</ul>${own ? '' : `<p class="m-cap" style="color:#3a2c22">Wing Month perks. ${esc(ev.name)} perks are being set now.</p>`}</section>` : ''}

  <section class="m-sec"><h2>Why ${ev.id === 'coffee' ? 'coffee shops' : 'restaurants'} do this</h2><div class="m-why">
    <div><p>They want new people through the door. Being in BiteBook costs them nothing, so instead of paying for ads they save something good for you.</p><p>You try a new place. They get a shot at a new regular.</p></div>
    <ul><li>One pass works at every spot in the event.</li><li>Only with your pass. You can’t just walk in and ask.</li><li>Pass not for you? Full refund.</li></ul></div>
  </section>

  <section class="m-sec" id="buy"><div class="m-buy">
    <div><h2>What you get</h2><ul class="m-gets">
      <li><b>A VIP perk at every spot</b><span>Show your pass and get what they’ve set aside for pass holders.</span><small>Pass and subscription</small></li>
      <li><b>Big spender perk</b><span>Spend $100 or more at select spots and the table gets something extra.</span><small>Pass and subscription</small></li>
      <li><b>A vote in Pass Holders’ Picks</b><span>Best Hang, Best Vibe, Best Hidden Gem.</span><small>Pass and subscription</small></li>
      <li><b>The new event every month</b><span>You’re already in, and you see the lineup first.</span><small>Subscription only</small></li>
      ${other ? `<li><b>${esc(other.name)} for ${addOn}</b><span>Same month, second event. It’s ${otherPass} on its own.</span><small>Subscription only</small></li>` : ''}
    </ul></div>
    <div class="m-join">
      <h2 id="mPick">Get into ${esc(ev.name)}</h2>
      <div class="m-opts" role="radiogroup" aria-labelledby="mPick">
        <label class="m-opt"><input type="radio" name="plan" value="sub" checked><span class="t"><b>Subscribe</b><i>A new event every month</i></span><span class="p"><b>${monthly}</b>a month</span>
          <em>${first} for all of ${esc(ev.name)}. Then ${monthly} a month starting ${nextBill}. Cancel anytime.</em></label>
        <label class="m-opt"><input type="radio" name="plan" value="pass"><span class="t"><b>Buy the pass</b><i>${esc(ev.name)} only</i></span><span class="p"><b>${pass}</b>one time</span></label>
      </div>
      ${other ? `<label class="m-add" id="mAdd"><input type="checkbox" id="mAddIn"><span><b>Add ${esc(other.name)}</b><i>${otherPass} on its own. Subscribers save ${saves}.</i></span><span class="p"><b>${addOn}</b></span></label>` : ''}
      <p class="m-tot" aria-live="polite"><span>Today</span><b id="mTot">${first}</b></p>
      <button type="button" class="m-btn" id="mGo">Subscribe</button>
    </div>
  </div></section>

  <section class="m-sec"><h2>${other ? 'Also in February' : 'Coming in February'}</h2>
    <ul class="m-evs">${(other ? [other] : EVENTS_LINE.slice(1)).map((e) => `<li><a href="/${e.slug}/${city.id}" style="background:${LOOK[e.id].accent};color:${LOOK[e.id].on}"><b>${esc(e.name)}</b>${esc(LOOK[e.id].line)}</a></li>`).join('')}</ul>
  </section>

  <section class="m-sec"><h2>Good to know</h2><div class="m-faq">${faq.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${a}</p></details>`).join('')}</div></section>

  <div class="m-end"><div class="in"><h2>See you out there.</h2><p>${esc(ev.name)}, ${esc(dates)}</p>${go('Get in')}</div></div>
  <div class="m-bar" id="mBar"><span><b>${esc(ev.name)}</b><br>${esc(dates)}</span>${go('Get in')}</div>
</main>`;

  const pts = JSON.stringify(pins.map((r) => [r.lat, r.lng, r.name, r.area || ''])).replace(/</g, '\\u003c');
  const scripts = `${pins.length ? '<script src="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js"></script>' : ''}<script>(function(){
  var $=function(i){return document.getElementById(i)},go=$('mGo'),add=$('mAdd'),addIn=$('mAddIn'),radios=document.querySelectorAll('input[name=plan]');
  function sync(){var p=document.querySelector('input[name=plan]:checked').value==='pass';go.textContent=p?'Buy the pass':'Subscribe';if(add)add.hidden=p;
    $('mTot').textContent=p?'${pass}':addIn&&addIn.checked?'${bundle}':'${first}'}
  radios.forEach(function(r){r.addEventListener('change',sync)});if(addIn)addIn.addEventListener('change',sync);sync();
  go.addEventListener('click',function(){if(go.nextElementSibling)return;var p=document.createElement('p');p.className='m-prev';p.setAttribute('role','status');p.textContent='Preview only. Checkout isn\\u2019t connected yet, so nothing is charged.';go.after(p)});
  // Spots: first 8, then all; typing searches every spot
  var list=$('mList'),find=$('mFind'),more=$('mMore'),all=!more;
  function draw(){if(!list)return;var q=find.value.trim().toLowerCase(),k=0;[].forEach.call(list.children,function(li){var hit=!q||li.getAttribute('data-q').indexOf(q)>-1;li.hidden=!hit||(!q&&!all&&k>=8);if(hit)k++});$('mNone').hidden=k>0;if(more)more.hidden=all||!!q}
  if(find)find.addEventListener('input',draw);if(more)more.addEventListener('click',function(){all=true;draw()});draw();
  if(window.L&&$('mMap')){var P=${pts},m=L.map('mMap',{scrollWheelZoom:false});m.attributionControl.setPrefix(false);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:18,attribution:'&copy; OpenStreetMap contributors'}).addTo(m);
    P.forEach(function(p){var d=document.createElement('div'),b=document.createElement('b');b.textContent=p[2];d.appendChild(b);if(p[3]){d.appendChild(document.createElement('br'));d.appendChild(document.createTextNode(p[3]))}
      L.circleMarker([p[0],p[1]],{radius:9,color:'#fffaf0',weight:2,fillColor:'#e0442a',fillOpacity:1}).bindPopup(d).addTo(m)});
    m.fitBounds(P.map(function(p){return[p[0],p[1]]}),{padding:[26,26],maxZoom:13})}
  var bar=$('mBar'),v={};
  if('IntersectionObserver' in window){var o=new IntersectionObserver(function(es){es.forEach(function(e){v[e.target.className]=e.isIntersecting});bar.classList.toggle('on',!v['m-hero']&&!v['m-join']&&!v['m-end'])});['.m-hero','.m-join','.m-end'].forEach(function(q){o.observe(document.querySelector(q))})}
})();</script>`;

  return shell({
    title: `${ev.name} · BiteBook`,
    desc: `A VIP perk at every spot in ${ev.name}, ${dates}. ${terms}`,
    ev, body, head: `${pins.length ? '<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css">' : ''}${css}`, scripts, navCta: 'Get your pass', bodyClass: 'member', pixel: false, locations: false,
  });
}
