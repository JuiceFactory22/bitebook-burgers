// Map pins for restaurants from the backend sheet, looked up on Google (Places API, GOOGLE_MAPS_API_KEY).
// Each restaurant location is looked up once and saved in the database (table pin_cache).
// Lookups never happen while a visitor waits: pages use saved pins, and missing ones are looked up in the
// background (a few per page view) so they appear on the next visit.
// If Google's address doesn't match the sheet's (street number, town, ZIP, or a listing in another city), the problem
// is saved in pin_cache.problem (no Slack message). A different street number = the pin goes on the sheet's address.
import { query } from './db.js';

const RECHECK_BEFORE = new Date('2026-11-24T18:05:00Z');
let mem = null; // key -> { lat, lng }
let details = {}; // key -> { googleAddress, problem } (for coupon addresses)
const checked = new Set(); // every key already looked up (found or not)
let tableReady = false;
const inFlight = new Set();
const PER_RUN = 20; // ~0.3 s each; runs after the page is sent, so visitors never wait

// Metro centers: Google searches near the right city, and a result over 80 km away is treated as wrong
// (same-name restaurants in other cities / franchises)
const CENTERS = {
  denver: { latitude: 39.7392, longitude: -104.9903 },
  nashville: { latitude: 36.1627, longitude: -86.7816 },
  phoenix: { latitude: 33.4484, longitude: -112.0740 },
};
const km = (a, b) => {
  const r = (d) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.latitude - a.latitude) / 2) ** 2 + Math.cos(r(a.latitude)) * Math.cos(r(b.latitude)) * Math.sin(r(b.longitude - a.longitude) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};

async function ensureTable() {
  if (tableReady) return;
  await query(`CREATE TABLE IF NOT EXISTS pin_cache (
    key text PRIMARY KEY, lat double precision, lng double precision,
    google_name text, google_address text, place_id text, website text,
    mismatch boolean NOT NULL DEFAULT false, checked_at timestamptz NOT NULL DEFAULT now())`);
  await query('ALTER TABLE pin_cache ADD COLUMN IF NOT EXISTS problem text');
  await query('ALTER TABLE pin_cache ADD COLUMN IF NOT EXISTS area text');
  await query('ALTER TABLE pin_cache ADD COLUMN IF NOT EXISTS reviews integer'); // Google review count (-1 = no listing)
  tableReady = true;
}

// The database returns true/false as 't'/'f' text
const isTrue = (v) => v === true || v === 't' || v === 'true';
const slug = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
// Google listing ID if the sheet has one, else the address; no address = name + city (re-checked once an address is added)
export const pinKey = (loc) => (loc.placeId ? `place:${loc.placeId}` : loc.address ? `addr:${slug(loc.address)}` : `none:${slug(loc.sheetName)}|${slug(loc.city)}`);

export async function savedPins() {
  if (mem) return mem;
  try {
    let rows;
    try { rows = await query('SELECT key, lat, lng, mismatch, checked_at, google_address, problem, area, reviews FROM pin_cache'); }
    catch {
      try { rows = (await query('SELECT key, lat, lng, mismatch, checked_at, google_address, problem, area FROM pin_cache')).map((r) => ({ ...r, reviews: null })); }
      catch { rows = (await query('SELECT key, lat, lng, mismatch, checked_at, google_address, problem FROM pin_cache')).map((r) => ({ ...r, area: undefined, reviews: null })); }
    }
    details = Object.fromEntries(rows.map((r) => [r.key, { googleAddress: r.google_address || '', problem: r.problem || (isTrue(r.mismatch) ? 'unknown' : ''), area: r.area || '', reviews: r.reviews === null || r.reviews === undefined ? null : Number(r.reviews) }]));
    // Looked up again with the current rules: flagged rows checked before the last rule change, and rows saved
    // before neighborhoods were collected (area never set), and rows saved before review counts were collected
    rows.forEach((r) => { if (!(isTrue(r.mismatch) && new Date(r.checked_at) < RECHECK_BEFORE) && r.area !== undefined && r.area !== null && String(r.area).includes('|') && r.reviews !== null && r.reviews !== undefined) checked.add(r.key); });
    mem = Object.fromEntries(rows.filter((r) => r.lat !== null).map((r) => [r.key, { lat: Number(r.lat), lng: Number(r.lng) }]));
  } catch (e) {
    console.error('pin cache read:', e.message || e);
    mem = {};
  }
  return mem;
}

const GOOGLE_FIELDS = 'id,displayName,formattedAddress,location,websiteUri,addressComponents,userRatingCount';

