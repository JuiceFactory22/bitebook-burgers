// "Plan Your Visits" map for a buyer's coupon book (Will, Dec 16): getbitebook.com/book/<passport id>/map
// Every spot in their book on one map (logo pins, same look as the landing page map). Tap a pin for the deal,
// the address, Directions (Google Maps) and the coupon itself. Coupons already used show a green check;
// tapping one offers "Leave them a review", which goes to our own short survey first (/rate/<token>, Will, Dec 15),
// and that survey decides whether to show the Google review link.
// Directions links are fine here: this page is for people who already bought (the "no links off the page" rule is
// for landing/buy pages only).
import { restaurantById } from './restaurants.js';
import { pinFor, fillMissingPins } from './pins.js';
import { logoSrc } from './logos.js';
import { eventOf, CITIES } from './config.js';
import { esc } from './html.js';

// Same rule as the coupon book's "Get Directions" link: a deal good at several locations searches every location
const multiLoc = (r) => {
  const t = [...(r?.terms || []), r?.condition || ''].join(' ');
  return /all \d+ locations|(either|both) locations?|(any|all) (of (their|our) )?locations/i.test(t);
};
export const directionsUrl = (r, cityName = '') => (multiLoc(r)
  ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${r.name} ${cityName}`.trim())}`
  : r.mapsUrl || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${r.name} ${r.address || ''}`.trim())}`);

const pinLoc = (r) => ({ placeId: r.placeId || '', address: r.sheetAddress || r.address || '', sheetName: r.sheetName || r.name, city: r.city });

