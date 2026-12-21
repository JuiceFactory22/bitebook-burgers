// City page events list: "On now", "Coming up" and "Past events", sorted by today's date.
// Add or change an event here and every city page updates. Dates are the coupon dates (inclusive).
//   <section class="bb-events" data-events="denver"></section>
//   <script src="/events.js" defer></script>
(function () {
  var EVENTS = [
    { name: 'Burger Blastoff', start: '2026-10-15', end: '2026-11-15', dates: 'Oct 15 – Nov 15, 2026',
      blurb: 'A burger deal at local spots.', cities: ['nashville', 'phoenix'] },
    { name: 'Wing Month', start: '2026-12-15', end: '2027-01-15', dates: 'Dec 15, 2026 – Jan 15, 2027',
      blurb: 'Wing deals at local bars and grills.', cities: ['denver', 'nashville', 'phoenix'], path: '/wings/' },  // Wing Month keeps its coupon-book words until it ends (Jan 15)
    { name: 'Lunch & Later', start: '2027-02-01', end: '2027-02-28', dates: 'Feb 1 – 28, 2027',
      blurb: 'VIP perks on anything on the menu.', cities: ['denver', 'nashville', 'phoenix'], path: '/lunch-and-later/' },
    // No page yet (Will, Dec 19: its own page later), so it shows "Page coming soon" instead of a button
    { name: 'Espresso Yourself', start: '2027-02-01', end: '2027-02-28', dates: 'Feb 1 – 28, 2027',
      blurb: 'VIP perks at local coffee shops.', cities: ['denver', 'nashville', 'phoenix'] },
  ];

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
    '.bb-events .tag.soon{background:transparent;color:#1c140f}';

  function today() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver' }).format(new Date());
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function card(e, city, kind) {
    var btn = '';
    if (kind === 'past') btn = '<span class="tag">Closed</span>';
    else if (e.path) btn = '<a class="btn tomato" href="' + e.path + city + '">' + (e.path === '/wings/' ? 'Get the coupon book' : kind === 'now' ? 'Get your pass' : 'Get your pass early') + ' <span class="go">→</span></a>';
    else btn = '<span class="tag soon">Page coming soon</span>';
    return '<div class="ev' + (kind === 'past' ? ' past' : '') + '"><h3>' + esc(e.name) + '</h3><div class="d">' + esc(e.dates) +
      '</div><p>' + esc(e.blurb) + '</p>' + btn + '</div>';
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
      return list.length ? '<div class="grp"><div class="grp-k">' + label + '</div><div class="list">' +
        list.map(function (e) { return card(e, city, kind); }).join('') + '</div></div>' : '';
    }
    el.innerHTML = '<div class="wrap"><h2>Events</h2>' + grp('On now', now, 'now') + grp('Coming up', next, 'next') +
      grp('Past events', past, 'past') + '</div>';
  }

  var s = document.createElement('style'); s.textContent = css; document.head.appendChild(s);
  document.querySelectorAll('[data-events]').forEach(render);
})();