async function lookup(loc) {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  if (!key) return null;
  const headers = { 'X-Goog-Api-Key': key };
  if (loc.placeId) {
    const r = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(loc.placeId)}`,
      { headers: { ...headers, 'X-Goog-FieldMask': GOOGLE_FIELDS }, signal: AbortSignal.timeout(8000) });
    if (r.ok) return r.json();
  }
  if (!loc.address) return null;
  const r = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json', 'X-Goog-FieldMask': GOOGLE_FIELDS.split(',').map((f) => `places.${f}`).join(',') },
    body: JSON.stringify({
      // Addresses without a city/state get the metro name added, so Google looks in the right place
      textQuery: `${loc.sheetName} ${loc.address}${/\b[A-Z]{2}\b\s*\d{5}|,\s*[A-Z]{2}\b/.test(loc.address) ? '' : `, ${loc.city}`}`,
      maxResultCount: 1,
      ...(CENTERS[loc.city.toLowerCase()] ? { locationBias: { circle: { center: CENTERS[loc.city.toLowerCase()], radius: 50000 } } } : {}),
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`Google ${r.status}`);
  return (await r.json()).places?.[0] || null;
}

// Where the sheet's address itself is (used when Google's listing has a different street number)
async function geocodeSheetAddress(loc) {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  if (!key || !loc.address) return null;
  const r = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: { 'X-Goog-Api-Key': key, 'Content-Type': 'application/json', 'X-Goog-FieldMask': 'places.formattedAddress,places.location,places.addressComponents' },
    body: JSON.stringify({
      textQuery: `${loc.address}${/,\s*[A-Z]{2}\b/.test(loc.address) ? '' : `, ${loc.city}`}`,
      maxResultCount: 1,
      ...(CENTERS[loc.city.toLowerCase()] ? { locationBias: { circle: { center: CENTERS[loc.city.toLowerCase()], radius: 50000 } } } : {}),
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) return null;
  return (await r.json()).places?.[0] || null;
}

// Same street number, same town and same ZIP (whichever both addresses have) = same place.
// The town check catches franchises / same-name restaurants in a different town.
const townOf = (s) => {
  const m = String(s || '').match(/,\s*([A-Za-z .'-]+?),?\s+[A-Z]{2}\b(?:\s*\d{5})?(?:,\s*(?:USA|US|United States))?\s*$/);
  return m ? m[1].trim().toLowerCase() : '';
};
function addressProblem(sheet, google) {
  const num = (s) => (String(s || '').match(/^\s*(\d+)/) || [])[1];
  const zip = (s) => (String(s || '').match(/\b[A-Z]{2},?\s+(\d{5})(?:-\d{4})?\b/) || [])[1]; // ZIP only after a state code
  if (num(sheet) && num(google) && num(sheet) !== num(google)) return 'street number';
  if (townOf(sheet) && townOf(google) && townOf(sheet) !== townOf(google)) return 'town';
  if (zip(sheet) && zip(google) && zip(sheet) !== zip(google)) return 'ZIP';
  return '';
}

async function fill(loc) {
  const k = pinKey(loc);
  if (inFlight.has(k)) return;
  inFlight.add(k);
  try {
    const noAddress = !loc.placeId && !loc.address;
    const p = noAddress ? null : await lookup(loc); // no address: don't guess from the name alone
    await ensureTable();
    const center = CENTERS[loc.city.toLowerCase()];
    const near = (pl) => pl?.location && (!center || km(center, pl.location) <= 80);
    const far = p?.location && !near(p);
    const gAddr = (p?.formattedAddress || '').replace(/,\s*USA$/, '');
    const problem = noAddress ? 'no address' : !p ? 'not found' : far ? 'wrong city' : addressProblem(loc.address, gAddr);
    // Pin: Google's listing, unless its street number differs from the sheet's - then the sheet's own address
    // (could be a same-name restaurant elsewhere). Town/ZIP-only differences keep Google's listing.
    let pinAt = p && !far ? p.location : null;
    let usedSheet = false;
    let geo = null;
    if (problem === 'street number' || problem === 'not found' || problem === 'wrong city') {
      const g = await geocodeSheetAddress(loc);
      geo = near(g) ? g : null;
      pinAt = near(g) ? g.location : null;
      usedSheet = Boolean(pinAt);
    }
    const lat = pinAt?.latitude ?? null;
    const lng = pinAt?.longitude ?? null;
    const mismatch = Boolean(problem);
    // Area shown on the site: Google's neighborhood for that spot, else its town ('' = looked up, nothing found)
    const comps = (usedSheet ? geo : (p && !far ? p : null))?.addressComponents || [];
    const pick = (t) => comps.find((c) => (c.types || []).includes(t))?.longText || '';
    // Saved as "neighborhood|town"; googleArea() decides which one to show
    const area = `${pick('neighborhood') || pick('sublocality_level_1') || pick('sublocality') || ''}|${pick('locality') || ''}`;
    // How popular the place is: its Google review count (used to put well-known spots first in emails); -1 = no listing
    const reviews = p && !far ? Number(p.userRatingCount || 0) : -1;
    const saved = await query(
      `WITH old AS (SELECT problem FROM pin_cache WHERE key = $1)
       INSERT INTO pin_cache (key, lat, lng, google_name, google_address, place_id, website, mismatch, problem, area, reviews, checked_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())
       ON CONFLICT (key) DO UPDATE SET lat = EXCLUDED.lat, lng = EXCLUDED.lng, google_name = EXCLUDED.google_name,
         google_address = EXCLUDED.google_address, place_id = EXCLUDED.place_id, website = EXCLUDED.website,
         mismatch = EXCLUDED.mismatch, problem = EXCLUDED.problem, area = EXCLUDED.area, reviews = EXCLUDED.reviews, checked_at = now()
       RETURNING (SELECT problem FROM old) AS old_problem, (SELECT count(*) FROM old) AS existed`,
      [k, lat, lng, p?.displayName?.text || null, gAddr || null, p?.id || null, p?.websiteUri || null, mismatch, problem || null, area, reviews],
    );
    checked.add(k);
    details[k] = { googleAddress: gAddr, problem: problem || '', area, reviews };
    if (mem) { if (lat !== null) mem[k] = { lat, lng }; else delete mem[k]; }
    const was = saved[0] || {};
    const isNew = Number(was.existed) === 0 || (was.old_problem !== null && was.old_problem !== (problem || null));
    // Address mismatches are saved (pin_cache.problem) but no longer posted: #site-alerts is only for real
    // breakdowns (Sam, Nov 24). The pin/coupon rules above still apply.
    void isNew;

  } catch (e) {
    console.error('pin lookup:', loc.sheetName, e.message || e);
  } finally {
    inFlight.delete(k);
  }
}

// Saved map position for a location, for working out distances (spin area wheels), or null.
// A pin that went on the sheet's address because Google's listing has another street number is only trusted
// when that address names its town or ZIP: without either (e.g. "25996 Conifer Rd") the address search can land
// in the wrong town, so the location is left out of distance-based wheels rather than put somewhere wrong.
export function pinFor(loc) {
  const k = pinKey(loc), p = mem && mem[k];
  if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lng)) return null;
  const d = details[k] || {};
  const a = String(loc.address || '');
  if (d.problem === 'street number' && !/,|\s\d{5}(-\d{4})?\b/.test(a)) return null; // a ZIP after the street number
  return { lat: p.lat, lng: p.lng };
}

// Look up a few missing pins after the page has been sent
export function fillMissingPins(locs) {
  if (!process.env.GOOGLE_MAPS_API_KEY || !mem) return;
  const todo = locs.filter((l) => !checked.has(pinKey(l)) && !inFlight.has(pinKey(l))).slice(0, PER_RUN);
  if (!todo.length) return;
  const p = (async () => { for (const l of todo) await fill(l); })();
  const ctx = globalThis[Symbol.for('@vercel/request-context')]?.get?.();
  if (ctx?.waitUntil) ctx.waitUntil(p); else p.catch(() => {});
}

// Google review count for a location (0 when unknown): how well-known the place is
export function googleReviews(loc) {
  const n = details[pinKey(loc)]?.reviews;
  return n > 0 ? n : 0;
}

// Full address for coupons: Google's when its listing matches the restaurant (same street number, nearby),
// otherwise what the sheet says. Small differences (town name, ZIP) still use Google's, which is complete.
export function couponAddress(loc) {
  const d = details[pinKey(loc)];
  if (d && d.googleAddress && (!d.problem || d.problem === 'town' || d.problem === 'ZIP')) return d.googleAddress;
  return String(loc.address || '').trim();
}

// Neighborhood (or town) from Google for the website's area line; '' until looked up
// Suburbs show their town (Aurora, Franklin, Scottsdale). Inside the main city, the neighborhood (Five Points,
// LoDo), unless Google's name is too vague ("East") or a planning district ("Camelback East Village"): then the city.
const VAGUE = /^(north|south|east|west|central|northeast|northwest|southeast|southwest|downtown area)$|\bvillage$/i;
export function googleArea(loc) {
  const raw = details[pinKey(loc)]?.area || '';
  const [nb, town] = raw.includes('|') ? raw.split('|') : ['', raw];
  const mainCity = String(loc.city || '').toLowerCase();
  if (town && town.toLowerCase() !== mainCity) return town;
  if (nb && !VAGUE.test(nb.trim())) return nb;
  return town || nb || '';
}
