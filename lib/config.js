// Central settings for the Burger Blastoff passport system.

export const SITE_URL = 'https://getbitebook.com';
export const FROM_EMAIL = 'BiteBook <info@getbitebook.com>';
export const SUPPORT_EMAIL = 'info@getbitebook.com';
// Mailing address printed on marketing emails (US email law). Taken from the GHL account profile; Will to confirm.
export const POSTAL_ADDRESS = '34 Poplar St, Newport, RI 02840';

// College clubs and student ambassadors sell passes through a link tagged ?src=<school>-<club>, e.g. asu-prosales
// (college outreach sheet). They keep CLUB_PAYOUT_CENTS for every pass, paid by hand after the event ends.
// A new school = add its prefix here (Sam, Dec 31).
export const CLUB_SCHOOLS = ['asu', 'du', 'vu'];
export const CLUB_PAYOUT_CENTS = 1000;

// Meta Pixel ID (Events Manager > Data sources). Keep it the same as PIXEL_ID in /meta-pixel.js.
// The Conversions API token is secret, so it lives in Vercel as META_CAPI_TOKEN, not here.
export const META_PIXEL_ID = '2728483774150410';

// Square location that only sells BiteBook passports ("BiteBook - Eat Local")
export const SQUARE_LOCATION_ID = 'LX3Z9VY1YFX39';

// Spinner winners are offered the full passport at this discount (popup after they claim their free coupon).
// The discounted price is set on the server, tied to the person's free coupon, so no Stripe promo code is needed.
export const SPIN_DISCOUNT_PCT = 20;
// Today's price for an event with a priceSchedule ([first day 'YYYY-MM-DD', cents], ...), else its basePriceCents
export function scheduledPrice(ev, now = new Date()) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver' }).format(now);
  let cents = ev.basePriceCents;
  for (const [day, c] of ev.priceSchedule || []) if (today >= day) cents = c;
  return cents;
}
// The crossed-out price shown next to any offer price: the event's list price (listPriceCents, e.g. $29.99) when it is
// above today's price, else today's price.
export const fullPriceCents = (ev) => Math.max(Number(ev?.listPriceCents) || 0, Number(ev?.priceCents) || 0);
// Spin price. An event's spinOfferCents (Sam, Dec 11: $14.99 pre-order deal) wins, capped at today's price so it never
// costs more than the regular page. Otherwise: with a list price set (pre-order, Will, Dec 8), spinners pay today's
// regular price shown against the crossed-out list price; without one, SPIN_DISCOUNT_PCT off today's price.
export const spinPriceCents = (ev) => {
  const today = Number(ev?.priceCents) || 0;
  const set = Number(ev?.spinOfferCents) || 0;
  if (set > 0) return Math.min(set, today);
  return (Number(ev?.listPriceCents) || 0) > today ? today : Math.round(today * (100 - SPIN_DISCOUNT_PCT) / 100);
};
// "% off" for any offer price, counted from the crossed-out price people see
// A "was" price only when someone really pays less than the crossed-out price (Will, Dec 16: with one $9.99 price
// there is none, so emails and texts drop "(normally ...)" and the strike-through instead of "$9.99 (normally $9.99)")
export const wasCents = (ev, cents) => { const f = fullPriceCents(ev); return f > (Number(cents) || 0) ? f : 0; };
export const normallyText = (ev, cents) => { const w = wasCents(ev, cents); return w ? ` (normally $${(w / 100).toFixed(2)})` : ''; };
export const pctOff = (ev, cents) => { const f = fullPriceCents(ev); return f > 0 ? Math.round((f - cents) * 100 / f) : 0; };

