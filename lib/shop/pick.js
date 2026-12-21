// Pick-a-deal lead page (built for Meta Leads ads, Dec 10, 2026): getbitebook.com/pick/<event>/<city>
//   GET  /pick/<event>/<city>  -> map of the live deals (Sam, Dec 16: the map is the main way to pick; logo pins, tap one ->
//                                 card at the bottom with a wing photo, the deal and "Claim free deal"; tap it again or double-tap
//                                 -> claim form), then every deal under it in a random order. No area drop-down (the map still
//                                 opens on the visitor's likely area from middleware.js).
//   POST /api/pick             -> { city, restaurant, area, source, name, phone, email }
//                                 -> saves the pick (a spins row with page = 'pick') and claims it exactly like a spin
//                                    win (lib/shop/spin.js doClaim): same free coupon, GHL texts, follow-ups, Meta Lead,
//                                    Slack lead, then the same spin-winner price on the full book.
// Will, Dec 17: headline "Pick a wing deal. It's on us. Seriously."; both buttons say "Get my free deal" (were "Pick this one" / "This is the one for me").
// Will, Dec 16: a Recenter button on the map;
// a note from Will at the top, in his own words, and a "Get the whole book" button under the deals; and a layout test: half the visitors get the map
// only, half get the map plus the list of deals (picked in visits.js, page_visits.form_arm a = list, b = map only;
// each claim logs layout 'list' or 'map' in its free_coupon event).
// One free coupon per phone number per event and city, shared with the spin page (a person can't get one from each).
// Area: "Near: <area>" drop-down (lib/spin-areas.js, same areas as the spin area page). middleware.js pre-selects the
// visitor's likely area from Vercel's rough-location headers (?near=<area>), so each area's page is cached on its own.
// Pile-ups (Sam, Dec 10): a Slack heads-up when one restaurant reaches PICK_HEADS_UP picks, and at PICK_CAP the deal
// comes off this page (it stays on the spin wheel). Counts only picks from this page.
// Pages must not get slower: everything is worked out when the page is built (saved pins, saved photos), CDN-cached.
import { EVENTS, CITIES, SUPPORT_EMAIL, eventWindow, spinPriceCents, fullPriceCents } from '../config.js';
import { esc } from '../html.js';
import { pickSpin, pickCounts, pickLists, PICK_CAP, PICK_HEADS_UP } from '../freecoupon.js';
import { restaurantsFor, loadLineups } from '../restaurants.js';
import { liveLineup, sheetPhotos } from '../sheet.js';
import { logEvent, query } from '../db.js';
import { passportBySlug, couponSlug } from '../passports.js';
import { restaurantById } from '../restaurants.js';
import { logoSrc } from '../logos.js';
import { post as slackPost } from '../slack.js';
import { signupsFor, estimatedValue } from '../signups.js';
import { areasFor, ANYWHERE } from '../spin-areas.js';
import { pinFor } from '../pins.js';
import { visitScript } from './visits.js';
import { cleanEmail, emailLooksValid, emailSuggestion } from '../email-check.js';
import { wingPhoto } from './pages.js';
import { CSS, head, topBar, doClaim, SPIN_EVENT } from './spin.js';

const WWW = 'https://www.getbitebook.com';
const SHOWN = 8; // deals shown for the area before "See all" (Sam, Dec 10)
const money = (cents) => `$${(Number(cents || 0) / 100).toFixed(Number(cents) % 100 ? 2 : 0)}`;
const js = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
const ended = (city, ev) => new Date() >= eventWindow(city.id, ev.id).end;

function roughGeo(req) {
  const h = (req && req.headers) || {};
  const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
  let cityName = String(h['x-vercel-ip-city'] || '');
  try { cityName = decodeURIComponent(cityName); } catch (_) {}
  return { lat: num(h['x-vercel-ip-latitude']), lng: num(h['x-vercel-ip-longitude']),
    city: cityName.slice(0, 80) || null, postal: String(h['x-vercel-ip-postal-code'] || '').slice(0, 12) || null };
}

// Slack heads-up for pile-ups: SLACK_EVENT_WEBHOOK (#wings-december, the current event's channel) once it's set
// in Vercel; until then the leads channel.
function pileUpPing(text) {
  return slackPost(process.env.SLACK_EVENT_WEBHOOK ? 'SLACK_EVENT_WEBHOOK' : 'SLACK_LEADS_WEBHOOK', text);
}

