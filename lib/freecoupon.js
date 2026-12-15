// Free single-coupon passports from the spinner page (getbitebook.com/spin/wings/<city>).
// Spin first, contact details second:
//   1. The page shows a wheel of restaurants. Pressing SPIN asks the server to pick the winner from the
//      restaurants on that wheel and saves the result as a "spin" (so the coupon always matches what
//      the person saw land, and nobody can claim a restaurant they didn't win).
//   2. After the celebration, the person enters name/phone/email and the spin is turned into a coupon.
// A free passport is an ordinary passport with source = 'free' and one coupon, so the QR code,
// the redeem page, the dashboard and the redemption tracking all work for it unchanged.
import { logoSrc } from './logos.js';
import { randomBytes, randomInt } from 'node:crypto';
import { restaurantsFor } from './restaurants.js';
import { createPassportsForOrder } from './passports.js';
import { query, ensureMultiEventSchema } from './db.js';
import { pinFor } from './pins.js';
import { areasFor, miles, ANYWHERE } from './spin-areas.js';

export const WHEEL_SIZE = 6;          // restaurants on the wheel (easy to read on a phone)
const SPIN_TTL_HOURS = 48;            // a spin can be claimed for this long (in case they come back later)

let spinsReady = false;
async function ensureSpins() {
  if (spinsReady) return;
  await ensureMultiEventSchema();
  // One row per spin: shows the funnel (spins -> coupons claimed -> passports bought)
  await query(`CREATE TABLE IF NOT EXISTS spins (
    id text PRIMARY KEY,
    event text NOT NULL,
    city text NOT NULL,
    restaurant text NOT NULL,
    source text,
    passport text,
    created_at timestamptz NOT NULL DEFAULT now(),
    claimed_at timestamptz
  )`);
  // Added Dec 9: rough location of the spinner, from the host's own request headers (no outside lookup, no IP stored)
  await query(`ALTER TABLE spins ADD COLUMN IF NOT EXISTS geo_lat double precision, ADD COLUMN IF NOT EXISTS geo_lng double precision,
    ADD COLUMN IF NOT EXISTS geo_city text, ADD COLUMN IF NOT EXISTS geo_postal text`);
  // Added Dec 9: which spin page (null = the main page, 'area' = the area page) and the area picked on it
  await query(`ALTER TABLE spins ADD COLUMN IF NOT EXISTS page text, ADD COLUMN IF NOT EXISTS area text`);
  spinsReady = true;
}

