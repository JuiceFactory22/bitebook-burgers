// City page events list: "On now", "Coming up" and "Past events", sorted by today's date.
// Add or change an event here and every city page updates. Dates are the coupon dates (inclusive).
//   <section class="bb-events" data-events="denver"></section>
//   data-events="all" (homepage) shows every current event with a link for each city, and no past events
//   <script src="/events.js" defer></script>
(function () {
  var EVENTS = [
    { name: 'Burger Blastoff', start: '2026-10-15', end: '2026-11-15', dates: 'Oct 15 – Nov 15, 2026',
      blurb: 'A burger deal at local spots.', cities: ['nashville', 'phoenix'] },
    { name: 'Wing Month', color: '#e0442a', on: '#fff8ea', start: '2026-12-15', end: '2027-01-15', dates: 'Dec 15, 2026 – Jan 15, 2027',
      blurb: 'Local wing spots, all in one month.', cities: ['denver', 'nashville', 'phoenix'], path: '/wings/' },  // Wing Month keeps its coupon-book words until it ends (Jan 15)
    { name: 'Lunch & Later', color: '#f2ac1d', on: '#1c140f', start: '2027-02-01', end: '2027-02-28', dates: 'Feb 1 – 28, 2027',
      blurb: 'Lunch, dinner, whatever comes after. Any food, not just wings.', cities: ['denver', 'nashville', 'phoenix'], path: '/lunch-and-later/' },
    { name: 'Espresso Yourself', color: '#2fa396', on: '#1c140f', start: '2027-02-01', end: '2027-02-28', dates: 'Feb 1 – 28, 2027',
      blurb: 'A month of local coffee shops.', cities: ['denver', 'nashville', 'phoenix'], path: '/espresso-yourself/' },
  ];

  var css = '' +
    '.bb-events{padding:56px 0 8px}' +
    '.bb-events .wrap{max-width:1140px;margin:0 auto;padding:0 24px}' +
    '.bb-events h2{font-family:"Bricolage Grotesque",sans-serif;font-weight:800;font-size:clamp(1.9rem,5vw,2.8rem);line-height:1;letter-spacing:-.02em;margin:0 0 6px}' +
    '.bb-events .grp{margin-top:26px}' +
    '.bb-events .grp-k{font-family:"Space Mono",monospace;font-weight:700;font-size:.75rem;letter-spacing:.14em;text-transform:uppercase;color:#e0442a;margin-bottom:10px}' +
    '.bb-events .list{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:16px}' +
    '.bb-events .ev{border:2.5px solid #1c140f;border-radius:16px;background:#fffaf0;padding:20px 20px 18px;box-shadow:8px 8px 0 rgba(28,20,15,1)}' +
    '.bb-events .ev.live{border-radius:0;display:flex;flex-direction:column;min-height:236px;padding:22px 22px 20px}.bb-events .ev.live .d{color:inherit;font-size:.88rem}.bb-events .ev.live h3{font-size:2.1rem;letter-spacing:-.03em;line-height:.95;margin-bottom:10px}.bb-events .ev.live p{margin-bottom:20px;max-width:32ch}.bb-events .ev.live .go-row{margin-top:auto;display:flex;flex-wrap:wrap;gap:8px}' +
    '.bb-events .ev.live .btn{background:#fffaf0;color:#1c140f;box-shadow:none;border-width:2px;padding:10px 14px;font-size:1rem}.bb-events .ev.live .btn:hover{transform:none;background:#1c140f;color:#fffaf0}.bb-events .ev.live .btn:focus-visible{outline:3px solid #1c140f;outline-offset:3px}' +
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

  var CITY = { denver: 'Denver', nashville: 'Nashville', phoenix: 'Phoenix' };
  function card(e, city, kind) {
    if (kind === 'past') return '<div class="ev past"><h3>' + esc(e.name) + '</h3><div class="d">' + esc(e.dates) + '</div><p>' + esc(e.blurb) + '</p><span class="tag">Closed</span></div>';
    var links = city === 'all'
      ? e.cities.map(function (c) { return '<a class="btn" href="' + e.path + c + '">' + CITY[c] + '</a>'; }).join('')
      : '<a class="btn" href="' + e.path + city + '">See the event <span class="go">→</span></a>';
    return '<div class="ev live" style="background:' + e.color + ';color:' + e.on + '"><div class="d">' + (kind === 'now' ? 'On now · ' : 'Coming up · ') + esc(e.dates.replace(/, \d{4}/g, '')) + '</div><h3>' + esc(e.name) + '</h3><p>' + esc(e.blurb) + '</p><div class="go-row">' + links + '</div></div>';
  }

  function render(el) {
    var city = el.getAttribute('data-events');
    var t = today(), now = [], next = [], past = [];
    EVENTS.forEach(function (e) {
      if (city !== 'all' && e.cities.indexOf(city) < 0) return;
      if (e.end < t) { if (city !== 'all') past.push(e); } else if (e.start > t) next.push(e); else now.push(e);
    });
    past.reverse();
    function grp(label, list, kind) {
      return list.length ? '<div class="grp"><div class="grp-k">' + label + '</div><div class="list">' +
        list.map(function (e) { return card(e, city, kind); }).join('') + '</div></div>' : '';
    }
    el.innerHTML = '<div class="wrap"><h2>What’s on</h2>' + '<div class="grp"><div class="list">' + now.map(function (e) { return card(e, city, 'now'); }).join('') + next.map(function (e) { return card(e, city, 'next'); }).join('') + '</div></div>' +
      grp('Past events', past, 'past') + '</div>';
  }

  var s = document.createElement('style'); s.textContent = css; document.head.appendChild(s);
  document.querySelectorAll('[data-events]').forEach(render);
})();