// Every BiteBook event. A passport belongs to one event + one city.
// To add an event: copy an entry, give it a new unique `id`, and fill in the dates and wording.
// Never change an existing event's `id` (passports are tied to it).
export const EVENTS = {
  burger: {
    id: 'burger',
    name: 'Burger Blastoff',
    coverWords: ['BURGER', 'BLASTOFF'],
    food: 'burger',            // "a burger deal at every restaurant"
    enjoy: 'Enjoy your burger',
    emoji: '🍔',
    startDate: '2026-10-15',   // first day coupons work (local time in each city)
    endDate: '2026-11-15',     // last day coupons work (inclusive)
    datesLabel: 'Oct 15 – Nov 15, 2026',
    startLabel: 'Thursday, Oct 15',
    startShort: 'Oct 15',
    endLabel: 'Nov 15, 2026',
    fileName: 'Burger-Blastoff',
    cities: ['nashville', 'phoenix'],
    // Sold through Square (see square-webhook.js), not the Stripe checkout
    onSale: false,
  },
  wings: {
    passWords: true, // Will, Dec 21, 9:36 PM: new language on every page, Wing Month too
    id: 'wings',
    name: 'Wing Month',
    coverWords: ['WING', 'MONTH'],
    food: 'wing',
    foodPlural: 'wings',       // "I'd want more than wings" in the feedback text
    enjoy: 'Enjoy your wings',
    emoji: '🍗',
    startDate: '2026-12-15',
    endDate: '2027-01-15',
    datesLabel: 'Dec 15, 2026 – Jan 15, 2027',
    startLabel: 'Tuesday, Dec 15',
    startShort: 'Dec 15',
    endLabel: 'Jan 15, 2027',
    fileName: 'Wing-Month',
    cities: ['denver', 'nashville', 'phoenix'],
    // Stripe checkout at getbitebook.com/wings/<city>
    onSale: true,
    // Price drops as the event runs out (by date in Mountain time). Spin winners always get SPIN_DISCOUNT_PCT off.
    // Will, Dec 16: one price for everyone, $9.99 (was $19.99, with $29.99 crossed out and $14.99 offers).
    // No crossed-out price, no scheduled drops (the Jan 1 $15 / Jan 9 $10 drops would now raise it), and the
    // spin / follower / story / Burger Blastoff links all land on this same price.
    basePriceCents: 999,
    // listPriceCents: none (Will, Dec 16: no crossed-out price)
    // Crossed-out price on the page's checkout box only (Will, Dec 16, 4 PM: "$9.99, with $19.99 crossed out").
    // Not a list price: emails, texts, receipts and % off stamps don't use it.
    boxWasCents: 1999,
    // Spin / pick-a-deal offer price: the same $9.99 (capped at today's price; see spinPriceCents)
    spinOfferCents: 999,
    priceSchedule: [],
    get priceCents() { return scheduledPrice(this); },
    slug: 'wings',
    // Sales page extras (all optional; sections stay hidden until filled in)
    giftLine: 'Great stocking stuffer: buy a few and forward one to each friend.',
    giftLineUntil: '2026-12-25',   // last day the stocking-stuffer line shows; from Dec 26 the line below shows instead
    giftLineAfter: 'Bringing friends? Get one for each person so everyone gets every deal.',
    // Total value of the deals per city, once known, e.g. { nashville: '$150+' }
    valueByCity: {},
    // Photos for the page, e.g. [{ src: '/photos/wings/caney-fork.jpg', alt: 'Wings at Caney Fork' }]
    photos: [],
  },
  // February 2027 all-menu book (Will, Dec 16: "Lunch & Later"; Dec 19: $19.99, per-city pages like Wing Month)
  lunch: {
    id: 'lunch',
    name: 'Lunch & Later',
    coverWords: ['LUNCH', '& LATER'],
    food: 'food',
    enjoy: 'Enjoy your meal',
    emoji: '🍽️',
    startDate: '2027-02-01',
    endDate: '2027-02-28',
    datesLabel: 'Feb 1 – 28, 2027',
    startLabel: 'Monday, Feb 1',
    startShort: 'Feb 1',
    endLabel: 'Feb 28, 2027',
    fileName: 'Lunch-and-Later',
    cities: ['denver', 'nashville', 'phoenix'],
    // Stripe checkout at getbitebook.com/lunch-and-later/<city>
    onSale: true,
    // Will, Dec 21: $30 pass, no sales or crossed-out prices (was $19.99)
    basePriceCents: 3000,
    get priceCents() { return scheduledPrice(this); },
    slug: 'lunch-and-later',
    // Sold as a BiteBook pass with VIP perks, not a coupon book (lib/shop/pages.js passify)
    passWords: true,
    valueByCity: {},
    photos: [],
  },
  // February 2027 coffee pass (Will, Dec 16: "Espresso Yourself"; Dec 21: its own page, sold separately, on pre-order at $19.99).
  // The id is `coffee` because the rating page's Pass Holders' Picks (lib/rate.js) and the sign-up page already use it.
  coffee: {
    id: 'coffee',
    name: 'Espresso Yourself',
    coverWords: ['ESPRESSO', 'YOURSELF'],
    food: 'coffee',
    foodPlural: 'coffee',
    enjoy: 'Enjoy your coffee',
    emoji: '☕',
    startDate: '2027-02-01',
    endDate: '2027-02-28',
    datesLabel: 'Feb 1 – 28, 2027',
    startLabel: 'Monday, Feb 1',
    startShort: 'Feb 1',
    endLabel: 'Feb 28, 2027',
    fileName: 'Espresso-Yourself',
    cities: ['denver', 'nashville', 'phoenix'],
    // Stripe checkout at getbitebook.com/espresso-yourself/<city>
    onSale: true,
    basePriceCents: 1999,
    get priceCents() { return scheduledPrice(this); },
    slug: 'espresso-yourself',
    passWords: true,
    valueByCity: {},
    photos: [],
  },
};

// "50% off our next coupon book" (Sam, Dec 14; messaging/FEEDBACK-REPLIES-V2-DRAFT.md in the project).
// Feedback-text answers 1, 3, 4, 5 put the lead on the next-deal list (lib/next-deal.js); when a new event's book
// drops in their city, they get a link with their own 50%-off code. The replies name what's coming next on their own:
// every event above that hasn't started yet, plus UPCOMING (events announced but not set up on the site yet; each
// drops off after its start day, and an EVENTS entry with the same name replaces it). Nothing coming = "our next coupon book".
// An event counts as dropped in a city once: onSale, its saleStart day (optional, 'YYYY-MM-DD', city time) has come,
// its buy page loads with a Buy button, it has a price, and at least minRestaurants are in that city's lineup.
// Dec 21: both February events are set up above now (they replaced the working names Wild Card Month and Coffee Month)
export const UPCOMING = [];
export const NEXT_DEAL = { pct: 50, minRestaurants: 12 };
export const foodPlural = (ev) => ev?.foodPlural || `${ev?.food || 'food'}s`;