// ---------------------------------------------------------------- swap (Sam/Will, Dec 15)
// Day 8, a spin lead who hasn't used their coupon replies SWAP and gets /pick/<event>/<city>?swap=<their coupon slug>.
// They tap another spot and their own coupon switches to it: same coupon link, nothing to fill in.
// Once per coupon, only while it's unused, same pile-up limit as the pick page. Every swap posts to Slack.
let swapCols = null;
const ensureSwapCols = () => (swapCols ||= query(`ALTER TABLE passports ADD COLUMN IF NOT EXISTS swapped_at timestamptz, ADD COLUMN IF NOT EXISTS swapped_from text`).catch(() => { swapCols = null; }));
export async function swapState(slug, ev, city) {
  const p = await passportBySlug(slug).catch(() => null);
  if (!p || p.source !== 'free' || p.city !== city.id || (p.event || '') !== ev.id || p.voided_at) return { ok: false, why: 'not_found' };
  if (p.swapped_at) return { ok: false, why: 'already_swapped', p };
  const used = await query(`SELECT 1 FROM coupons WHERE passport_id = $1 AND redeemed_at IS NOT NULL LIMIT 1`, [p.id]);
  if (used.length) return { ok: false, why: 'used', p };
  return { ok: true, p, current: restaurantById(p.free_restaurant) };
}
async function doSwap(req, res, b, ev, city) {
  await ensureSwapCols();
  const st = await swapState(String(b.swap || ''), ev, city);
  if (!st.ok) return res.status(400).json({ error: st.why === 'already_swapped' ? 'You already swapped your coupon once.' : st.why === 'used' ? 'Your coupon has already been used.' : 'We couldn’t find your coupon. Text us and we’ll sort it out.' });
  const r = restaurantsFor(city.id, ev.id).find((x) => x.id === String(b.restaurant || ''));
  if (!r || r.id === st.p.free_restaurant) return res.status(400).json({ error: 'That deal just left the lineup. Pick another one!', gone: true });
  const counts = await pickCounts(city.id, ev.id);
  if ((counts.get(r.id) || 0) >= PICK_CAP) return res.status(400).json({ error: 'That deal is all claimed. Pick another one!', gone: true });
  const done = await query(`UPDATE passports SET free_restaurant = $2, swapped_at = now(), swapped_from = free_restaurant
    WHERE id = $1 AND swapped_at IS NULL RETURNING id`, [st.p.id, r.id]);
  if (!done.length) return res.status(400).json({ error: 'You already swapped your coupon once.' });
  await query(`UPDATE coupons SET restaurant_id = $2 WHERE passport_id = $1 AND redeemed_at IS NULL`, [st.p.id, r.id]);
  await logEvent('coupon_swap', { city: city.id, event: ev.id, passport: st.p.id, from: st.p.free_restaurant, to: r.id });
  await slackPost('SLACK_LEADS_WEBHOOK', `:repeat: *Coupon swap – ${city.name}*\n${String(st.p.name || '').split(' ')[0]} swapped *${st.current?.name || st.p.free_restaurant}* for *${r.name}*.`).catch(() => {});
  return res.status(200).json({ ok: true, name: r.name, deal: r.short || r.deal, link: `/coupon/${couponSlug(st.p)}` });
}
function swapScript(st) {
  const cur = st.current || {};
  return `<style>.pc .go{font-size:0}.pc .go::after{content:'Tap to swap';font-size:14px}
.pc[data-id=${JSON.stringify(cur.id || '')}]{display:none}.pcb{font-size:0!important}.pcb::after{content:'Tap to swap';font-size:16px}#mine{display:none!important}#wNote{display:none!important}</style>
<script>(function(){var SLUG=${js(st.p ? couponSlug(st.p) : '')},CUR=${js(cur.name || 'your spot')},busy=false;
var h=document.getElementById('pH1'),l=document.getElementById('pLede');
if(h){h.textContent='Pick a new spot.';if(window.bbFitH1)bbFitH1()}if(l)l.textContent='Tap a deal to swap your '+CUR+' coupon for it. You can swap once.';
document.addEventListener('click',function(e){var b=e.target.closest&&e.target.closest('.pc,.pcb');if(!b||!b.dataset.id)return;e.stopImmediatePropagation();e.preventDefault();
if(busy)return;
busy=true;fetch('/api/pick',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({swap:SLUG,city:${js(st.city)},restaurant:b.dataset.id})})
.then(function(r){return r.json()}).then(function(d){busy=false;if(!d.ok){alertBox(d.error||'Something went wrong. Please try again.');if(d.gone)b.style.display='none';return}
var m=document.querySelector('.phero');m.innerHTML='<h1>Done! \\u2705</h1><p style="font-size:1.1rem;margin-top:10px">Your coupon is now <b>'+esc(d.deal)+'</b> at <b>'+esc(d.name)+'</b>.</p><p style="margin-top:14px"><a class="cta" href="'+d.link+'" style="display:inline-block;padding:14px 20px;background:#d9472b;color:#fff;border:2.5px solid #1a1a1a;border-radius:12px;font-weight:800;text-decoration:none">Open my coupon \\u2192</a></p>';
Array.prototype.forEach.call(document.querySelectorAll('.pgrid,.near,.seeall2,.pmap,.lh'),function(x){x.style.display='none'});window.scrollTo(0,0)})
.catch(function(){busy=false;alertBox('Something went wrong. Please try again.')})},true);
function esc(t){return String(t).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function alertBox(t){var p=document.querySelector('.phero p');if(p){p.textContent=t;p.style.color='#d9472b'}}
})();</script>`;
}
function swapDeadPage(why) {
  const msg = why === 'already_swapped' ? 'You already swapped your coupon once, so it stays as it is.' : why === 'used' ? 'Your coupon has already been used, so it can’t be swapped.' : 'We couldn’t find your coupon. Text us back and we’ll sort it out.';
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>BiteBook</title></head><body style="font-family:Arial,sans-serif;padding:40px 20px;max-width:480px;margin:auto"><h2>BiteBook</h2><p style="font-size:17px;line-height:1.5">${esc(msg)}</p></body></html>`;
}

async function api(req, res) {
  const b = req.body || {};
  const ev = EVENTS[SPIN_EVENT];
  const city = CITIES[String(b.city || '')];
  if (!city || !ev.cities.includes(city.id)) return res.status(400).json({ error: 'That city isn’t part of this event.' });
  try {
    if (ended(city, ev)) return res.status(400).json({ error: `${ev.name} has ended. Follow @${city.instagram} for the next one!` });
    if (b.swap) return await doSwap(req, res, b, ev, city);
    const r = restaurantsFor(city.id, ev.id).find((x) => x.id === String(b.restaurant || ''));
    if (!r) return res.status(400).json({ error: 'That deal just left the lineup. Pick another one!', gone: true });
    const counts = await pickCounts(city.id, ev.id);
    if ((counts.get(r.id) || 0) >= PICK_CAP) return res.status(400).json({ error: 'That deal is all claimed. Pick another one!', gone: true });
    const area = areasFor(city.id).some((a) => a.id === b.area) ? b.area : ANYWHERE;
    // Basic checks first, so a typo doesn't leave an unclaimed pick behind (doClaim checks again)
    if (!String(b.name || '').trim()) return res.status(400).json({ error: 'Please enter your first name.', field: 'name' });
    if (String(b.phone || '').replace(/\D/g, '').length < 10) return res.status(400).json({ error: 'Please enter a valid mobile number. We text your coupon to it.', field: 'phone' });
    if (!emailLooksValid(cleanEmail(b.email))) return res.status(400).json({ error: 'Check your email. It looks incomplete.', field: 'email' });
    const s = await pickSpin({ cityId: city.id, eventId: ev.id, restaurantId: r.id, source: b.source, geo: roughGeo(req), area });
    if (!s) return res.status(400).json({ error: 'That deal just left the lineup. Pick another one!', gone: true });
    const after = async (p, rest, test) => {
      if (test) return;
      const n = (await pickCounts(city.id, ev.id)).get(rest.id) || 0;
      if (n === PICK_HEADS_UP) await pileUpPing(`:eyes: *Pick page heads-up – ${city.name}*\n*${rest.name}* has been picked ${n} times on the pick-a-deal page. It comes off that page at ${PICK_CAP}.`);
      if (n === PICK_CAP) await pileUpPing(`:no_entry: *Pick page – ${city.name}*\n*${rest.name}* reached ${n} picks and is now off the pick-a-deal page (still on the spin wheel).`);
    };
    const layout = ['map', 'list', 'list-note', 'list-nonote'].includes(b.layout) ? b.layout : 'list';
    return await doClaim(req, res, { ...b, spinId: s.id, arm: 'a' }, ev, city, { from: 'Pick a deal', page: 'pick', after, logExtra: { layout } });
  } catch (e) {
    console.error(e);
    await logEvent('free_coupon_error', { city: city.id, step: 'pick', error: String(e.message || e).slice(0, 300) });
    return res.status(500).json({ error: 'Something went wrong. Please try again in a minute.' });
  }
}

// ---------------------------------------------------------------- page

const PICK_CSS = `
.phero{padding:18px 0 0}
.phero h1{text-align:left;margin:0;max-width:none;font-size:min(8.4vw,2.4rem);line-height:1.08;white-space:normal}
.phero p{margin:8px 0 0;font-size:1rem;color:var(--ink-soft)}
.near{position:relative;margin-top:12px}
.near select{width:100%;height:50px;border:2.5px solid var(--ink);border-radius:12px;background:var(--cream);padding:0 44px 0 14px;font:600 16px Inter,sans-serif;color:var(--ink);-webkit-appearance:none;appearance:none}
.near svg{position:absolute;right:16px;top:16px;pointer-events:none}
.pgrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:14px}
@media(min-width:640px){.pgrid{grid-template-columns:repeat(3,minmax(0,1fr))}}
.pc{all:unset;box-sizing:border-box;cursor:pointer;display:flex;flex-direction:column;background:var(--cream);border:2.5px solid var(--ink);border-radius:14px;overflow:hidden;-webkit-tap-highlight-color:transparent;transition:transform .12s ease}
.pc:active{transform:scale(.97)}
.pc:focus-visible{outline:3px solid var(--gold);outline-offset:2px}
.pc .im{aspect-ratio:4/3;background:var(--gold) center/cover no-repeat;border-bottom:2.5px solid var(--ink)}
.pc .tx{padding:9px 10px 10px;flex:1}
.pc b{display:block;font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:15px;line-height:1.15}
.pc span{display:block;font-size:13px;line-height:1.3;color:var(--ink-soft);margin-top:3px}
.pc .go{min-height:48px;display:flex;align-items:center;justify-content:center;background:var(--tomato);border-top:2.5px solid var(--ink);color:var(--cream);font:800 15.5px 'Bricolage Grotesque',sans-serif;letter-spacing:.01em;margin:0;padding:0 6px;text-align:center}
.seeall2{display:block;width:100%;margin:18px 0 6px;background:none;border:none;font:700 16px Inter,sans-serif;color:var(--ink);text-decoration:underline;cursor:pointer;min-height:44px}
.mine{margin-top:14px;background:var(--gold);border:2.5px solid var(--ink);box-shadow:5px 5px 0 var(--ink);padding:12px 14px}
.mine .won{font-family:'Space Mono',monospace;font-size:.7rem;letter-spacing:.12em;text-transform:uppercase;font-weight:700}
.mine b{display:block;font-family:'Bricolage Grotesque',sans-serif;font-size:1.2rem;line-height:1.1;margin-top:2px}
.mine a{display:inline-block;margin-top:8px;font-weight:700}
.mine .buyall{display:block;box-sizing:border-box;width:calc(100% - 5px);margin-top:12px}
.backpick{display:block;width:100%;margin-top:4px;background:none;border:none;font:700 15px Inter,sans-serif;color:var(--ink-soft);cursor:pointer;min-height:44px}
.vline{text-align:center;font-weight:600;margin:-4px 0 12px;color:var(--ink-soft)}
.pfoot{padding:26px 0 30px;font-size:.85rem;color:var(--ink-soft)}
#mUp .tick{margin-top:16px;margin-bottom:14px}
#mUp .grid4{margin-bottom:2px}
/* map (Sam, Dec 16): pins and colours from the map preview; no radius ring, no buy bar, no directions */
.pmap{position:relative;margin:14px calc(50% - 50vw) 0;height:min(54vh,560px);min-height:320px;border-top:2.5px solid var(--ink);border-bottom:2.5px solid var(--ink);background:#efe3cc}
@media(min-width:720px){.pmap{margin-inline:0;border:2.5px solid var(--ink);border-radius:16px;overflow:hidden}}
#pmap{position:absolute;inset:0}
#pmap .leaflet-tile-pane{filter:grayscale(1) sepia(.5) saturate(1.25) brightness(1.04) contrast(.9)}
#pmap .leaflet-control-attribution{font-size:9px;background:rgba(248,239,221,.7)}
.mhint{position:absolute;left:50%;top:10px;transform:translateX(-50%);z-index:500;background:var(--ink);color:var(--cream);font:700 13px Inter,sans-serif;padding:7px 12px;border-radius:999px;pointer-events:none;white-space:nowrap}
.tp{position:relative;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:#fff;border:2px solid #1c140f;box-shadow:-2px 2px 0 #1c140f;transition:transform .12s ease}
.tp .f{position:absolute;inset:2px;border-radius:50%;overflow:hidden;transform:rotate(45deg);background:#fff;display:grid;place-items:center;font:800 12px 'Bricolage Grotesque',sans-serif;color:#e0442a}
.tp .f img{position:absolute;left:5%;top:5%;width:90%!important;height:90%!important;max-width:none!important;object-fit:contain}
.on .tp{border-color:#f26b1d;transform:rotate(-45deg) scale(1.15);box-shadow:0 0 0 5px rgba(242,107,29,.3),-2px 2px 0 #1c140f}
.mcard{position:absolute;left:10px;right:10px;bottom:10px;z-index:600;display:grid;grid-template-columns:84px minmax(0,1fr);gap:12px;align-items:center;background:#fff;border:2.5px solid var(--ink);border-radius:14px;padding:8px}
.mcard[hidden]{display:none}
.mcard .im{position:relative;width:84px;height:84px;border-radius:10px;background:var(--gold) center/cover no-repeat;border:2px solid var(--ink)}
.mcard b{display:block;font:800 16px/1.15 'Bricolage Grotesque',sans-serif;padding-right:26px}
.mcard .dl{font:700 14px/1.25 Inter,sans-serif;color:#d9530c;margin:3px 0 8px}
.mcard .pcb{display:flex;align-items:center;justify-content:center;width:100%;min-height:48px;border:2.5px solid var(--ink);border-radius:10px;background:var(--tomato);color:var(--cream);font:800 17px 'Bricolage Grotesque',sans-serif;cursor:pointer;box-shadow:0 4px 0 var(--ink)}
.mcard .pcb:active{transform:translateY(3px);box-shadow:0 1px 0 var(--ink)}
.mcard .mx{position:absolute;right:4px;top:2px;width:36px;height:36px;border:0;background:none;font:700 22px/1 Inter,sans-serif;color:var(--ink-soft);cursor:pointer}
.lh{font:800 1.3rem/1.1 'Bricolage Grotesque',sans-serif;margin:22px 0 0}
/* recenter (Will, Dec 16): under the zoom buttons, back to where the map opened */
.mre{position:absolute;right:10px;top:84px;z-index:500;height:34px;padding:0 10px;border:2px solid rgba(0,0,0,.25);border-radius:6px;background:#fff;font:700 13px Inter,sans-serif;color:var(--ink);cursor:pointer;background-clip:padding-box}
.mre span{font-size:16px;vertical-align:-1px}
/* note from Will + buy the whole book (Will, Dec 16) */
.wnote{margin-top:10px;background:#fff;border:2px solid var(--ink);border-radius:12px;padding:12px 14px 10px}
.wnote[hidden]{display:none}
.wnote h2{font:800 1.15rem/1.15 'Bricolage Grotesque',sans-serif;margin:0 0 6px}
.phero .wnote p{margin:0 0 7px;font-size:.95rem;line-height:1.4;color:var(--ink)}
.phero .wnote .sig{margin:2px 0 0;font-weight:700;color:var(--ink-soft)}
.wbuy{margin-top:18px;text-align:center}
.wbuy p{margin:0 0 10px;font-weight:600;line-height:1.4}
/* bottom buy button = the sales page's buy button (pages.js .ticket-btn), Will Dec 17 */
.ticket-btn{position:relative;overflow:hidden;display:flex;flex-direction:row;align-items:center;justify-content:center;gap:12px;padding:19px 26px;width:100%;border:0;border-radius:14px;text-decoration:none;
  background:linear-gradient(180deg,#ff8a1f 0%,#f26a0a 55%,#e35d04 100%);color:#fff;text-align:center;
  box-shadow:0 6px 0 #a94300,0 12px 22px rgba(226,93,4,.38);transition:transform .12s ease,box-shadow .12s ease,filter .12s ease}
.ticket-btn .tb-label{font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:clamp(1.45rem,6.2vw,1.65rem);line-height:1;color:#fff;white-space:nowrap;letter-spacing:.01em;text-shadow:0 1px 1px rgba(90,30,0,.45)}
.ticket-btn .go{font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.5rem;line-height:1;color:#fff;text-shadow:0 1px 1px rgba(90,30,0,.45)}
.ticket-btn:hover,.ticket-btn:focus-visible{filter:brightness(1.06);box-shadow:0 6px 0 #a94300,0 14px 26px rgba(226,93,4,.45)}
.ticket-btn:focus-visible{outline:3px solid var(--ink);outline-offset:3px}
.ticket-btn:active{transform:translateY(5px);box-shadow:0 1px 0 #a94300,0 4px 10px rgba(226,93,4,.3)}
.ticket-btn::after{content:'';position:absolute;top:0;bottom:0;left:-60%;width:40%;background:linear-gradient(100deg,rgba(255,255,255,0) 0%,rgba(255,255,255,.38) 50%,rgba(255,255,255,0) 100%);transform:skewX(-18deg);animation:bb-shine 4.5s ease-in-out 1.2s infinite;pointer-events:none}
@keyframes bb-shine{0%{left:-60%}22%{left:130%}100%{left:130%}}
@media (prefers-reduced-motion: reduce){.ticket-btn::after{animation:none;display:none}}
/* layout test (Will, Dec 16): half the visitors get the map only (visits.js picks it; ?layout=map / ?layout=list forces one) */
.pk-map .lh,.pk-map #grid,.pk-map #seeAll{display:none!important}
.pk-map .wbuy{margin-top:22px}
/* note test (Will, Dec 18): everyone gets map + list; half see Will's note (arm c), half don't (arm d, class pk-nonote) */
.pk-nonote #wNote{display:none!important}
`;

function pickPage(ev, city, near, live, photos, counts) {
  const full = (r) => (counts.get(r.id) || 0) >= PICK_CAP;
  const lists = pickLists(city.id, ev.id, full);
  const areas = areasFor(city.id);
  // an area with no deals on the map yet (e.g. pins still loading) falls back to every deal
  const area = lists[near] && lists[near].length ? near : ANYWHERE;
  // Area line for the claim sheet ("at Sexy Pizza · North Capitol Hill"): the list/map's area for that location
  const areaOf = new Map(((live && live.locations) || []).map((l) => [String(l.name || '').toLowerCase(), l.area || '']));
  const deals = new Map();
  for (const list of Object.values(lists)) for (const r of list) {
    if (deals.has(r.id)) continue;
    const ph = wingPhoto(city.id, r, photos);
    const img = ph ? (/^\/img\/p\//.test(ph.img) ? ph.img + (ph.img.includes('?') ? '&' : '?') + 'c=m' : ph.img) : '';
    deals.set(r.id, { id: r.id, n: r.name, d: r.short || r.deal, img, big: ph ? ph.img : '', pos: (ph && ph.pos) || '50% 50%',
      a: areaOf.get(r.name.toLowerCase()) || '', logo: logoSrc(r.city, [r.name, r.sheetName], r.logo) || null });
  }
  // Map pins: every live location with a saved pin (multi-location restaurants get one pin per location)
  for (const r of restaurantsFor(city.id, ev.id)) {
    if (full(r)) continue;
    const pin = pinFor({ placeId: r.placeId, address: r.sheetAddress || r.address, sheetName: r.sheetName || r.name, city: r.city });
    if (!pin) continue;
    if (!deals.has(r.id)) {
      const ph = wingPhoto(city.id, r, photos);
      const img = ph ? (/^\/img\/p\//.test(ph.img) ? ph.img + (ph.img.includes('?') ? '&' : '?') + 'c=m' : ph.img) : '';
      deals.set(r.id, { id: r.id, n: r.name, d: r.short || r.deal, img, big: ph ? ph.img : '', pos: (ph && ph.pos) || '50% 50%',
        a: areaOf.get(r.name.toLowerCase()) || '', logo: logoSrc(r.city, [r.name, r.sheetName], r.logo) || null });
    }
    deals.get(r.id).ll = [Math.round(pin.lat * 1e5) / 1e5, Math.round(pin.lng * 1e5) / 1e5];
  }
  const centers = Object.fromEntries(areas.map((a) => [a.id, [a.lat, a.lng, a.miles || 4]]));
  const order = Object.fromEntries(Object.entries(lists).map(([k, v]) => [k, v.map((r) => r.id)]));
  const total = order[ANYWHERE].length;
  const fallbackList = ev.id === 'wings' ? signupsFor(city.id) : [];
  const dealCount = live?.stats.count || fallbackList.length || total;
  const dealValue = Math.floor((live?.stats.value || (ev.id === 'wings' ? estimatedValue(city.id) : 0)) / 10) * 10;
  const price = money(fullPriceCents(ev));
  const countLike = dealCount >= 10 ? String(Math.floor(dealCount / 5) * 5) : String(dealCount); // as in "like 35" 
  const deal = money(spinPriceCents(ev));
  // Only a real discount gets the crossed-out price and the countdown (Will, Dec 16: one $9.99 price)
  const hasDeal = spinPriceCents(ev) < fullPriceCents(ev);
  const url = `${WWW}/pick/${ev.slug}/${city.id}`;
  const card = (d, i) => `<button type="button" class="pc" data-id="${esc(d.id)}"><div class="im" style="background-image:url(${esc(JSON.stringify(d.img))});background-position:${esc(d.pos)}" role="img" aria-label="Wings at ${esc(d.n)}"></div><div class="tx"><b>${esc(d.n)}</b><span>${esc(d.d)}</span></div><div class="go" aria-hidden="true">Get my free deal →</div></button>`;
  const first = order[area].slice(0, SHOWN).map((id) => deals.get(id));
  const opt = (id, name) => `<option value="${esc(id)}"${id === area ? ' selected' : ''}>${esc(name)}</option>`;

  return `${head({ title: `Pick Your Free ${ev.name} Deal | BiteBook`, desc: `Pick a free ${ev.food} deal at a local restaurant near you. We text you the coupon. Good ${ev.datesLabel}.`, url,
    extra: `<style>${PICK_CSS}</style>` })}
<body>
${visitScript}
${topBar(ev)}
<main>
  <div class="wrap">
    <div class="phero">
      <!-- Will, Dec 16: the headline is the top of his note, so the map sits higher; it wraps to two lines on phones -->
      <h1 id="pH1"><span class="swap">Pick a ${esc(ev.food)} deal.</span><br> It’s on us. Seriously.</h1>
      <script>window.bbFitH1=function(){};</script>
      <!-- Will, Dec 16: his note goes at the top, in his own words (BiteBook voice: real people, not corporate) -->
      <div class="wnote" id="wNote">
        <p>We partnered with all these restaurants, and they want new people coming through the door.</p>
        <p>Hopefully, you love the one free ${esc(ev.food)} deal you get from us, and you want to buy the whole book, which, by the way, is only ${price}. There are like ${countLike} ${esc(ev.food)} deals in here, so it’s a pretty darn good offer.</p>
        <p>But I understand you probably want to get to know us a little bit better, so first deal’s on us. Enjoy.</p>
        <p class="sig">— Will, founder of BiteBook</p>
      </div>
      <p id="pLede">Tap a spot on the map. We text you the coupon.</p>
      <div class="mine" id="mine" hidden></div>
    </div>
    <div class="pmap" id="pmapBox">
      <div id="pmap" role="region" aria-label="Map of the ${esc(ev.food)} deals"></div>
      <div class="mhint" id="mHint">Tap a pin to see its deal</div>
      <button type="button" class="mre" id="mRe" aria-label="Recenter the map"><span aria-hidden="true">⌖</span> Recenter</button>
      <div class="mcard" id="mCard" hidden aria-live="polite">
        <div class="im" id="mcIm" role="img"></div>
        <div><b id="mcN"></b><div class="dl" id="mcD"></div><button type="button" class="pcb" id="mcGo">Get my free deal →</button></div>
        <button type="button" class="mx" id="mcX" aria-label="Close">×</button>
      </div>
    </div>
    <h2 class="lh">Or pick from the list</h2>
    <div class="pgrid" id="grid">${first.map(card).join('')}</div>
    <button type="button" class="seeall2" id="seeAll"${total > SHOWN ? '' : ' hidden'}>See all ${total} deals ↓</button>
    <div class="err" id="err" role="alert"></div>
    <!-- Will, Dec 16: a way to buy the whole book under the deals -->
    <div class="wbuy">
      <p>Want the whole book rather than just one deal? You can buy it right here.</p>
      <a class="ticket-btn" data-buy href="/${esc(ev.slug)}/${esc(city.id)}?src=pick-bottom"><span class="tb-label">Get Your Book</span><span class="go" aria-hidden="true">→</span></a>
    </div>
    <p class="pfoot">Coupons are good ${esc(ev.datesLabel)}, dine-in. One free coupon per person. Questions? <a href="mailto:${esc(SUPPORT_EMAIL)}">${esc(SUPPORT_EMAIL)}</a> · <a href="/terms">Terms</a></p>
  </div>
</main>

<!-- Claim sheet: the deal they tapped + where to text it -->
<div class="modal" id="mWin" role="dialog" aria-modal="true" aria-labelledby="winH">
  <div class="sheet">
    <button class="x" type="button" data-close aria-label="Close">×</button>
    <div class="hero1" id="winHero">
      <div class="ph" id="winPhoto" aria-hidden="true"><span>🍗</span></div>
      <div class="badge">Your pick</div>
      <div class="band" id="winBand"><span class="wlogo" id="winLogo" hidden><img id="winLogoImg" alt=""></span><h2 id="winH"></h2><div class="at" id="winAt"></div></div>
    </div>
    <form class="claim" id="claim" novalidate>
      <div class="ask">Where should we text your coupon?</div>
      <input type="text" name="name" placeholder="First name" autocomplete="given-name" aria-label="First name" required>
      <input type="tel" name="phone" placeholder="Mobile number" autocomplete="tel" inputmode="tel" aria-label="Mobile number" required>
      <input type="email" name="email" placeholder="Email" autocomplete="email" inputmode="email" aria-label="Email" required>
      <div class="err" id="cerr" role="alert" style="margin:0"></div>
      <button class="cta" id="claimBtn" type="submit">Text me my coupon →</button>
      <p class="fine">Good ${esc(ev.datesLabel)}. One free coupon per person. By claiming you agree to our <a href="/terms">terms</a>.</p>
      <button type="button" class="backpick" data-close>← Pick a different deal</button>
    </form>
  </div>
</div>

<!-- After claiming: the full book at the spin-winner price (same offer as the spin page) -->
<div class="modal" id="mUp" role="dialog" aria-modal="true" aria-labelledby="upH">
  <div class="sheet">
    <button class="x" type="button" data-close aria-label="Close">×</button>
    <div class="sent2" id="upSent">
      <span class="ok" aria-hidden="true">✓</span>
      <span><b id="upSentTitle">Your coupon is on its way!</b><span id="upSentText">Check your texts for your deal.</span> <a id="upSentLink" href="#" target="_blank" rel="noopener">Open it →</a></span>
    </div>
    <div id="upOffer">
      <h2 id="upH">${dealValue >= 50 ? `Get all $${dealValue}+ in ${esc(ev.food)} deals for` : `Get every ${esc(ev.food)} deal for`} <span id="upPrice">${hasDeal ? `<s>${price}</s> ` : ''}${deal}</span></h2>
      <p class="vline">Use about 2 deals and the book pays for itself.</p>
      <div class="grid4" id="upGrid"></div>
      <div class="tick" id="upTick" hidden><span aria-hidden="true">⏱</span> <span id="upTickText">Your price ends in</span> <b id="upClock"></b></div>
      <!-- no price on the button (Sam's copy rule); the price is in the headline above -->
      <button class="cta" id="upBuy" type="button">Get every deal →</button>
    </div>
    <div class="err" id="uerr" role="alert"></div>
    <button class="skip" type="button" id="upSkip">No thanks, just my free coupon</button>
  </div>
</div>

<script>
(function () {
  var CITY = ${js(city.id)}, EVENT = ${js(ev.id)}, SLUG = ${js(ev.slug)};
  var DEALS = ${js(Object.fromEntries(deals))};
  var ORDER = ${js(order)}, SHOWN = ${SHOWN}, AREA = ${js(area)}, ANY = ${js(ANYWHERE)}, CENTERS = ${js(centers)};
  var PRICE = ${spinPriceCents(ev) / 100};
  var LAYOUT = window.bbPickLayout === 'map' ? 'map' : (window.bbPickNote === 'off' ? 'list-nonote' : window.bbPickNote === 'on' ? 'list-note' : 'list');
  var LEAD_NAME = ${js(`${ev.name} free coupon · ${city.name}`)};
  var q = new URLSearchParams(location.search);
  var SOURCE = (q.get('utm_source') || q.get('src') || '') +
    (q.get('utm_content') ? '|a' + q.get('utm_content') : '') + (q.get('utm_campaign') ? '|c' + q.get('utm_campaign') : '');
  SOURCE = ('pick' + (SOURCE ? '-' + SOURCE : '')).replace(/[^\\w|.:-]/g, '').slice(0, 70);
  var grid = document.getElementById('grid'), seeAll = document.getElementById('seeAll'), sel = document.getElementById('area');
  var picked = null, coupon = null, offer = null, offerUntil = 0, tickT = null, all = false;
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function track(name, data, id) { try { if (window.bbTrack) bbTrack(name, data, id); } catch (_) {} }

  // ---- grid: the area's nearest deals first; "See all" adds every other deal (nearest first, then the rest)
  // List under the map (Sam, Dec 16): every deal in a random order, shuffled once per visit, so picks spread out
  var SHUF = ORDER[ANY].slice();
  for (var si = SHUF.length - 1; si > 0; si--) { var sj = Math.floor(Math.random() * (si + 1)), st = SHUF[si]; SHUF[si] = SHUF[sj]; SHUF[sj] = st; }
  function list() { return all ? SHUF : SHUF.slice(0, SHOWN); }
  function card(d) {
    var b = el('button', 'pc'); b.type = 'button'; b.dataset.id = d.id;
    var im = el('div', 'im'); im.style.backgroundImage = 'url(' + JSON.stringify(d.img) + ')'; im.style.backgroundPosition = d.pos;
    im.setAttribute('role', 'img'); im.setAttribute('aria-label', 'Wings at ' + d.n); b.appendChild(im);
    var tx = el('div', 'tx'); tx.appendChild(el('b', null, d.n)); tx.appendChild(el('span', null, d.d)); b.appendChild(tx);
    var go = el('div', 'go', 'Get my free deal →'); go.setAttribute('aria-hidden', 'true'); b.appendChild(go);
    return b;
  }
  function render() {
    grid.innerHTML = '';
    list().forEach(function (id) { if (DEALS[id]) grid.appendChild(card(DEALS[id])); });
    seeAll.hidden = all || ORDER[ANY].length <= SHOWN;
  }
  if (sel) sel.addEventListener('change', function () { AREA = sel.value; all = false; render(); frame(true); track('ViewContent', { content_name: 'pick area ' + AREA }); });
  seeAll.addEventListener('click', function () { all = true; render(); });
  render();
  grid.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('.pc'); if (!b) return;
    var d = DEALS[b.dataset.id]; if (!d) return;
    if (coupon) { document.getElementById('mine').scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    picked = d; winHero(d); open('mWin');
  });

  // ---- map (Sam, Dec 16): logo pins that grow as you zoom in (15% more than the preview's sizes once zoomed in);
  // tap a pin -> card at the bottom with a wing photo, the deal and "Claim free". No radius ring, no buy bar.
  var map = null, pinLayer = null, chosen = null, mCard = document.getElementById('mCard');
  // pins grow 15% with every zoom step in from where the map opened (Sam, Dec 16), up to 64 px
  var z0 = null;
  function pinSize() { return z0 == null ? 36 : Math.round(Math.min(64, 36 * Math.pow(1.15, Math.max(0, map.getZoom() - z0)))); }
  function initials(n) { return n.replace(/^The /, '').split(/\s+/).filter(function (w) { return /^[A-Za-z]/.test(w); }).slice(0, 2).map(function (w) { return w[0]; }).join('').toUpperCase(); }
  function pinIcon(d) {
    var s = pinSize(), on = chosen && chosen.id === d.id;
    var wrap = el('div', on ? 'on' : ''), tp = el('div', 'tp'), f = el('span', 'f');
    tp.style.width = tp.style.height = s + 'px';
    if (d.logo) { var im = el('img'); im.src = d.logo; im.alt = ''; f.appendChild(im); } else f.textContent = initials(d.n);
    tp.appendChild(f); wrap.appendChild(tp);
    return L.divIcon({ className: '', iconSize: [s, s], iconAnchor: [s / 2, Math.round(s * 1.21)], html: wrap });
  }
  function pins() {
    if (!map) return;
    pinLayer.clearLayers();
    Object.keys(DEALS).forEach(function (id) {
      var d = DEALS[id]; if (!d.ll) return;
      var on = chosen && chosen.id === id;
      var m = L.marker(d.ll, { icon: pinIcon(d), title: d.n, zIndexOffset: on ? 1000 : 0, riseOnHover: true }).addTo(pinLayer);
      m.on('click', function () { tapPin(d); });
      m.on('dblclick', function () { if (!chosen || chosen.id !== d.id) showCard(d); claim(d); });
    });
  }
  function claim(d) {
    if (coupon) { document.getElementById('mine').scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    picked = d; winHero(d); open('mWin');
  }
  function tapPin(d) {
    // second tap on the chosen pin (or a double-tap) opens the claim form (Sam, Dec 16)
    if (chosen && chosen.id === d.id && !mCard.hidden) { claim(d); return; }
    // the tapped pin is picked straight away (Sam, Dec 16); when other pins crowd it, the map also zooms in on it
    var p = map.latLngToContainerPoint(d.ll), close = 0;
    Object.keys(DEALS).forEach(function (id) { var o = DEALS[id]; if (o.ll && o.id !== d.id && map.latLngToContainerPoint(o.ll).distanceTo(p) < pinSize() * 0.8) close++; });
    showCard(d, !!close);
    if (close && map.getZoom() < 15) { map.once('moveend', function () { keepVisible(d); }); map.flyTo(d.ll, Math.min(map.getZoom() + 2, 16), { duration: .45 }); }
  }
  function keepVisible(d) {
    var sz = map.getSize(), pt = map.latLngToContainerPoint(d.ll), free = sz.y - mCard.offsetHeight - 20;
    if (pt.y > free - 10 || pt.y < 70 || pt.x < 30 || pt.x > sz.x - 30) map.panBy([pt.x - sz.x / 2, pt.y - (free / 2 + 30)], { duration: .35 });
  }
  function showCard(d, zooming) {
    chosen = d; pins();
    document.getElementById('mHint').hidden = true;
    var im = document.getElementById('mcIm');
    im.style.backgroundImage = d.img ? 'url(' + JSON.stringify(d.img) + ')' : ''; im.style.backgroundPosition = d.pos;
    im.setAttribute('aria-label', 'Wings at ' + d.n);
    document.getElementById('mcN').textContent = d.n;
    document.getElementById('mcD').textContent = d.d;
    document.getElementById('mcGo').dataset.id = d.id;
    mCard.hidden = false;
    // keep the tapped pin in view above the card
    if (!zooming) keepVisible(d);
    track('ViewContent', { content_name: 'pick pin ' + d.id });
  }
  document.getElementById('mcX').addEventListener('click', function () { mCard.hidden = true; chosen = null; pins(); });
  document.getElementById('mRe').addEventListener('click', function () { frame(true); });
  document.getElementById('mcGo').addEventListener('click', function () { var d = DEALS[this.dataset.id]; if (d) claim(d); });
  function frame(fly) {
    if (!map) return;
    var c = CENTERS[AREA], b;
    if (c) b = L.latLng(c[0], c[1]).toBounds(c[2] * 1609.34 * 1.6);
    else { var pts = []; Object.keys(DEALS).forEach(function (id) { if (DEALS[id].ll) pts.push(DEALS[id].ll); }); if (!pts.length) return; b = L.latLngBounds(pts).pad(.04); }
    if (fly) map.flyToBounds(b, { duration: .6 }); else map.fitBounds(b, { animate: false });
  }
  // no map (no pins, or the map library didn't load): map-only visitors get the list after all
  function noMap() { document.documentElement.classList.remove('pk-map'); }
  function buildMap() {
    var box = document.getElementById('pmapBox');
    if (!window.L || !Object.keys(DEALS).some(function (id) { return DEALS[id].ll; })) { box.hidden = true; noMap(); return; }
    map = L.map('pmap', { zoomControl: false, attributionControl: false, minZoom: 8, maxZoom: 17, zoomSnap: .5, tap: true });
    L.control.attribution({ prefix: false, position: 'bottomleft' }).addTo(map);
    L.control.zoom({ position: 'topright' }).addTo(map);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
    pinLayer = L.layerGroup().addTo(map);
    frame(false); z0 = map.getZoom(); pins();
    map.on('zoomend', pins);
  }
  (function loadMap() {
    var css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css'; document.head.appendChild(css);
    var sc = document.createElement('script'); sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js'; sc.onload = buildMap;
    sc.onerror = function () { document.getElementById('pmapBox').hidden = true; noMap(); }; document.head.appendChild(sc);
  })();

  // ---- pop-ups
  var lastFocus = null;
  function open(id) {
    lastFocus = document.activeElement;
    var m = document.getElementById(id); m.classList.add('on'); document.body.style.overflow = 'hidden';
    var f = m.querySelector('input,button.cta'); if (f && window.innerWidth > 560) setTimeout(function () { f.focus(); }, 250);
  }
  function close(id) {
    document.getElementById(id).classList.remove('on'); document.body.style.overflow = '';
    if (id === 'mUp') showMine();
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  Array.prototype.forEach.call(document.querySelectorAll('.modal'), function (m) {
    m.addEventListener('click', function (e) { var t = e.target; if (t === m || (t.closest && t.closest('[data-close]'))) close(m.id); });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    Array.prototype.forEach.call(document.querySelectorAll('.modal.on'), function (m) { close(m.id); });
  });
  function winHero(d) {
    document.getElementById('winH').textContent = d.d;
    document.getElementById('winAt').textContent = 'at ' + d.n + (d.a ? ' · ' + d.a : '');
    var wl = document.getElementById('winLogo'), wli = document.getElementById('winLogoImg');
    if (d.logo) { wli.src = d.logo; wli.alt = d.n + ' logo'; wl.hidden = false; } else wl.hidden = true;
    document.getElementById('winBand').classList.toggle('haslogo', !!d.logo);
    var ph = document.getElementById('winPhoto');
    if (d.big) { ph.style.backgroundImage = 'url(' + JSON.stringify(d.big) + '), url(' + JSON.stringify(d.img) + ')'; ph.style.backgroundPosition = d.pos; ph.classList.add('has'); }
    else { ph.style.backgroundImage = ''; ph.classList.remove('has'); }
  }

  // ---- remember a claim on this phone (the one-coupon-per-phone rule is on the server either way)
  var KEY = 'bb_pick:' + EVENT + ':' + CITY;
  function save(v) { try { v.at = Date.now(); localStorage.setItem(KEY, JSON.stringify(v)); } catch (_) {} }
  function load() { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (_) { return null; } }
  var BASE = '/pick/' + SLUG + '/' + CITY;
  function step(name) {
    try { history.pushState(null, '', BASE + '/' + name + location.search); } catch (_) { return; }
    if (window.fbq) window.fbq('track', 'PageView');
  }
  function showMine() {
    if (!coupon) return;
    var m = document.getElementById('mine'); m.innerHTML = '';
    m.appendChild(el('div', 'won', 'Your free coupon'));
    m.appendChild(el('b', null, coupon.deal));
    m.appendChild(el('div', null, coupon.restaurant));
    // QR code + Google Wallet first (Dec 21, Sam): getting the coupon into their wallet is the main goal now
    var cid = coupon.id || String(coupon.link || '').split('/book/')[1] || '';
    if (cid) {
      var qb = document.createElement('div'); qb.style.cssText = 'margin:12px 0 2px;text-align:center';
      var qi = document.createElement('img'); qi.src = '/qr/' + cid; qi.alt = 'Your coupon QR code'; qi.width = 150; qi.height = 150;
      qi.style.cssText = 'display:block;margin:0 auto;background:#fff;border:2px solid #1c140f;border-radius:10px;padding:6px';
      qb.appendChild(qi);
      var qc = document.createElement('div'); qc.textContent = 'Show this at the counter, or screenshot it'; qc.style.cssText = 'font-size:.8rem;margin-top:6px';
      qb.appendChild(qc);
      m.appendChild(qb);
      if (/Android/i.test(navigator.userAgent)) {
        var gw = document.createElement('a'); gw.href = '/wallet/google/' + cid; gw.textContent = 'Add to Google Wallet';
        gw.style.cssText = 'display:block;box-sizing:border-box;width:100%;margin:10px 0 0;background:#1c140f;color:#fff;border:2.5px solid #1c140f;padding:12px;border-radius:999px;font-weight:700;text-align:center;text-decoration:none';
        m.appendChild(gw);
      }
    }
    // Opens the full coupon (the PDF they were texted/emailed; nothing is sent again)
    var a = document.createElement('a'); a.textContent = 'Open my full coupon'; a.href = coupon.link; a.target = '_blank'; a.rel = 'noopener';
    a.style.cssText = 'display:block;box-sizing:border-box;width:100%;margin:10px 0 0;background:#fffaf0;color:#1c140f;border:2.5px solid #1c140f;padding:10px;border-radius:999px;font-weight:700;text-align:center;text-decoration:none';
    m.appendChild(a);
    if (offer) {
      var b = el('button', 'cta buyall'); b.type = 'button';
      b.textContent = 'Get every deal →';
      b.onclick = function () { renderUp(); open('mUp'); };
      m.appendChild(b);
    }
    m.hidden = false;
    var wn = document.getElementById('wNote'); if (wn) wn.hidden = true;
    // Their coupon card is the top of the page now (Sam, Dec 21): no "Pick a deal" headline above it
    var h = document.getElementById('pH1'); if (h) h.hidden = true;
    var l = document.getElementById('pLede'); if (l) l.hidden = true;
  }

  // ---- your-price countdown (10 minutes, on the pop-up only), same as the spin page: tapping the button before zero
  // locks in the offer price with no time limit
  function tick() {
    var left = Math.max(0, Math.round((offerUntil - Date.now()) / 1000));
    var box = document.getElementById('upTick'), clock = document.getElementById('upClock');
    if (!offerUntil || !${hasDeal}) { box.hidden = true; return; }
    if (left > 0) { box.hidden = false; clock.textContent = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0'); return; }
    clearInterval(tickT); tickT = null; offer = null; offerUntil = 0;
    try { var v = load(); if (v) { v.offer = null; v.until = 0; save(v); } } catch (_) {}
    document.getElementById('upTickText').textContent = 'Your price ended'; clock.textContent = '';
    document.getElementById('upPrice').textContent = ${js(price)};
    document.getElementById('upBuy').textContent = 'Get every deal →';
    showMine();
  }
  function startTick(until) {
    offerUntil = until ? new Date(until).getTime() : 0;
    if (tickT) clearInterval(tickT);
    tick();
    if (offerUntil > Date.now()) tickT = setInterval(tick, 1000);
  }
  function renderUp() {
    var g = document.getElementById('upGrid'); g.innerHTML = '';
    var seen = {}, n = 0;
    (ORDER[AREA] && ORDER[AREA].length ? ORDER[AREA] : ORDER[ANY]).forEach(function (id) {
      var d = DEALS[id]; if (n >= 4 || !d || !d.img || seen[d.img] || (coupon && coupon.id === id)) return;
      seen[d.img] = 1; n++;
      var t = el('div', 'tile'), pd = el('div', 'pic has');
      pd.style.backgroundImage = 'url(' + JSON.stringify(d.img) + ')'; pd.style.backgroundPosition = d.pos; t.appendChild(pd);
      var cap = el('div', 'cap'); cap.appendChild(el('b', null, d.n)); cap.appendChild(el('span', null, d.d)); t.appendChild(cap);
      g.appendChild(t);
    });
  }
  document.getElementById('upSkip').onclick = function () { close('mUp'); };
  document.getElementById('upBuy').onclick = function () {
    // Sam, Dec 11: same as the spin page: regular landing page, form closed, offer price kept via sc=1 while the
    // countdown runs, and no InitiateCheckout on this tap (the landing page sends it on the first tap in the form)
    this.disabled = true; this.textContent = 'Opening…';
    location.href = '/' + SLUG + '/' + CITY + '?' + (offer ? 'sc=1&' : '') + 'src=' + encodeURIComponent('pick-popup' + (SOURCE ? '-' + SOURCE : ''));
  };
  window.addEventListener('pageshow', function (e) {
    if (!e.persisted) return;
    var b = document.getElementById('upBuy'); b.disabled = false; b.textContent = 'Get every deal →';
  });

  // ---- claim
  var form = document.getElementById('claim'), cerr = document.getElementById('cerr'), cbtn = document.getElementById('claimBtn');
  var askedFix = '';
  var cleanEmail = ${cleanEmail.toString()};
  var emailLooksValid = ${emailLooksValid.toString()};
  var emailSuggestion = ${emailSuggestion.toString()};
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    cerr.textContent = '';
    Array.prototype.forEach.call(form.querySelectorAll('input'), function (i) { i.classList.remove('bad'); });
    var name = form.name.value.trim(), phone = form.phone.value.replace(/\\D/g, ''), email = cleanEmail(form.email.value);
    if (form.email.value && email !== form.email.value) form.email.value = email;
    var bad = !name ? 'name' : (phone.length < 10 ? 'phone' : (!emailLooksValid(email) ? 'email' : null));
    if (bad) {
      form[bad].classList.add('bad'); form[bad].focus();
      cerr.textContent = bad === 'name' ? 'Please enter your first name.' : (bad === 'phone' ? 'Please enter your mobile number.' : 'Check your email. It looks incomplete.');
      return;
    }
    var fix = emailSuggestion(email);
    if (fix && askedFix !== email) {
      askedFix = email;
      var a = document.createElement('a'); a.href = '#'; a.textContent = fix;
      a.addEventListener('click', function (ev) { ev.preventDefault(); form.email.value = fix; cerr.textContent = ''; });
      cerr.append('Did you mean ', a, '?');
      return;
    }
    cbtn.disabled = true; cbtn.textContent = 'Sending…';
    fetch('/api/pick', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ city: CITY, restaurant: picked.id, area: AREA, source: SOURCE, layout: LAYOUT, name: name, phone: form.phone.value, email: email }) })
      .then(function (r) { return r.json().catch(function () { return { error: 'Please try again.' }; }); })
      .then(function (d) {
        if (!d.ok) {
          cbtn.disabled = false; cbtn.textContent = 'Text me my coupon →';
          if (d.field && form[d.field]) form[d.field].classList.add('bad');
          cerr.textContent = d.error || 'Please try again.';
          if (d.gone) { delete DEALS[picked.id]; setTimeout(function () { close('mWin'); render(); mCard.hidden = true; chosen = null; pins(); }, 1600); }
          return;
        }
        coupon = d.coupon; offer = d.offer || null;
        save({ s: 'claimed', coupon: coupon, offer: offer, until: d.offerUntil || 0 });
        startTick(offer ? d.offerUntil : 0);
        step('claimed');
        track('Lead', { content_name: LEAD_NAME }, d.leadEventId);
        document.getElementById('upSentTitle').textContent = d.already ? 'You already have a free coupon' : 'Your coupon is on its way!';
        document.getElementById('upSentText').textContent = d.already
          ? (coupon ? 'It’s for ' + coupon.restaurant + '.' : '')
          : 'Check your texts for your ' + (coupon ? coupon.restaurant + ' ' : '') + 'deal.';
        var sl = document.getElementById('upSentLink');
        if (coupon && coupon.link) { sl.href = coupon.link; sl.hidden = false; } else sl.hidden = true;
        close('mWin');
        if (offer) setTimeout(function () { renderUp(); open('mUp'); }, 450); else showMine();
      }).catch(function () {
        cbtn.disabled = false; cbtn.textContent = 'Text me my coupon →';
        cerr.textContent = 'Connection problem. Please try again.';
      });
  });

  // ---- returning visitor: show their coupon (and the price while its 10 minutes last)
  (function restore() {
    if (q.get('reset')) { try { localStorage.removeItem(KEY); } catch (_) {} }
    var v = load(); if (!v || v.s !== 'claimed' || !v.coupon) return;
    coupon = v.coupon; offer = v.offer || null;
    var vu = v.until ? new Date(v.until).getTime() : 0;
    if (!(vu > Date.now())) offer = null; else startTick(v.until);
    showMine();
  })();
})();
</script>
</body>
</html>`;
}

export default async function pick(req, res) {
  await loadLineups();
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'POST') return api(req, res);
  const ev = EVENTS[SPIN_EVENT];
  const city = CITIES[String(req.query.city || '')];
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if ((req.query.event && String(req.query.event) !== ev.slug) || !city || !ev.cities.includes(city.id)) {
    res.setHeader('Location', '/spin'); return res.status(302).end();
  }
  // Same page for everyone in an area (middleware.js adds ?near=<area>), so the CDN can serve it:
  // fresh for 60 s, then the cached copy keeps being served instantly while a new one is built in the background.
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=86400');
  const live = await liveLineup({ cityName: city.name, eventName: ev.name }); // also loads the saved map pins
  const photos = await sheetPhotos({ cityName: city.name, eventName: ev.name }).catch(() => null);
  const counts = await pickCounts(city.id, ev.id).catch(() => new Map());
  const near = String(req.query.near || '').toLowerCase();
  if (req.query.swap) {
    res.setHeader('Cache-Control', 'no-store');
    await ensureSwapCols();
    const st = await swapState(String(req.query.swap), ev, city);
    if (!st.ok) return res.status(200).send(swapDeadPage(st.why));
    st.city = city.id;
    return res.status(200).send(pickPage(ev, city, near, live, photos, counts).replace('</body>', `${swapScript(st)}\n</body>`));
  }
  return res.status(200).send(pickPage(ev, city, near, live, photos, counts));
}
