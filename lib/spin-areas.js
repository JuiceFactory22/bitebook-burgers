// Areas for the spin page's "Where do you eat out most?" drop-down (area page, Dec 9, 2026).
// Page: getbitebook.com/spin/<event>/<city>/area. Each area's wheel = 6 live deals, one slice per restaurant
// (multi-location restaurants use their nearest location), worked out from the saved map pins when the page is built
// (never while a visitor waits). Each restaurant belongs to one area's list: the nearest center, if within that
// area's miles. Wheel = a random 6 from the area's list, reshuffled each time the page is rebuilt; fewer than 6 →
// topped up with the closest restaurants outside it. Restaurants in no area are only on "Anywhere".
// New restaurants join the right wheels by themselves.
// Centers and names: Sam's grouping, Dec 9 (zones that have 6+ deals within 5–7 miles). Anything else is only on the
// "Anywhere in <city>" wheel (today's city-wide wheel).
// No imports: middleware.js uses this file too, to pre-select the visitor's likely area from Vercel's location headers.

export const AREAS = {
  denver: [
    { id: 'downtown', name: 'Downtown, Five Points & Cap Hill', lat: 39.757, lng: -104.985, miles: 3 },
    { id: 'south', name: 'South Denver & Wash Park', lat: 39.680, lng: -104.950, miles: 4 },
    { id: 'aurora', name: 'Aurora', lat: 39.705, lng: -104.835, miles: 5 },
    { id: 'northwest', name: 'Arvada, Westminster & Northglenn', lat: 39.845, lng: -105.035, miles: 7 },
    { id: 'dtc', name: 'DTC & Lone Tree', lat: 39.585, lng: -104.875, miles: 6 },
  ],
  nashville: [
    { id: 'downtown', name: 'Downtown, Midtown & Germantown', lat: 36.163, lng: -86.780, miles: 3 },
    { id: 'donelson', name: 'Donelson, Hermitage & Mt. Juliet', lat: 36.180, lng: -86.640, miles: 5 },
    { id: 'franklin', name: 'Franklin & Spring Hill', lat: 35.925, lng: -86.880, miles: 6 },
    { id: 'north', name: 'Madison, Goodlettsville & Hendersonville', lat: 36.290, lng: -86.700, miles: 6 },
  ],
  phoenix: [
    { id: 'tempe', name: 'Tempe & West Mesa', lat: 33.400, lng: -111.890, miles: 5 },
    { id: 'central', name: 'Central Phoenix & South Scottsdale', lat: 33.475, lng: -111.990, miles: 6 },
    { id: 'glendale', name: 'Glendale & Deer Valley', lat: 33.630, lng: -112.150, miles: 6 },
    { id: 'north', name: 'North Scottsdale & Cave Creek', lat: 33.700, lng: -111.930, miles: 8 },
  ],
};

export const ANYWHERE = 'all';

// A visitor counts as "in" an area when their rough location is this close to its center; otherwise "Anywhere"
const NEAR_MILES = 10;

export function miles(aLat, aLng, bLat, bLng) {
  const r = (d) => (d * Math.PI) / 180;
  const h = Math.sin(r(bLat - aLat) / 2) ** 2 + Math.cos(r(aLat)) * Math.cos(r(bLat)) * Math.sin(r(bLng - aLng) / 2) ** 2;
  return 7917.6 * Math.asin(Math.sqrt(h));
}

export const areasFor = (cityId) => AREAS[cityId] || [];
export const isArea = (cityId, id) => id === ANYWHERE || areasFor(cityId).some((a) => a.id === id);

// Likely area for a rough location (Vercel's x-vercel-ip-latitude / -longitude), or "all"
export function nearestArea(cityId, lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return ANYWHERE;
  let best = ANYWHERE, bestMi = NEAR_MILES;
  for (const a of areasFor(cityId)) {
    const d = miles(lat, lng, a.lat, a.lng);
    if (d <= bestMi) { best = a.id; bestMi = d; }
  }
  return best;
}