// coupons: rows from the coupons table (token, restaurant_id, redeemed_at)
export function trailPage({ passport, coupons, bookUrl }) {
  const ev = eventOf(passport);
  const city = CITIES[passport.city] || {};
  const tz = city.tz || 'America/Denver';
  const usedOn = (d) => { try { return new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: tz }); } catch { return ''; } };
  const rows = [];
  const missing = [];
  for (const c of coupons) {
    const r = restaurantById(c.restaurant_id);
    if (!r) continue;
    const pin = pinFor(pinLoc(r));
    if (!pin) missing.push(pinLoc(r));
    rows.push({
      n: r.name, a: r.area || '', ad: r.address || '', d: r.short || r.deal || '',
      lat: pin ? pin.lat : null, lng: pin ? pin.lng : null,
      lg: logoSrc(passport.city, [r.name, r.sheetName], r.logo) || '',
      dir: directionsUrl(r, city.name),
      cp: `/r/${c.token}`, rv: `/rate/${c.token}`,
      u: c.redeemed_at ? usedOn(c.redeemed_at) || 'yes' : '',
    });
  }
  if (missing.length) fillMissingPins(missing); // looked up after the page is sent; they show next visit
  rows.sort((x, y) => (!!x.u - !!y.u) || x.n.localeCompare(y.n));
  const used = rows.filter((x) => x.u).length;
  const mapped = rows.some((x) => Number.isFinite(x.lat));

  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<title>Plan Your Visits · ${esc(ev.name)} · BiteBook</title>
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="apple-touch-icon" href="/brand/icon-180.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,700;12..96,800&family=Inter:wght@400;500;600;700&display=swap">
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css">
<style>
  :root{--ink:#1c140f;--cream:#FFF8EE;--orange:#F26A0A;--green:#1f9d55;--muted:#6b5d50;--line:#E3D3BA}
  *{box-sizing:border-box}
  body{margin:0;background:var(--cream);color:var(--ink);font-family:Inter,system-ui,-apple-system,sans-serif}
  header{padding:16px 18px 12px;max-width:900px;margin:0 auto}
  .top{display:flex;align-items:center;justify-content:space-between;gap:12px}
  .wm{display:flex;align-items:center;gap:8px}
  .wm img{height:28px}
  .wm b{font:800 19px 'Bricolage Grotesque',sans-serif;letter-spacing:.5px}
  .wm b span{color:var(--orange)}
  .back{font:600 14px Inter,sans-serif;color:var(--ink);text-decoration:none;border:1.5px solid var(--ink);border-radius:999px;padding:6px 12px;white-space:nowrap}
  h1{font:800 30px/1.05 'Bricolage Grotesque',sans-serif;margin:16px 0 6px}
  .sub{margin:0;color:var(--muted);font-size:15px;line-height:1.4}
  .prog{display:flex;align-items:center;gap:10px;margin-top:12px;font-weight:700;font-size:14px}
  .bar{flex:1;height:10px;border-radius:99px;background:#eadcc6;overflow:hidden;max-width:260px}
  .bar i{display:block;height:100%;background:var(--green);border-radius:99px}
  .wrap{max-width:900px;margin:0 auto;padding:0 12px}
  #map{height:62vh;min-height:360px;border:2px solid var(--ink);border-radius:16px;overflow:hidden;position:relative;z-index:1}
  #map .leaflet-tile-pane{filter:grayscale(1) sepia(.5) saturate(1.25) brightness(1.04) contrast(.9)}
  .leaflet-control-attribution a{pointer-events:none;color:inherit;text-decoration:none}
  /* Logo pins, same as the landing page */
  .bpw{position:relative}
  .bp{position:relative;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:#fff;border:2px solid var(--ink);box-shadow:-2px 2px 0 var(--ink)}
  .bp .f{position:absolute;inset:2px;border-radius:50%;overflow:hidden;transform:rotate(45deg);background:#fff;display:grid;place-items:center;font:800 12px 'Bricolage Grotesque',sans-serif;color:#e0442a}
  .bp .f img{width:90%;height:90%;object-fit:contain}
  .bpw.used .bp .f img,.bpw.used .bp .f{opacity:.55}
  .bpw.on .bp{border-color:var(--orange);transform:rotate(-45deg) scale(1.15);box-shadow:0 0 0 5px rgba(242,107,29,.3),-2px 2px 0 var(--ink)}
  .ck{position:absolute;right:-7px;top:-9px;width:22px;height:22px;border-radius:50%;background:var(--green);border:2px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,.35);display:grid;place-items:center;z-index:2}
  .ck svg{width:12px;height:12px}
  .bpw.drop{animation:bpdrop .55s cubic-bezier(.3,1.6,.5,1) both}
  @keyframes bpdrop{from{transform:translateY(-46px);opacity:0}to{transform:none;opacity:1}}
  @media (prefers-reduced-motion:reduce){.bpw.drop{animation:none}}
  .mbtn{width:34px;height:34px;display:flex;align-items:center;justify-content:center;background:#fff;color:var(--ink);border:2px solid rgba(0,0,0,.25);border-radius:4px;cursor:pointer;padding:0}
  .me{width:16px;height:16px;border-radius:50%;background:#2a7de1;border:3px solid #fff;box-shadow:0 0 0 6px rgba(42,125,225,.25)}
  /* The card for the tapped spot */
  #card{position:fixed;left:0;right:0;bottom:0;z-index:1000;padding:0 10px calc(10px + env(safe-area-inset-bottom))}
  #card[hidden]{display:none}
  .cd{max-width:560px;margin:0 auto;background:#fff;border:2px solid var(--ink);border-radius:18px;box-shadow:0 -4px 24px rgba(0,0,0,.18),4px 4px 0 var(--ink);padding:16px 16px 14px;position:relative}
  .cd .x{position:absolute;right:8px;top:6px;border:0;background:none;font-size:26px;line-height:1;padding:6px 10px;cursor:pointer;color:var(--muted)}
  .cd .hd{display:flex;gap:12px;align-items:center;padding-right:28px}
  .cd .lo{width:52px;height:52px;flex:none;border-radius:50%;border:1.5px solid var(--line);display:grid;place-items:center;overflow:hidden;background:#fff;position:relative}
  .cd .lo img{width:86%;height:86%;object-fit:contain}
  .cd b.nm{display:block;font:800 20px/1.1 'Bricolage Grotesque',sans-serif}
  .cd .ar{color:var(--muted);font-size:13px;margin-top:2px}
  .cd .dl{margin:12px 0 8px;font:700 16px/1.3 Inter,sans-serif;color:#c2410c}
  .cd .ad{font-size:14px;line-height:1.35;color:var(--ink);margin-bottom:12px}
  .row{display:flex;gap:8px}
  .row a,.row button{flex:1;display:flex;align-items:center;justify-content:center;gap:6px;height:46px;border-radius:12px;border:2px solid var(--ink);font:700 15px Inter,sans-serif;text-decoration:none;color:var(--ink);background:#fff;cursor:pointer}
  .row .pri{background:var(--orange);color:#fff}
  .usedbtn{display:flex;align-items:center;gap:10px;width:100%;margin:12px 0;padding:10px 12px;border:2px solid var(--green);border-radius:12px;background:#ecf8f0;cursor:pointer;text-align:left;font:600 14px Inter,sans-serif;color:var(--ink)}
  .usedbtn .ck{position:static;flex:none;width:28px;height:28px;border:0}
  .usedbtn .ck svg{width:15px;height:15px}
  .usedbtn small{display:block;color:var(--muted);font-weight:500}
  .rv{display:flex;align-items:center;justify-content:center;margin:0 0 10px;height:48px;border-radius:12px;border:2px solid var(--ink);background:#ffb547;color:var(--ink);font:800 16px Inter,sans-serif;text-decoration:none;box-shadow:3px 3px 0 var(--ink)}
  /* List under the map */
  .tabs{display:flex;gap:8px;margin:16px 0 8px}
  .tabs button{border:1.5px solid var(--ink);background:#fff;border-radius:999px;padding:7px 14px;font:600 14px Inter,sans-serif;cursor:pointer;color:var(--ink)}
  .tabs button.on{background:var(--ink);color:var(--cream)}
  ul.ls{list-style:none;margin:0 0 140px;padding:0}
  ul.ls li button{width:100%;display:flex;align-items:center;gap:12px;padding:12px 6px;border:0;border-bottom:1px solid var(--line);background:none;text-align:left;cursor:pointer;color:var(--ink);font:inherit}
  ul.ls .lo{width:40px;height:40px;flex:none;border-radius:50%;border:1.5px solid var(--line);background:#fff;display:grid;place-items:center;overflow:hidden;position:relative}
  ul.ls .lo img{width:86%;height:86%;object-fit:contain}
  ul.ls .lo .ck{right:-4px;top:-4px;width:18px;height:18px}
  ul.ls .lo .ck svg{width:10px;height:10px}
  ul.ls b{display:block;font:700 15px Inter,sans-serif}
  ul.ls span{display:block;color:var(--muted);font-size:13px;margin-top:1px}
  ul.ls .ini{font:800 13px 'Bricolage Grotesque',sans-serif;color:#e0442a}
  .nomap{padding:14px;border:1.5px dashed var(--line);border-radius:12px;color:var(--muted)}
</style>
</head><body>
<header>
  <div class="top">
    <span class="wm"><img src="/brand/logo-mark.png" alt=""><b><span>BITE</span>BOOK</b></span>
    ${bookUrl ? `<a class="back" href="${esc(bookUrl)}">My coupon book</a>` : ''}
  </div>
  <h1>Plan Your Visits</h1>
  <p class="sub">Every spot in your coupon book. Tap a pin for the deal, address and directions.</p>
  <div class="prog"><span id="progTxt">${used} of ${rows.length} used</span><span class="bar"><i id="progBar" style="width:${rows.length ? Math.round((used / rows.length) * 100) : 0}%"></i></span></div>
</header>
<div class="wrap">
  ${mapped ? '<div id="map" aria-label="Map of every restaurant in your coupon book"></div>' : '<p class="nomap">The map is loading its pins. Check back in a minute.</p>'}
  <div class="tabs" role="tablist">
    <button type="button" class="on" data-f="all">All (${rows.length})</button>
    <button type="button" data-f="todo">Still to try (${rows.length - used})</button>
    <button type="button" data-f="used">Used (${used})</button>
  </div>
  <ul class="ls" id="ls"></ul>
</div>
<div id="card" hidden></div>
<script src="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js"></script>
<script>
(function () {
  var pts = ${JSON.stringify(rows).replace(/</g, '\\u003c')};
  var CK = '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  function e(x) { return String(x).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function ini(n) { return n.replace(/^The /, '').split(/\\s+/).filter(function (w) { return /^[A-Za-z]/.test(w); }).slice(0, 2).map(function (w) { return w[0]; }).join('').toUpperCase(); }
  function face(p) { return p.lg ? '<img src="' + e(p.lg) + '" alt="">' : '<span class="ini">' + e(ini(p.n)) + '</span>'; }
  var m = null, markers = [], sel = -1, first = true, bounds = [], z0 = null, filt = 'all';
  var card = document.getElementById('card'), ls = document.getElementById('ls');

  function size() { var z = m.getZoom(), s = z >= 13 ? 56 : z >= 12 ? 44 : z >= 11 ? 36 : 30; return z0 != null && z > z0 ? Math.round(s * 1.15) : s; }
  function icon(i) {
    var p = pts[i], s = size(), on = i === sel;
    var dl = first ? ' drop" style="animation-delay:' + Math.round(Math.random() * 160) + 'ms' : '';
    return L.divIcon({ className: '', iconSize: [s, s], iconAnchor: [s / 2, Math.round(s * 1.21)],
      html: '<div class="bpw' + (on ? ' on' : '') + (p.u ? ' used' : '') + dl + '">' + (p.u ? '<span class="ck">' + CK + '</span>' : '') +
        '<div class="bp" style="width:' + s + 'px;height:' + s + 'px"><span class="f">' + face(p) + '</span></div></div>' });
  }
  function redraw(i) { if (markers[i]) { markers[i].setIcon(icon(i)); markers[i].setZIndexOffset(i === sel ? 1000 : 0); } }

  // The card: deal, address, Directions, coupon. A used coupon shows a green check; tapping it offers the review.
  function showCard(i, review) {
    if (i < 0) { card.hidden = true; card.innerHTML = ''; return; }
    var p = pts[i];
    var h = '<div class="cd"><button type="button" class="x" aria-label="Close">×</button>' +
      '<div class="hd"><span class="lo">' + face(p) + '</span><div><b class="nm">' + e(p.n) + '</b>' + (p.a ? '<div class="ar">' + e(p.a) + '</div>' : '') + '</div></div>';
    if (p.u) {
      h += '<button type="button" class="usedbtn" id="usedBtn"><span class="ck">' + CK + '</span><span>Coupon used' + (p.u !== 'yes' ? ' on ' + e(p.u) : '') + '<small>Tap to leave them a review</small></span></button>';
      if (review) h += '<a class="rv" href="' + e(p.rv) + '">Leave them a review</a>';
    } else {
      h += '<div class="dl">' + e(p.d) + '</div>';
    }
    h += (p.ad ? '<div class="ad">📍 ' + e(p.ad) + '</div>' : '') +
      '<div class="row"><a href="' + e(p.dir) + '" target="_blank" rel="noopener">Directions</a>' +
      (p.u ? '' : '<a class="pri" href="' + e(p.cp) + '">Open coupon</a>') + '</div></div>';
    card.innerHTML = h; card.hidden = false;
    card.querySelector('.x').onclick = function () { pick(-1); };
    var ub = document.getElementById('usedBtn');
    if (ub) ub.onclick = function () { showCard(i, true); };
  }
  function pick(i, fromList, review) {
    var old = sel; sel = i;
    if (m) { redraw(old); redraw(i); }
    showCard(i, review);
    if (i < 0 || !m || !markers[i]) return;
    if (fromList) { document.getElementById('map').scrollIntoView({ behavior: 'smooth', block: 'start' }); m.setView(markers[i].getLatLng(), Math.max(m.getZoom(), 14), { animate: true }); }
    else { var pt = m.latLngToContainerPoint(markers[i].getLatLng()), hgt = document.getElementById('map').clientHeight; if (pt.y > hgt - 60 || pt.y < 90) m.panTo(markers[i].getLatLng()); }
  }

  function list() {
    ls.innerHTML = pts.map(function (p, i) {
      if ((filt === 'todo' && p.u) || (filt === 'used' && !p.u)) return '';
      return '<li><button type="button" data-i="' + i + '"><span class="lo">' + face(p) + (p.u ? '<span class="ck">' + CK + '</span>' : '') + '</span>' +
        '<span style="flex:1;margin:0"><b>' + e(p.n) + '</b><span>' + e(p.u ? 'Used' + (p.u !== 'yes' ? ' ' + p.u : '') + (p.a ? ' · ' + p.a : '') : p.d) + '</span></span></button></li>';
    }).join('') || '<li style="padding:14px 6px;color:#6b5d50">' + (filt === 'used' ? 'No coupons used yet. Pick a spot on the map!' : 'You’ve used every coupon. Nice work!') + '</li>';
  }
  ls.addEventListener('click', function (ev) { var b = ev.target.closest('button[data-i]'); if (b) pick(+b.dataset.i, true); });
  document.querySelectorAll('.tabs button').forEach(function (b) {
    b.addEventListener('click', function () {
      document.querySelectorAll('.tabs button').forEach(function (x) { x.classList.toggle('on', x === b); });
      filt = b.dataset.f; list();
      markers.forEach(function (mk, i) { if (mk) mk.setOpacity((filt === 'todo' && pts[i].u) || (filt === 'used' && !pts[i].u) ? 0.25 : 1); });
    });
  });
  list();

  if (!window.L || !document.getElementById('map')) return;
  m = L.map('map', { scrollWheelZoom: true, tap: true });
  m.attributionControl.setPrefix(false);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(m);
  pts.forEach(function (p, i) { if (typeof p.lat === 'number') { markers[i] = L.marker([p.lat, p.lng], { title: p.n, riseOnHover: true }); bounds.push([p.lat, p.lng]); } });
  m.fitBounds(bounds, { padding: [30, 30], maxZoom: 13 });
  z0 = m.getZoom();
  markers.forEach(function (mk, i) { if (!mk) return; mk.setIcon(icon(i)).addTo(m); mk.on('click', function () { pick(sel === i ? -1 : i); }); });
  first = false;
  m.on('zoomend', function () { markers.forEach(function (mk, i) { if (mk) mk.setIcon(icon(i)); }); });
  m.on('click', function () { if (sel >= 0) pick(-1); });
  // Buttons: back to every spot, and "near me" (asks for location only when tapped)
  var Btns = L.Control.extend({ options: { position: 'topright' }, onAdd: function () {
    var box = L.DomUtil.create('div', 'leaflet-bar');
    box.style.border = '0'; box.style.display = 'grid'; box.style.gap = '6px';
    var all = L.DomUtil.create('button', 'mbtn', box); all.type = 'button'; all.title = 'Show every spot'; all.setAttribute('aria-label', 'Show every spot');
    all.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
    var me = L.DomUtil.create('button', 'mbtn', box); me.type = 'button'; me.title = 'Near me'; me.setAttribute('aria-label', 'Show where I am');
    me.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2" fill="currentColor"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4"/></svg>';
    L.DomEvent.disableClickPropagation(box);
    L.DomEvent.on(all, 'click', function () { pick(-1); m.fitBounds(bounds, { padding: [30, 30], maxZoom: 13 }); });
    var dot = null;
    L.DomEvent.on(me, 'click', function () {
      if (!navigator.geolocation) return;
      navigator.geolocation.getCurrentPosition(function (pos) {
        var ll = [pos.coords.latitude, pos.coords.longitude];
        if (dot) dot.setLatLng(ll); else dot = L.marker(ll, { icon: L.divIcon({ className: '', iconSize: [16, 16], html: '<div class="me"></div>' }), interactive: false, zIndexOffset: -100 }).addTo(m);
        m.setView(ll, 13);
      }, function () {}, { enableHighAccuracy: false, timeout: 8000 });
    });
    return box; } });
  new Btns().addTo(m);
})();
</script>
</body></html>`;
}
