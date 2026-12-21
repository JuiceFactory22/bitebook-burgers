import { randomBytes } from 'node:crypto';
import { query, ensureMultiEventSchema } from './db.js';
import { restaurantsFor, loadLineups } from './restaurants.js';

// Unambiguous characters (no 0/O, 1/l/I)
const ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function randomId(len) {
  const bytes = randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}
export const newPassportId = () => 'bb' + randomId(14);
export const newToken = () => randomId(12);

// Short, readable passport number for printing, e.g. "BB-7K4Q"
export const passportLabel = (id) => 'BB-' + id.slice(2, 6).toUpperCase();

// Readable coupon link (Dec 14, 2026): getbitebook.com/coupon/<first name>-<6 characters of the coupon id>, e.g.
// /coupon/virginia-afqmvf. Carriers filtered texts with the old random-looking /book/<id> links more often. The 6
// characters keep it private (about 2 billion combinations, plus the name has to match). /book/<id> still works.
const slugName = (name) => String(name || '').trim().split(/\s+/)[0].normalize('NFKD').replace(/[^A-Za-z]/g, '').toLowerCase().slice(0, 20) || 'guest';
export const couponSlug = (p) => `${slugName(p.name)}-${String(p.id).slice(2, 8).toLowerCase()}`;
export async function passportBySlug(slug) {
  const m = String(slug || '').toLowerCase().match(/^([a-z]{1,20})-([a-z0-9]{6})$/);
  if (!m) return null;
  const rows = await query('SELECT * FROM passports WHERE lower(substr(id, 3, 6)) = $1', [m[2]]);
  const hits = rows.filter((p) => slugName(p.name) === m[1]);
  return hits.length === 1 ? hits[0] : null;
}

export async function getPassport(id) {
  const rows = await query('SELECT * FROM passports WHERE id = $1', [id]);
  return rows[0] || null;
}

// Create passports for an order (idempotent per order + book number)
export async function createPassportsForOrder({
  orderId, books, name, email, phone, isTest = false,
  event = 'burger', source = 'square', marketingOk = null, promoCode = null, amountPaidCents = null,
  textOk = null, freeRestaurant = null, zip = null,
}) {
  // books: array of city ids, one entry per book purchased
  await ensureMultiEventSchema();
  const passports = [];
  for (let i = 0; i < books.length; i++) {
    const rows = await query(
      `INSERT INTO passports (id, order_id, book_index, city, name, email, phone, is_test, event, source, marketing_ok, promo_code, amount_paid_cents,
         text_ok, free_restaurant, zip)
       VALUES ($1, $2, $3::int, $4, $5, $6, $7, $8::int, $9, $10, $11::int, $12, $13::int, $14::int, $15, $16)
       ON CONFLICT (order_id, book_index) DO UPDATE SET order_id = EXCLUDED.order_id
       RETURNING *, (xmax = 0) AS inserted`,
      [newPassportId(), orderId, String(i), books[i], name || null, email || null, phone || null, isTest ? '1' : '0',
        event, source, marketingOk === null ? null : (marketingOk ? '1' : '0'), promoCode, amountPaidCents === null ? null : String(amountPaidCents),
        textOk === null ? null : (textOk ? '1' : '0'), freeRestaurant, zip],
    );
    const p = rows[0];
    await ensureCoupons(p);
    passports.push(p);
  }
  return passports;
}

// Make sure the passport has one coupon per active restaurant in its city, for its event.
// Called whenever a passport is opened, so newly added restaurants appear automatically.
// A free spinner passport (free_restaurant set) only ever gets that one restaurant's coupon.
export async function ensureCoupons(passport) {
  await loadLineups(); // wheel + coupons from the backend sheet (lib/restaurants.js)
  const all = restaurantsFor(passport.city, passport.event || 'burger');
  const list = passport.free_restaurant ? all.filter((r) => r.id === passport.free_restaurant) : all;
  if (list.length) {
    const values = [];
    const params = [];
    list.forEach((r, i) => {
      values.push(`($${i * 3 + 1}, $${i * 3 + 2}, $${i * 3 + 3})`);
      params.push(newToken(), passport.id, r.id);
    });
    await query(
      `INSERT INTO coupons (token, passport_id, restaurant_id) VALUES ${values.join(', ')}
       ON CONFLICT (passport_id, restaurant_id) DO NOTHING`,
      params,
    );
  }
  return query('SELECT * FROM coupons WHERE passport_id = $1', [passport.id]);
}

export async function getCoupon(token) {
  const rows = await query(
    `SELECT c.*, p.city, p.name, p.is_test, p.id AS passport_id, to_jsonb(p)->>'voided_at' AS voided_at,
            COALESCE(to_jsonb(p)->>'event', 'burger') AS event
     FROM coupons c JOIN passports p ON p.id = c.passport_id
     WHERE c.token = $1`,
    [token],
  );
  return rows[0] || null;
}

// Atomically redeem; returns the updated row, or null if it was already redeemed
export async function redeemCoupon(token) {
  const rows = await query(
    `UPDATE coupons SET redeemed_at = now() WHERE token = $1 AND redeemed_at IS NULL RETURNING *`,
    [token],
  );
  return rows[0] || null;
}

// How many coupons this person has redeemed this event in this city, and how many they hold.
// Same person = same phone (spin coupon + bought book count together); no phone = just this passport.
export async function redemptionCount(passportId) {
  const rows = await query(
    `WITH me AS (SELECT id, city, COALESCE(to_jsonb(p)->>'event', 'burger') AS ev,
                        NULLIF(right(regexp_replace(COALESCE(phone, ''), '\\D', '', 'g'), 10), '') AS ph
                 FROM passports p WHERE id = $1),
          mine AS (SELECT p.id, p.free_restaurant FROM passports p, me
                   WHERE p.city = me.city AND COALESCE(to_jsonb(p)->>'event', 'burger') = me.ev
                     AND to_jsonb(p)->>'voided_at' IS NULL
                     AND (p.id = me.id OR (me.ph IS NOT NULL AND right(regexp_replace(COALESCE(p.phone, ''), '\\D', '', 'g'), 10) = me.ph)))
     SELECT count(c.redeemed_at)::int AS redeemed, count(c.token)::int AS total,
            bool_or(m.free_restaurant IS NULL) AS has_book
     FROM mine m LEFT JOIN coupons c ON c.passport_id = m.id`,
    [passportId],
  );
  const r = rows[0];
  if (!r) return { redeemed: 1, total: 1, has_book: false };
  // The database answers in text ("t"/"f"), and "f" counts as true in JavaScript, so every
  // #redemptions post said "book buyer" (Sam, Dec 21). Turn it into a real true/false here.
  return { ...r, has_book: r.has_book === true || r.has_book === 't' || r.has_book === 'true' };
}

export async function undoRedemption(token) {
  const rows = await query(`UPDATE coupons SET redeemed_at = NULL WHERE token = $1 RETURNING *`, [token]);
  return rows[0] || null;
}

// Support: cancel every passport on an order (coupons stop working, the PDF link shows 'cancelled')
export async function ensureVoidColumns() {
  await query('ALTER TABLE passports ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ');
  await query('ALTER TABLE passports ADD COLUMN IF NOT EXISTS void_reason TEXT');
}

export async function voidOrder(orderId, reason) {
  await ensureVoidColumns();
  return query('UPDATE passports SET voided_at = now(), void_reason = $2 WHERE order_id = $1 AND voided_at IS NULL RETURNING id, city, name, email', [orderId, reason]);
}
