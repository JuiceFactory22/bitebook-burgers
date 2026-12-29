// Live restaurant data from the BiteBook Backend sheet (Restaurants tab).
// Read through a small Apps Script feed ("BiteBook Website Feed", owned by Sam) that returns only the public
// columns. Vercel env: SHEET_FEED_URL (the /exec link) + SHEET_FEED_TOKEN (its access code).
//
// Apps Script can take several seconds to answer, so pages never wait on it when they don't have to:
//   - the last good copy is kept in memory and in the database (table sheet_cache)
//   - pages use that copy right away; if it's over 5 minutes old, a refresh runs in the background
//   - only a server with no copy at all waits for the feed (up to 12 seconds)
// #site-alerts gets a Slack message only when the saved copy is over 30 minutes old (refreshes keep failing),
// at most once an hour, plus a "fixed" message once a refresh works again.
import { query } from './db.js';
import { bigSpender } from './bonus.js';
import { slackAlert, slackAlertCleared } from './slack.js';
import { savedPins, pinKey, fillMissingPins, couponAddress, googleArea, googleReviews } from './pins.js';
import { SIGNUPS } from './signups.js';
import { setLiveLogos } from './logos.js';

const FRESH_MS = 5 * 60 * 1000;
const ALERT_AFTER_MS = 30 * 60 * 1000;
const FETCH_TIMEOUT_MS = 12000;

let mem = { at: 0, rows: null, photos: null, logos: null };
let refreshing = null;
let tableReady = false;

async function ensureTable() {
  if (tableReady) return;
  await query('CREATE TABLE IF NOT EXISTS sheet_cache (id text PRIMARY KEY, rows jsonb NOT NULL, fetched_at timestamptz NOT NULL DEFAULT now())');
  tableReady = true;
}

async function loadSaved() {
  try {
    // No CREATE TABLE here (saves a database round trip on every cold start); save() creates it
    const r = await query("SELECT id, rows, fetched_at FROM sheet_cache WHERE id IN ('restaurants', 'photos', 'logos')");
    const get = (id) => { const x = r.find((y) => y.id === id); if (!x) return null; const v = typeof x.rows === 'string' ? JSON.parse(x.rows) : x.rows; return Array.isArray(v) ? v : null; };
    const main = r.find((y) => y.id === 'restaurants');
    const rows = get('restaurants');
    if (rows) return { rows, photos: get('photos'), logos: get('logos'), at: new Date(main.fetched_at).getTime() }; // jsonb may come back as text
  } catch (e) { console.error('sheet cache read:', e.message || e); }
  return null;
}

async function save(rows, id = 'restaurants') {
  try {
    await ensureTable();
    await query(
      `INSERT INTO sheet_cache (id, rows, fetched_at) VALUES ($2, $1::jsonb, now())
       ON CONFLICT (id) DO UPDATE SET rows = EXCLUDED.rows, fetched_at = now()`,
      [JSON.stringify(rows), id],
    );
  } catch (e) { console.error('sheet cache write:', e.message || e); }
}

