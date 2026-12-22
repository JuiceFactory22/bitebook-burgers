// City page events list: "Happening now", "Coming Attractions" and "Past events", sorted by
// today's date. Labels and icons: Will, Dec 21.
// Add or change an event here and every city page updates. Dates are the coupon dates (inclusive).
//   <section class="bb-events" data-events="denver"></section>
//   <script src="/events.js" defer></script>
(function () {
  var EVENTS = [
    { name: 'Burger Blastoff', icon: 'burger', start: '2026-10-15', end: '2026-11-15', dates: 'Oct 15 – Nov 15, 2026',
      blurb: 'A burger deal at local spots.', cities: ['nashville', 'phoenix'] },
    { name: 'Wing Month', icon: 'wing', start: '2026-12-15', end: '2027-01-15', dates: 'Dec 15, 2026 – Jan 15, 2027',
      blurb: 'VIP perks at local wing spots.', cities: ['denver', 'nashville', 'phoenix'], path: '/wings/' },
    { name: 'Lunch & Later', icon: 'clock', start: '2027-02-01', end: '2027-02-28', dates: 'Feb 1 – 28, 2027',
      blurb: 'VIP perks on anything on the menu.', cities: ['denver', 'nashville', 'phoenix'], path: '/lunch-and-later/' },
    { name: 'Espresso Yourself', icon: 'cup', start: '2027-02-01', end: '2027-02-28', dates: 'Feb 1 – 28, 2027',
      blurb: 'VIP perks at local coffee shops.', cities: ['denver', 'nashville', 'phoenix'], path: '/espresso-yourself/' },
  ];

  // Simple line icons, one per event
  var ICONS = {
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
    cup: '<path d="M4 9h13v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z"/><path d="M17 10.5h1.5a2.5 2.5 0 0 1 0 5H17"/><path d="M8 3c-1 1 1 2 0 3.5M12.5 3c-1 1 1 2 0 3.5"/>',
    wing: '<path d="M20.2 4.6c-2.6-2.6-7-2.300-9.600.300-2.200 2.200-2.200 4.600-3.200 6.600-.5 1-.3 2 .4 2.700l2 2c.7.7 1.700.9 2.700.4 2-1 4.400-1 6.600-3.200 2.600-2.600 3.700-6.200 1.100-8.800z"/><path d="M8.300 15.700l-2.600 2.600"/><path d="M5.700 18.300a1.700 1.700 0 1 0-2.700 1.200 1.700 1.700 0 1 0 2.300 2 1.700 1.700 0 1 0 .4-3.200z"/><path d="M13.500 7.800c.8-.8 1.900-1.200 3-1.200"/>',
    burger: '<path d="M4 10a8 6 0 0 1 16 0z"/><path d="M3.500 13.500c1.400 1.300 2.800 1.300 4.200 0 1.400 1.300 2.900 1.300 4.300 0 1.400 1.300 2.900 1.300 4.300 0 1.400 1.300 2.800 1.300 4.200 0"/><path d="M4.500 17h15v.5a2.500 2.500 0 0 1-2.500 2.500H7a2.500 2.500 0 0 1-2.500-2.500z"/>'
  };
  function icon(k) {
    return ICONS[k] ? '<span class="ic" aria-hidden="true"><svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + ICONS[k] + '</svg></span>' : '';
  }
  // Upcoming events are on pre-order while spots are still signing up (Will, Dec 21)
  var LINEUP = '<div class="lu"><div class="lu-k">Lineup loading... <span class="bar" aria-hidden="true"><i></i></span></div>We’re still adding spots. Each new one shows up on your pass.</div>';

  var css = '' +
    '.bb-events{padding:56px 0 8px}' +
    '.bb-events .wrap{max-width:1140px;margin:0 auto;padding:0 24px}' +
    '.bb-events h2{font-family:"Bricolage Grotesque",sans-serif;font-weight:800;font-size:clamp(1.9rem,5vw,2.8rem);line-height:1;letter-spacing:-.02em;margin:0 0 6px}' +
    '.bb-events .grp{margin-top:26px}' +
    '.bb-events .grp-k{font-family:"Space Mono",monospace;font-weight:700;font-size:.75rem;letter-spacing:.14em;text-transform:uppercase;color:#e0442a;margin-bottom:10px}' +
    '.bb-events .list{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:16px}' +
    '.bb-events .ev{border:2.5px solid #1c140f;border-radius:16px;background:#fffaf0;padding:20px 20px 18px;box-shadow:8px 8px 0 rgba(28,20,15,1)}' +
    '.bb-events .ev.past{background:transparent;box-shadow:none;opacity:.75}' +
    '.bb-events .ev h3{font-family:"Bricolage Grotesque",sans-serif;font-weight:800;font-size:1.5rem;line-height:1.05;margin:0 0 4px}' +
    '.bb-events .ev .d{font-family:"Space Mono",monospace;font-size:.78rem;color:#3a2c22;margin-bottom:8px}' +
    '.bb-events .ev p{margin:0 0 14px}' +
    '.bb-events .tag{display:inline-block;font-family:"Space Mono",monospace;font-weight:700;font-size:.72rem;letter-spacing:.12em;text-transform:uppercase;border:2px solid #1c140f;border-radius:6px;padding:5px 10px;background:#1c140f;color:#f8efdd}' +
    '.bb-events .ev-h{display:flex;align-items:center;gap:12px;margin:0 0 6px}.bb-events .ev-h h3{margin:0}' +
    '.bb-events .ic{flex:none;width:46px;height:46px;border:2px solid #1c140f;border-radius:12px;background:#f2ac1d;color:#1c140f;display:flex;align-items:center;justify-content:center}' +
    '.bb-events .past .ic{background:transparent}' +
    '.bb-events .lu{margin:0 0 16px;font-size:.92rem;color:#3a2c22}.bb-events .lu-k{display:flex;align-items:center;gap:10px;margin-bottom:6px;font-family:"Space Mono",monospace;font-weight:700;font-size:.8rem;color:#1c140f;white-space:nowrap}' +
    '.bb-events .bar{display:block;flex:1;max-width:150px;height:12px;border:2px solid #1c140f;border-radius:20px;background:#fffaf0;overflow:hidden}' +
    '.bb-events .bar i{display:block;height:100%;width:70%;background:#e0442a;animation:bb-load 3.2s ease-in-out infinite}' +
    '@keyframes bb-load{0%{width:4%}35%{width:38%}50%{width:44%}80%,100%{width:100%}}' +
    '@media(prefers-reduced-motion:reduce){.bb-events .bar i{animation:none}}';

  function today() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver' }).format(new Date());
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function card(e, city, kind) {
    var btn = '';
    if (kind === 'past') btn = '<span class="tag">Closed</span>';
    else if (e.path) btn = '<a class="btn tomato" href="' + e.path + city + '">' + (kind === 'now' ? 'Get your pass' : 'Pre-order your pass') + ' <span class="go">→</span></a>';
    return '<div class="ev' + (kind === 'past' ? ' past' : '') + '"><div class="ev-h">' + icon(e.icon) + '<h3>' + esc(e.name) + '</h3></div><div class="d">' + esc(e.dates) +
      '</div><p>' + esc(e.blurb) + '</p>' + (kind === 'next' ? LINEUP : '') + btn + '</div>';
  }

  function render(el) {
    var city = el.getAttribute('data-events');
    var t = today(), now = [], next = [], past = [];
    EVENTS.forEach(function (e) {
      if (e.cities.indexOf(city) < 0) return;
      if (e.end < t) past.push(e); else if (e.start > t) next.push(e); else now.push(e);
    });
    past.reverse();
    function grp(label, list, kind) {
      return list.length ? '<div class="grp"><div class="grp-k ' + kind + '">' + label + '</div><div class="list">' +
        list.map(function (e) { return card(e, city, kind); }).join('') + '</div></div>' : '';
    }
    el.innerHTML = '<div class="wrap"><h2>Events</h2>' + grp('Happening now', now, 'now') + grp('Coming Attractions', next, 'next') +
      grp('Past events', past, 'past') + '</div>';
  }

  var s = document.createElement('style'); s.textContent = css; document.head.appendChild(s);
  document.querySelectorAll('[data-events]').forEach(render);
})();