function shuffle(list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// The restaurants shown on the wheel when the page loads (a fresh mix each visit)
// A restaurant with several locations (e.g. "Tha Caddy Shack – Briley Pkwy" / "– Downtown") shows up once per wheel;
// which location is random.
// Only restaurants with a logo go on the wheel (Sam, Dec 4); the others fill in only if a city has fewer than
// WHEEL_SIZE with logos, so the wheel is never short. A new sign-up joins once its logo is in the Logos tab.
export function wheelFor(cityId, eventId) {
  const seen = new Set();
  const list = shuffle(restaurantsFor(cityId, eventId)).filter((r) => {
    const base = r.name.split(' – ')[0].trim().toLowerCase();
    if (seen.has(base)) return false;
    seen.add(base);
    return true;
  });
  const hasLogo = (r) => !!logoSrc(r.city, [r.name, r.sheetName], r.logo);
  return list.filter(hasLogo).concat(list.filter((r) => !hasLogo(r))).slice(0, WHEEL_SIZE);
}

// Spin area page: each area has its own list (every live deal whose nearest area center it is, within that area's
// miles). Wheel = a random 6 from the list, reshuffled each page build; under 6 → topped up with the closest others (a multi-location restaurant counts once, at its location nearest that center). Restaurants with no
// trustworthy map pin (lib/pins.js pinFor) are only on the "Anywhere" wheel. Built with the page (saved pins only).
export function areaWheels(cityId, eventId) {
  const all = restaurantsFor(cityId, eventId);
  const areas = areasFor(cityId);
  const base = (r) => r.name.split(' – ')[0].trim().toLowerCase();
  // Each location belongs to ONE area: the nearest center, if it is within that area's miles; else no area
  const placed = [];
  for (const r of all) {
    const pin = pinFor({ placeId: r.placeId, address: r.sheetAddress || r.address, sheetName: r.sheetName || r.name, city: r.city });
    if (!pin) continue;
    const dist = Object.fromEntries(areas.map((a) => [a.id, miles(a.lat, a.lng, pin.lat, pin.lng)]));
    const home = areas.reduce((b, a) => (dist[a.id] <= (a.miles || 0) && (!b || dist[a.id] < dist[b.id]) ? a : b), null);
    placed.push({ r, dist, home: home && home.id });
  }
  const out = { [ANYWHERE]: wheelFor(cityId, eventId) };
  for (const a of areas) {
    // one entry per restaurant: a multi-location restaurant counts once (its location in / nearest this area)
    const best = new Map();
    for (const x of placed) {
      const k = base(x.r), inArea = x.home === a.id, d = x.dist[a.id];
      const cur = best.get(k);
      if (!cur || (inArea && !cur.inArea) || (inArea === cur.inArea && d < cur.d)) best.set(k, { r: x.r, d, inArea });
    }
    const list = [...best.values()];
    const own = list.filter((x) => x.inArea).sort(() => Math.random() - 0.5); // the area's own list, shuffled
    const fill = list.filter((x) => !x.inArea).sort((p, q) => p.d - q.d); // closest others, only to make 6
    out[a.id] = own.concat(fill).slice(0, WHEEL_SIZE).map((x) => x.r);
  }
  return out;
}

// Spin: pick the winner from the restaurants on the person's wheel and save it.
// `ids` are the restaurants their page showed; anything that isn't a live restaurant for this
// city and event is ignored, and a short or empty list falls back to a fresh wheel.
export async function spinWheel({ cityId, eventId, ids, source, geo = null, page = null, area = null }) {
  const all = restaurantsFor(cityId, eventId);
  if (!all.length) return null;
  const byId = new Map(all.map((r) => [r.id, r]));
  let wheel = [...new Set((Array.isArray(ids) ? ids : []).map(String))].map((id) => byId.get(id)).filter(Boolean);
  if (wheel.length < Math.min(WHEEL_SIZE, all.length)) wheel = wheelFor(cityId, eventId);
  wheel = wheel.slice(0, WHEEL_SIZE);
  const pick = randomInt(wheel.length);
  const winner = wheel[pick];
  await ensureSpins();
  const id = `s_${randomBytes(9).toString('base64url')}`;
  const g = geo || {};
  await query('INSERT INTO spins (id, event, city, restaurant, source, geo_lat, geo_lng, geo_city, geo_postal, page, area) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)',
    [id, eventId, cityId, winner.id, source ? String(source).slice(0, 80) : null, g.lat ?? null, g.lng ?? null, g.city || null, g.postal || null,
      page ? String(page).slice(0, 20) : null, area ? String(area).slice(0, 20) : null]);
  return { id, wheel, pick, winner };
}

// A saved spin that can still be claimed (unclaimed, recent, same city and event)
export async function openSpin({ spinId, cityId, eventId }) {
  await ensureSpins();
  const rows = await query(
    `SELECT * FROM spins WHERE id = $1 AND city = $2 AND event = $3
       AND created_at > now() - interval '${SPIN_TTL_HOURS} hours'`,
    [String(spinId || ''), cityId, eventId],
  );
  return rows[0] || null;
}

export async function markSpinClaimed(spinId, passportId) {
  await query('UPDATE spins SET passport = $2, claimed_at = now() WHERE id = $1 AND claimed_at IS NULL', [spinId, passportId]);
}

// One free coupon per phone number, per event and city (people are identified by their mobile number;
// the email comes later, from Stripe, if they buy the passport)
export async function existingFreePassport({ cityId, eventId, phone }) {
  const last10 = String(phone || '').replace(/\D/g, '').slice(-10);
  if (last10.length < 10) return null;
  await ensureMultiEventSchema();
  const rows = await query(
    `SELECT * FROM passports WHERE source = 'free' AND city = $1 AND event = $2
       AND regexp_replace(COALESCE(phone, ''), '\\D', '', 'g') LIKE '%' || $3
     ORDER BY created_at LIMIT 1`,
    [cityId, eventId, last10],
  );
  return rows[0] || null;
}

// A free passport by its id (the spin-winner discount on the full passport is tied to it)
export async function freePassportById(id, { cityId, eventId }) {
  if (!id) return null;
  await ensureMultiEventSchema();
  const rows = await query(`SELECT * FROM passports WHERE id = $1 AND source = 'free' AND city = $2 AND event = $3 LIMIT 1`,
    [String(id).slice(0, 80), cityId, eventId]);
  return rows[0] || null;
}

// Spin-winner price window. Each separate offer of the $20 price lasts OFFER_MINUTES from the moment the person
// first sees it: 'spin' (the pop-up after claiming, and links from it), 'em1', 'em2', 'sms1', 'sms2', 'list', 'em_more', 'sms_more' (each
// follow-up). Opening the same offer again never restarts its clock, so the countdown is real. Returns the end
// time (Date) of that offer's window, or null if the coupon doesn't exist.
export const OFFER_MINUTES = 10;
export function offerKey(source) {
  const m = /^nurture-(em_more|sms_more|em1|em2|sms1|sms2|list|sms)\b/.exec(String(source || ''));
  return m ? m[1] : 'spin';
}
export async function offerWindow(id, { cityId, eventId }, key = 'spin') {
  const p = await freePassportById(id, { cityId, eventId });
  if (!p) return null;
  const k = ['spin', 'em1', 'em2', 'sms1', 'sms2', 'list', 'sms', 'em_more', 'sms_more'].includes(key) ? key : 'spin';
  await query(`UPDATE passports SET offer_windows = COALESCE(offer_windows, '{}'::jsonb) || jsonb_build_object($2::text, to_jsonb(now()))
    WHERE id = $1 AND NOT (COALESCE(offer_windows, '{}'::jsonb) ? $2::text)`, [p.id, k]);
  const rows = await query(`SELECT offer_windows ->> $2::text AS started FROM passports WHERE id = $1`, [p.id, k]);
  const started = rows[0]?.started ? new Date(rows[0].started) : new Date();
  return new Date(started.getTime() + OFFER_MINUTES * 60 * 1000);
}

export async function createFreePassport({ cityId, eventId, name, email = null, phone, textOk, restaurantId }) {
  const orderId = `free-${randomBytes(6).toString('hex')}`;
  const [p] = await createPassportsForOrder({
    orderId, books: [cityId], name, email, phone, event: eventId, source: 'free',
    amountPaidCents: 0, textOk, freeRestaurant: restaurantId,
  });
  return p;
}

// ---------------------------------------------------------------- pick-a-deal page (Dec 10, 2026)
// getbitebook.com/pick/<event>/<city>: the visitor picks the deal they want instead of spinning (lib/shop/pick.js).
// A pick is saved as a spins row with page = 'pick' (the chosen restaurant, no wheel), so the claim, coupon, texts,
// follow-ups, redemption tracking and dashboard all work exactly as for a spin, and the two pages can be compared.
export const PICK_HEADS_UP = 25; // Slack heads-up when one restaurant reaches this many picks (Sam, Dec 10)
export const PICK_CAP = 50;      // ...and it comes off the pick page here (stays on the spin wheel)

export async function pickSpin({ cityId, eventId, restaurantId, source, geo = null, area = null }) {
  const r = restaurantsFor(cityId, eventId).find((x) => x.id === String(restaurantId || ''));
  if (!r) return null;
  await ensureSpins();
  const id = `s_${randomBytes(9).toString('base64url')}`;
  const g = geo || {};
  await query('INSERT INTO spins (id, event, city, restaurant, source, geo_lat, geo_lng, geo_city, geo_postal, page, area) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)',
    [id, eventId, cityId, r.id, source ? String(source).slice(0, 80) : null, g.lat ?? null, g.lng ?? null, g.city || null, g.postal || null,
      'pick', area ? String(area).slice(0, 20) : null]);
  return { id, restaurant: r };
}

// Claimed picks per restaurant id (pick page only; spins don't count toward the cap)
export async function pickCounts(cityId, eventId) {
  await ensureSpins();
  const rows = await query(`SELECT restaurant, count(*)::int AS n FROM spins
    WHERE page = 'pick' AND city = $1 AND event = $2 AND claimed_at IS NOT NULL GROUP BY restaurant`, [cityId, eventId]);
  const m = new Map(rows.map((x) => [x.restaurant, x.n]));
  // Day-8 swaps (Dec 15) count toward the same pile-up limit
  const sw = await query(`SELECT free_restaurant AS restaurant, count(*)::int AS n FROM passports WHERE to_jsonb(passports)->>'swapped_at' IS NOT NULL
    AND city = $1 AND event = $2 GROUP BY free_restaurant`, [cityId, eventId]).catch(() => []);
  for (const x of sw) m.set(x.restaurant, (m.get(x.restaurant) || 0) + x.n);
  return m;
}

// Every live deal, ordered per area for the pick page: the area's own deals first (nearest first), then the
// closest others, so an area with fewer than 8 is topped up from just outside it. One entry per restaurant
// (multi-location: the location nearest that area). Restaurants without a trustworthy map pin only show under
// "Anywhere". Worked out when the page is built, from saved pins only (nothing while the visitor waits).
export function pickLists(cityId, eventId, skip = () => false) {
  const all = restaurantsFor(cityId, eventId).filter((r) => !skip(r));
  const areas = areasFor(cityId);
  const base = (r) => r.name.split(' – ')[0].trim().toLowerCase();
  const placed = [];
  for (const r of all) {
    const pin = pinFor({ placeId: r.placeId, address: r.sheetAddress || r.address, sheetName: r.sheetName || r.name, city: r.city });
    if (!pin) continue;
    const dist = Object.fromEntries(areas.map((a) => [a.id, miles(a.lat, a.lng, pin.lat, pin.lng)]));
    const home = areas.reduce((b, a) => (dist[a.id] <= (a.miles || 0) && (!b || dist[a.id] < dist[b.id]) ? a : b), null);
    placed.push({ r, dist, home: home && home.id });
  }
  const out = {};
  for (const a of areas) {
    const best = new Map();
    for (const x of placed) {
      const k = base(x.r), inArea = x.home === a.id, d = x.dist[a.id];
      const cur = best.get(k);
      if (!cur || (inArea && !cur.inArea) || (inArea === cur.inArea && d < cur.d)) best.set(k, { r: x.r, d, inArea });
    }
    const list = [...best.values()];
    out[a.id] = list.filter((x) => x.inArea).sort((p, q) => p.d - q.d)
      .concat(list.filter((x) => !x.inArea).sort((p, q) => p.d - q.d)).map((x) => x.r);
  }
  // Anywhere: every restaurant once (first location), A–Z
  const seen = new Set();
  out[ANYWHERE] = all.filter((r) => { const k = base(r); if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((p, q) => p.name.localeCompare(q.name));
  return out;
}