async function fetchFeed() {
  const r = await fetch(`${process.env.SHEET_FEED_URL}?token=${encodeURIComponent(process.env.SHEET_FEED_TOKEN)}`,
    { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const data = await r.json();
  if (!Array.isArray(data.restaurants)) throw new Error(data.error || 'bad feed');
  // Restaurant photos and logos from the "BiteBook Restaurant Photos" sheet (Events + Logos tabs) ride along in the
  // same feed (null if that part failed or the feed doesn't send it yet)
  return { rows: data.restaurants, photos: Array.isArray(data.photos) ? data.photos : null, logos: Array.isArray(data.logos) ? data.logos : null };
}

function refresh() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      const { rows, photos, logos } = await fetchFeed();
      mem = { at: Date.now(), rows, photos: photos || mem.photos, logos: logos || mem.logos };
      setLiveLogos(mem.logos);
      await save(rows);
      if (photos) await save(photos, 'photos');
      if (logos) await save(logos, 'logos');
      await slackAlertCleared('sheet-feed', 'The website can read the backend sheet again.');
    } catch (e) {
      const why = String(e.message || e).slice(0, 120);
      console.error('sheet feed:', why);
      const age = mem.rows ? Date.now() - mem.at : Infinity;
      if (age > ALERT_AFTER_MS) {
        const since = Number.isFinite(age) ? ` Last good copy is ${Math.round(age / 60000)} minutes old.` : '';
        await slackAlert('sheet-feed',
          `The website can't read the backend sheet (${why}).${since}\n` +
          'The spin page is using its last saved restaurant list until this is fixed. ' +
          'Check the "BiteBook Website Feed" Apps Script and the SHEET_FEED_URL / SHEET_FEED_TOKEN settings in Vercel.');
      }
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

// Let a refresh finish after the page has been sent (Vercel keeps the function alive for it)
function inBackground(p) {
  const ctx = globalThis[Symbol.for('@vercel/request-context')]?.get?.();
  if (ctx?.waitUntil) ctx.waitUntil(p); else p.catch(() => {});
}

export async function sheetRows() {
  if (!process.env.SHEET_FEED_URL || !process.env.SHEET_FEED_TOKEN) return null;
  if (!mem.rows) {
    const saved = await loadSaved();
    if (saved) { mem = saved; setLiveLogos(mem.logos); }
  }
  if (mem.rows && Date.now() - mem.at < FRESH_MS) return mem.rows;
  if (mem.rows) { inBackground(refresh()); return mem.rows; }
  await refresh(); // nothing saved anywhere yet: wait for the feed once
  return mem.rows;
}

// Main photo per restaurant for an event in a city, from the photo sheet's Events tab (via the feed).
// [{ restaurant, city, event, photoId, driveFile, url }]; null when the feed has no photos yet.
export async function sheetPhotos({ cityName, eventName }) {
  await sheetRows();
  if (!mem.photos) return null;
  const ev = String(eventName || '').toLowerCase();
  return mem.photos.filter((p) => String(p.city || '').trim().toLowerCase() === cityName.toLowerCase()
    && String(p.event || '').toLowerCase().includes(ev) && (p.driveFile || p.url));
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD')
  .replace(/[’'`]/g, '').replace(/&/g, 'and').replace(/^the\s+/, '').replace(/[^a-z0-9]/g, '');

// Restaurants signed up for an event in a city: Status Confirmed or Pending (not cancelled), one per name.
export function signedUp(rows, { cityName, eventName }) {
  const seen = new Map();
  for (const r of rows || []) {
    const status = String(r.Status || '').trim().toLowerCase();
    if (status !== 'confirmed' && status !== 'pending') continue;
    if (String(r.City || '').trim().toLowerCase() !== cityName.toLowerCase()) continue;
    if (!String(r.Event || '').toLowerCase().includes(eventName.toLowerCase())) continue;
    const key = norm(r.RestaurantName);
    if (!key) continue;
    const prev = seen.get(key);
    // Duplicate rows (repeat form submissions): keep the confirmed one, and any deal value
    if (!prev || (status === 'confirmed' && prev.status !== 'confirmed')) {
      seen.set(key, { name: String(r.RestaurantName).trim(), status, value: parseFloat(r.DealValue) || prev?.value || null });
    } else if (!prev.value && parseFloat(r.DealValue)) prev.value = parseFloat(r.DealValue);
  }
  return [...seen.values()];
}

// Count + total deal value for the spin page. Restaurants with no DealValue yet count as the city's median.
export function dealStats(list) {
  const known = list.map((r) => r.value).filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  let value = 0;
  if (known.length) {
    const mid = known.length / 2;
    const median = known.length % 2 ? known[Math.floor(mid)] : (known[mid - 1] + known[mid]) / 2;
    value = known.reduce((a, b) => a + b, 0) + median * (list.length - known.length);
  }
  return { count: list.length, value };
}

export async function liveDealStats({ cityName, eventName }) {
  const l = await liveLineup({ cityName, eventName });
  return l ? l.stats : null;
}

const townFromAddress = (a) => (String(a || '').match(/,\s*([A-Za-z .'-]+?),\s*[A-Z]{2}\b/) || [])[1]?.trim() || '';
const streetNo = (a) => (String(a || '').match(/^\s*(\d+)/) || [])[1] || '';

// Everything the spin page and passport page show about a city's restaurants, from the sheet:
//   locations: one per restaurant location (list + map). Status Confirmed or Pending, not cancelled.
//   groups:    one per restaurant (scrolling cards), so a 4-location restaurant shows one card.
//   stats:     deal count + total deal value, counted per LOCATION (each location is its own coupon),
//              so the site matches the Meta ads (Will, Nov 29: "go with locations").
// Display name = WebsiteName (else RestaurantName), area = Neighborhood, deal = ShortDeal, logo = Logo.
// Map pins come from Google (lib/pins.js); until a pin is looked up, the old hand-kept pin is used if any.
export async function liveLineup({ cityName, eventName }) {
  const [rows, pins] = await Promise.all([sheetRows(), savedPins()]); // read both saved copies at once
  if (!rows) return null;
  const legacy = SIGNUPS.filter((r) => r.city === cityName.toLowerCase());
  const legacyFor = (name) => legacy.find((r) => norm(r.name) === norm(name)) || null;

  const seen = new Map();
  for (const r of rows) {
    const status = String(r.Status || '').trim().toLowerCase();
    if (status !== 'confirmed' && status !== 'pending') continue;
    if (String(r.City || '').trim().toLowerCase() !== cityName.toLowerCase()) continue;
    if (!String(r.Event || '').toLowerCase().includes(eventName.toLowerCase())) continue;
    const sheetName = String(r.RestaurantName || '').trim();
    const group = norm(sheetName);
    if (!group) continue;
    const key = `${group}|${streetNo(r.Address)}`;
    const prev = seen.get(key);
    if (prev && !(status === 'confirmed' && prev.status !== 'confirmed')) {
      if (!prev.value && parseFloat(r.DealValue)) prev.value = parseFloat(r.DealValue);
      continue; // duplicate row (repeat form submission)
    }
    // Until the feed passes WebsiteName / ShortDeal (missing key = column not in the feed yet), use the old list
    const old0 = legacyFor(sheetName);
    const name = String(r.WebsiteName || '').trim() || (r.WebsiteName === undefined && old0?.name) || sheetName;
    const old = legacyFor(name) || old0;
    const loc = {
      group, sheetName, name, status, city: cityName,
      area: String(r.Neighborhood || '').trim(), // typed in the sheet = override; blank = Google's neighborhood (below)
      deal: r.ShortDeal === undefined ? (old?.deal || '') : String(r.ShortDeal).trim(),
      value: parseFloat(r.DealValue) || prev?.value || null,
      address: String(r.Address || '').trim(),
      placeId: String(r.GooglePlaceId || '').trim(),
      logo: String(r.Logo || '').trim() || old?.logo || '',
      terms: String(r.CouponTerms || '').split(';').map((t) => t.trim()).filter(Boolean), // fine print, for the photo pop-up
      bonus: bigSpender(r.CouponDetails), // big spender bonus, or null
    };
    const google = pins[pinKey(loc)];
    const pin = google || (old && Number.isFinite(old.lat) ? { lat: old.lat, lng: old.lng } : null);
    if (pin) { loc.lat = pin.lat; loc.lng = pin.lng; loc.oldPin = !google; }
    seen.set(key, loc);
  }
  const locations = [...seen.values()];
  if (!locations.length) return null;
  // An old hand-kept pin belongs to one location; don't stack it on every location of a multi-location restaurant
  const perGroup = {};
  locations.forEach((l) => { perGroup[l.group] = (perGroup[l.group] || 0) + 1; });
  locations.forEach((l) => { if (l.oldPin && perGroup[l.group] > 1) { delete l.lat; delete l.lng; } });
  // Area line: Neighborhood typed in the sheet wins; otherwise Google's neighborhood, else the town
  for (const l of locations) if (!l.area) l.area = googleArea(l) || townFromAddress(couponAddress(l));
  fillMissingPins(locations);

  const byGroup = new Map();
  for (const l of locations) {
    const g = byGroup.get(l.group);
    const reviews = googleReviews(l);
    if (!g) byGroup.set(l.group, { ...l, count: 1, reviews });
    else { g.count += 1; g.value = g.value || l.value; g.deal = g.deal || l.deal; g.logo = g.logo || l.logo; g.reviews = Math.max(g.reviews || 0, reviews); }
  }
  const groups = [...byGroup.values()].map((g) => (g.count > 1 ? { ...g, name: g.sheetName, area: `${g.count} locations` } : g));
  return { locations, groups, stats: dealStats(locations) };
}