// The event a passport (or coupon row) belongs to. Older passports have no event and are Burger Blastoff.
export function eventOf(row) {
  return EVENTS[row?.event] || EVENTS.burger;
}

// Kept for pages that are still Burger Blastoff only (lineup, nightly, staff guide)
export const EVENT = EVENTS.burger;

export const CITIES = {
  denver: {
    id: 'denver',
    name: 'Denver',
    area: 'the Denver metro area',
    region: 'Denver Metro & Front Range', // buyer-facing label: no single city (Will, Nov 29)
    instagram: 'bitebook_denver',
    tz: 'America/Denver',
    match: (itemName) => /denver/i.test(itemName),
  },
  nashville: {
    id: 'nashville',
    name: 'Nashville',
    area: 'the Greater Nashville area', // many spots are outside the city proper
    region: 'Middle Tennessee',
    instagram: 'bitebook_nashville',
    tz: 'America/Chicago',
    // Square item names for this city's passport
    match: (itemName) => /nashville/i.test(itemName),
  },
  phoenix: {
    id: 'phoenix',
    name: 'Phoenix',
    area: 'the Valley of the Sun',      // never "around Phoenix"
    region: 'The Valley',
    instagram: 'bitebook_phoenix',
    tz: 'America/Phoenix',
    match: (itemName) => /phoenix|phx/i.test(itemName),
  },
};

// Safety lock: this Square setup only makes Burger Blastoff passports. Any Square item that
// mentions another event is never turned into a burger passport; it's held and Will is emailed.
const OTHER_EVENT_ITEM = /wing|coffee|latte|espresso|taco/i;

export function cityForItem(itemName) {
  if (OTHER_EVENT_ITEM.test(itemName || '')) return null;
  return Object.values(CITIES).find((c) => c.match(itemName || '')) || null;
}

// Offset in minutes of a time zone at a given instant (e.g. -300 for UTC-5)
function tzOffsetMinutes(tz, date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date);
  const v = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const asUTC = Date.UTC(+v.year, +v.month - 1, +v.day, +v.hour, +v.minute, +v.second);
  return Math.round((asUTC - date.getTime()) / 60000);
}

// Midnight at the start of `ymd` in a city's time zone, as a Date
function localMidnight(ymd, tz) {
  const [y, m, d] = ymd.split('-').map(Number);
  const guess = new Date(Date.UTC(y, m - 1, d));
  const off = tzOffsetMinutes(tz, guess);
  return new Date(guess.getTime() - off * 60000);
}

export function eventWindow(cityId, eventId = 'burger') {
  const ev = EVENTS[eventId] || EVENTS.burger;
  const tz = CITIES[cityId].tz;
  const start = localMidnight(ev.startDate, tz);
  const [y, m, d] = ev.endDate.split('-').map(Number);
  const dayAfter = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  const end = localMidnight(dayAfter, tz); // exclusive
  return { start, end };
}

// Coupon books for events starting after Wing Month go out the day before the event (8am local), so buyers can plan
// ahead (Sam, Dec 14). Wing Month (Dec 15, 2026) keeps day one.
export const bookSendTime = (cityId, eventId) => {
  const { start } = eventWindow(cityId, eventId);
  const dayBefore = start.getTime() > Date.parse('2026-12-16T00:00:00Z');
  return new Date(start.getTime() + (dayBefore ? -16 : 8) * 3600000);
};
// "Monday, Jan 14": the day the book email goes out, for texts and the purchase email
export const bookSendLabel = (cityId, eventId) => new Intl.DateTimeFormat('en-US', { timeZone: CITIES[cityId].tz, weekday: 'long', month: 'short', day: 'numeric' }).format(bookSendTime(cityId, eventId));

// Postgres text timestamps look like "2026-10-18 23:42:00.123456+00"
export function toDate(v) {
  if (v instanceof Date) return v;
  let s = String(v).trim().replace(' ', 'T');
  s = s.replace(/(\.\d{3})\d+/, '$1');
  s = s.replace(/([+-]\d\d)$/, '$1:00');
  return new Date(s);
}

export function formatLocal(date, cityId) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: CITIES[cityId].tz,
    month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(toDate(date));
}

// Hold all coupon book emails (Will, Dec 15 8:15am: "nothing goes out yet"). While true, no book email goes out from
// anywhere (kickoff send, right after purchase, resends); books stay unsent and go out once this is set back to false.
// Only the admin page's single-order send with &override=1 gets through.
export const BOOK_SENDS_PAUSED = false; // Will, Dec 15 11:20am: send Denver and Phoenix too
// Cities whose books may go out while the hold is on (Will, Dec 15 8:44am: "send the nashville books, hold the others")
export const BOOK_SENDS_OPEN = ['nashville'];
