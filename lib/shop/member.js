// Membership version of the event pages (Will, Dec 21, 7:33 PM: "$20 with the subscription language, first month
// discount", PREVIEW ONLY). $1 for the first month, then $20 a month. Shown only when memberPreview() is true, so the
// live site keeps its current pages. Joining isn't connected to Stripe yet: the button says so.
import { esc } from '../html.js';
import { SUPPORT_EMAIL } from '../config.js';

export const memberPreview = () => process.env.VERCEL_ENV !== 'production';
// Will, Dec 21, 7:52 PM: buy the pass or subscribe; subscribing is the lower price.
export const MEMBER = { first: '$1', monthly: '$20', pass: '$30' };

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

export function memberPage({ ev, city, spots = [], cards = [], hero = null, shell, today }) {
  const L = LOOK[ev.id];
  const { first, monthly, pass } = MEMBER;
  // Will, Dec 21, 7:50 PM: the $1 covers the event they join from, whatever day they join. The first full-price
  // charge is the 1st of the month after that event ends. BUILD NOTE: Stripe needs trial_end / billing anchor = nextBill.
  const terms = `Buy the pass for ${pass}, or subscribe: ${first} for ${ev.name}, then ${monthly} a month.`;
  const [ey, em] = ev.endDate.split('-').map(Number);
  const nextBill = new Date(Date.UTC(ey, em, 1)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
  const dates = String(ev.datesLabel).replace(/,\s*\d{4}/g, '');
  const started = today >= ev.startDate;
  const n = spots.length;
  const mail = `<a href="mailto:${esc(SUPPORT_EMAIL)}">${esc(SUPPORT_EMAIL)}</a>`;
  const join = (cls = '') => `<button type="button" class="m-btn ${cls}" data-join>Subscribe for ${first}</button>`;

  const lineup = n ? `
    ${cards.length ? `<ul class="m-cards">${cards.slice(0, 6).map((c) => `<li><img src="${esc(c.img)}" alt="${esc(c.name)}" loading="lazy" width="400" height="300"${c.pos ? ` style="object-position:${esc(c.pos)}"` : ''}><div><b>${esc(c.name)}</b><span>${esc(c.deal)}</span></div></li>`).join('')}</ul>` : ''}
    <details class="m-all"><summary>See all ${n} ${L.spot}</summary><ul>${spots.map((r) => `<li><b>${esc(r.name)}</b>${r.area ? `<i>${esc(r.area)}</i>` : ''}<span>${esc(r.deal || 'Perk being finalized')}</span></li>`).join('')}</ul></details>`
    : `<p class="m-soon">The lineup is being announced now. Every ${ev.id === 'coffee' ? 'shop' : 'spot'} that joins is added to your pass automatically.</p>`;

  const faq = [
    ['What’s the difference?', `The pass is ${pass}, one time, for ${esc(ev.name)} only. Subscribing gets you ${esc(ev.name)} for ${first}, then every BiteBook event in your city for ${monthly} a month.`],
    ['When am I charged if I subscribe?', `${first} today. That covers all of ${esc(ev.name)}, no matter what day you join. Your first ${monthly} charge is ${nextBill}, then ${monthly} each month until you cancel.`],
    ['Can I cancel?', 'Yes, anytime. You keep your perks through the end of the month you paid for.'],
    ['How do I use a perk?', 'Open your pass on your phone and show it to the staff. Each perk works once per event and comes with a purchase.'],
    ['How do I reach you?', `Email ${mail}${city.instagram ? ` or DM <a href="https://www.instagram.com/${esc(city.instagram)}/" target="_blank" rel="noopener">@${esc(city.instagram)}</a>` : ''}.`],
  ];

  const css = `<style>
  body.member{background:#f8efdd}
  .member .m-hero{--ac:${L.bright || L.accent};background:#1c140f;color:#f8efdd;position:relative;overflow:hidden}
  .m-hero .in{max-width:1140px;margin:0 auto;padding:44px 24px 52px;display:grid;grid-template-columns:1.15fr .85fr;gap:52px;align-items:center;position:relative;z-index:1}
  .m-hero .ph{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.8}
  .m-hero.has-ph::after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,rgba(28,20,15,.93) 25%,rgba(28,20,15,.3))}
  .m-date{font-weight:600;font-size:1rem;color:var(--ac);margin-bottom:14px}
  .m-hero h1{font-size:clamp(3.5rem,10.5vw,7.4rem);line-height:.86;letter-spacing:-.045em}
  .m-hero h1 span{display:block}.m-hero h1 span+span{color:var(--ac)}
  .m-line{font-size:1.2rem;line-height:1.5;max-width:32ch;margin-top:22px;color:#eadfc9}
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
  .m-gets small{display:inline-block;font:600 .85rem 'Inter',sans-serif;color:#0e655d;margin-top:7px}
  .m-btn{display:block;width:100%;border:0;border-radius:12px;background:#e0442a;color:#fff;font:700 1.2rem 'Bricolage Grotesque',sans-serif;padding:17px 20px;cursor:pointer;text-align:center}
  .m-btn:hover{background:#c63a22}.m-btn:focus-visible{outline:3px solid #127e73;outline-offset:3px}
  .m-note{font-size:.92rem;color:#3a2c22;margin-top:11px;text-align:center}
  .m-prev{margin-top:12px;background:#f1e4c9;border-radius:10px;padding:11px 14px;font-size:.95rem}
  .member main{padding:0}
  .m-sec{max-width:1140px;margin:0 auto;padding:64px 24px 0}
  .m-sec h2{margin-bottom:22px;text-wrap:balance}
  .m-gets{display:grid;grid-template-columns:1fr 1fr;column-gap:52px;list-style:none;border-top:2px solid #1c140f}
  .m-gets li{padding:20px 0;border-bottom:1.5px solid rgba(28,20,15,.18)}
  .m-gets b{display:block;font:700 1.35rem/1.15 'Bricolage Grotesque',sans-serif;margin-bottom:5px}
  .m-gets span{color:#3a2c22;display:block;max-width:44ch}
  .m-cards{display:grid;grid-template-columns:repeat(3,1fr);gap:18px;list-style:none}
  .m-cards img{display:block;width:100%;height:auto;aspect-ratio:4/3;object-fit:cover;border-radius:14px}
  .m-cards div{padding:11px 2px 0}.m-cards b{display:block;font:700 1.12rem/1.2 'Bricolage Grotesque',sans-serif}.m-cards span{color:#3a2c22;font-size:.97rem}
  .m-all{margin-top:24px}.m-all summary{cursor:pointer;font:700 1.1rem 'Bricolage Grotesque',sans-serif;padding:12px 0;text-decoration:underline;text-underline-offset:4px}
  .m-all ul{list-style:none;columns:2;column-gap:52px}.m-all li{break-inside:avoid;padding:12px 0;border-bottom:1.5px solid rgba(28,20,15,.14)}
  .m-all i{font-style:normal;color:#6a5a4c;font-size:.9rem;margin-left:8px}.m-all span{display:block;color:#3a2c22}
  .m-soon{font-size:1.15rem;max-width:46ch}
  .m-evs{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;list-style:none}
  .m-evs a{display:block;height:100%;border-radius:16px;padding:22px 20px;text-decoration:none;min-height:150px}
  .m-evs b{display:block;font:800 1.75rem/1 'Bricolage Grotesque',sans-serif;letter-spacing:-.02em;margin-bottom:8px}
  .m-evs a[aria-current]{outline:3px solid #1c140f;outline-offset:3px}
  .m-faq{max-width:760px}.member .m-faq details{border:0;border-bottom:1.5px solid rgba(28,20,15,.18);background:none;padding:0;margin:0}
  .member .m-faq summary{cursor:pointer;padding:17px 0;font:700 1.12rem 'Bricolage Grotesque',sans-serif}.m-faq p{padding:0 0 18px;color:#3a2c22}
  .m-end{background:#1c140f;color:#f8efdd;margin-top:72px}.m-end .in{max-width:620px;margin:0 auto;padding:58px 24px 64px;text-align:center}
  .m-end h2{margin-bottom:10px}.m-end p{color:#eadfc9;margin-bottom:22px}.m-end .m-prev{color:#1c140f}
  .m-bar{position:fixed;left:0;right:0;bottom:0;background:#fffaf0;border-top:1.5px solid rgba(28,20,15,.2);padding:10px 16px calc(10px + env(safe-area-inset-bottom));display:none;align-items:center;gap:14px;z-index:40}
  .m-bar span{font-size:.88rem;line-height:1.3;flex:1}.m-bar .m-btn{width:auto;font-size:1.05rem;padding:13px 18px;white-space:nowrap}
  @media(max-width:860px){.m-hero .in{grid-template-columns:1fr;gap:28px;padding:30px 20px 34px}.m-line{margin-top:16px;font-size:1.1rem}
    .m-hero.has-ph::after{background:linear-gradient(180deg,rgba(28,20,15,.72),rgba(28,20,15,.6))}.m-sec{padding:50px 20px 0}.m-gets{grid-template-columns:1fr}.m-cards{grid-template-columns:1fr 1fr;gap:18px 12px}.m-all ul{columns:1}
    .m-evs{grid-template-columns:1fr}.m-evs a{min-height:0}.m-bar.on{display:flex}}
  </style>`;

  const body = `<main>
  <div class="m-hero${hero ? ' has-ph' : ''}">${hero ? `<img class="ph" src="${esc(hero.img)}" alt=""${hero.pos ? ` style="object-position:${esc(hero.pos)}"` : ''}>` : ''}<div class="in">
    <div>
      <p class="m-date">${esc(city.name)}, ${esc(dates)}</p>
      <h1><span>${esc(L.a)}</span><span>${esc(L.b)}</span></h1>
      <p class="m-line">${esc(L.line)}</p>
    </div>
    <div class="m-join" id="buy">
      <h2 id="mPick">Get into ${esc(ev.name)}</h2>
      <div class="m-opts" role="radiogroup" aria-labelledby="mPick">
        <label class="m-opt"><input type="radio" name="plan" value="sub" checked><span class="t"><b>Subscribe</b><i>Every event, every month</i></span><span class="p"><b>${monthly}</b>a month</span>
          <em>${first} for all of ${esc(ev.name)}. Then ${monthly} a month starting ${nextBill}. Cancel anytime.</em></label>
        <label class="m-opt"><input type="radio" name="plan" value="pass"><span class="t"><b>Buy the pass</b><i>${esc(ev.name)} only</i></span><span class="p"><b>${pass}</b>one time</span></label>
      </div>
      ${join()}
      <p class="m-note">${n ? `${n} ${esc(city.name)}-area ${L.spot} in this event` : started ? 'Every event, every month' : `Event starts ${esc(dates.split(' – ')[0])}`}</p>
    </div>
  </div></div>

  <section class="m-sec"><h2>What you get</h2>
    <ul class="m-gets">
      <li><b>A VIP perk at every spot</b><span>Show your pass at any participating spot. Something extra comes with your order.</span><small>Pass and subscription</small></li>
      <li><b>A vote in Pass Holders’ Picks</b><span>Best Hang, Best Vibe, Best Hidden Gem. Only people who actually went get a say.</span><small>Pass and subscription</small></li>
      <li><b>Every event, included</b><span>A new city-wide food event each month. You’re already in.</span><small>Subscription only</small></li>
      <li><b>First access</b><span>See the next event and lineup before it goes public.</span><small>Subscription only</small></li>
    </ul>
  </section>

  <section class="m-sec" id="spots"><h2>${n ? `${n} ${L.spot} in ${esc(ev.name)}` : `Who’s in ${esc(ev.name)}`}</h2>${lineup}</section>

  <section class="m-sec"><h2>Subscribe and get all of these</h2>
    <ul class="m-evs">${EVENTS_LINE.map((e) => `<li><a href="/${e.slug}/${city.id}"${e.id === ev.id ? ' aria-current="page"' : ''} style="background:${LOOK[e.id].accent};color:${LOOK[e.id].on}"><b>${esc(e.name)}</b>${esc(e.dates)}</a></li>`).join('')}</ul>
  </section>

  <section class="m-sec"><h2>Good to know</h2><div class="m-faq">${faq.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${a}</p></details>`).join('')}</div></section>

  <div class="m-end"><div class="in"><h2>${esc(ev.name)} is ${first} when you subscribe.</h2><p>Then ${monthly} a month starting ${nextBill}. Cancel anytime. Or <a href="#buy" data-pass>buy the pass for ${pass}</a>.</p>${join()}</div></div>
  <div class="m-bar" id="mBar"><span><b>${first} for ${esc(ev.name)}</b><br>then ${monthly} a month</span>${join()}</div>
</main>`;

  const scripts = `<script>(function(){
  document.querySelectorAll('[data-join]').forEach(function(b){b.addEventListener('click',function(){
    var bar=b.closest('.m-bar'),t=bar?document.querySelector('#buy [data-join]'):b;
    if(bar){document.querySelector('input[value=sub]').checked=true;sync();document.getElementById('buy').scrollIntoView({behavior:'smooth',block:'center'})}
    if(t.nextElementSibling&&t.nextElementSibling.className==='m-prev')return;
    var p=document.createElement('p');p.className='m-prev';p.setAttribute('role','status');p.textContent='Preview only. Checkout isn\\u2019t connected yet, so nothing is charged.';t.after(p);
  })});
  // Main button follows the choice; the bottom section and phone bar always offer the subscription
  var main=document.querySelector('#buy [data-join]'),radios=document.querySelectorAll('input[name=plan]');
  function sync(){main.textContent=document.querySelector('input[name=plan]:checked').value==='pass'?'Buy the pass for ${pass}':'Subscribe for ${first}'}
  radios.forEach(function(r){r.addEventListener('change',sync)});sync();
  document.querySelectorAll('[data-pass]').forEach(function(a){a.addEventListener('click',function(){radios[1].checked=true;sync()})});
  var bar=document.getElementById('mBar'),box=document.getElementById('buy'),end=document.querySelector('.m-end'),v={};
  if('IntersectionObserver' in window){var o=new IntersectionObserver(function(es){es.forEach(function(e){v[e.target.className]=e.isIntersecting});bar.classList.toggle('on',!v['m-join']&&!v['m-end'])});o.observe(box);o.observe(end)}
})();</script>`;

  return shell({
    title: `${ev.name} · ${city.name} · BiteBook`,
    desc: `A VIP perk at every spot in ${ev.name}, ${dates}. ${terms}`,
    ev, body, head: css, scripts, navCta: 'Get your pass', bodyClass: 'member', pixel: false, locations: false,
  });
}
