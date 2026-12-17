// Tiny Neon Postgres client over Neon's HTTPS SQL endpoint (no extra packages).
// Values come back as text; callers convert numbers/timestamps as needed.

let workingEndpoint = null;

function endpointsFor(connString) {
  const host = new URL(connString).hostname;
  return [
    `https://${host.replace(/^[^.]+\./, 'api.')}/sql`,
    `https://${host}/sql`,
  ];
}

export async function query(text, params = []) {
  const conn = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!conn) throw new Error('DATABASE_URL is not set');
  const candidates = workingEndpoint ? [workingEndpoint] : endpointsFor(conn);
  let lastErr;
  for (const ep of candidates) {
    let res;
    try {
      res = await fetch(ep, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Neon-Connection-String': conn,
          'Neon-Raw-Text-Output': 'true',
          'Neon-Array-Mode': 'false',
        },
        body: JSON.stringify({ query: text, params: params.map((p) => (p === undefined ? null : p)) }),
      });
    } catch (e) {
      lastErr = e;
      continue;
    }
    if (res.status === 404) { lastErr = new Error(`404 from ${ep}`); continue; }
    const body = await res.text();
    if (!res.ok) throw new Error(`Database error (${res.status}): ${body.slice(0, 500)}`);
    workingEndpoint = ep;
    const json = JSON.parse(body);
    return json.rows || [];
  }
  throw lastErr || new Error('Could not reach database');
}

export async function initSchema() {
  await query(`CREATE TABLE IF NOT EXISTS passports (
    id text PRIMARY KEY,
    order_id text NOT NULL,
    book_index int NOT NULL,
    city text NOT NULL,
    name text,
    email text,
    phone text,
    is_test int NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    emailed_at timestamptz,
    UNIQUE (order_id, book_index)
  )`);
  await query(`CREATE TABLE IF NOT EXISTS coupons (
    token text PRIMARY KEY,
    passport_id text NOT NULL REFERENCES passports(id),
    restaurant_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    redeemed_at timestamptz,
    UNIQUE (passport_id, restaurant_id)
  )`);
  await query(`CREATE TABLE IF NOT EXISTS events (
    id bigserial PRIMARY KEY,
    at timestamptz NOT NULL DEFAULT now(),
    kind text NOT NULL,
    detail text
  )`);
  await query(`CREATE INDEX IF NOT EXISTS coupons_passport_idx ON coupons (passport_id)`);
  await ensureMultiEventSchema();
  await query(`CREATE INDEX IF NOT EXISTS passports_email_idx ON passports (lower(email))`);
}

// Multi-event + Stripe additions. Safe to run repeatedly; existing passports become Burger Blastoff.
let multiEventReady = false;
export async function ensureMultiEventSchema() {
  if (multiEventReady) return;
  await query(`ALTER TABLE passports ADD COLUMN IF NOT EXISTS event text NOT NULL DEFAULT 'burger'`);
  await query(`ALTER TABLE passports ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'square'`);
  await query(`ALTER TABLE passports ADD COLUMN IF NOT EXISTS marketing_ok int`);
  await query(`ALTER TABLE passports ADD COLUMN IF NOT EXISTS promo_code text`);
  await query(`ALTER TABLE passports ADD COLUMN IF NOT EXISTS amount_paid_cents int`);
  await query(`CREATE INDEX IF NOT EXISTS passports_phone_idx ON passports (phone)`);
  // One row per Stripe checkout started: shows the funnel (started -> paid) and abandoned checkouts
  await query(`CREATE TABLE IF NOT EXISTS checkouts (
    id text PRIMARY KEY,
    event text NOT NULL,
    city text NOT NULL,
    status text NOT NULL DEFAULT 'started',
    is_test int NOT NULL DEFAULT 0,
    source text,
    email text,
    name text,
    phone text,
    marketing_ok int,
    quantity int,
    amount_cents int,
    promo_code text,
    created_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    expired_at timestamptz
  )`);
  // "Tell me when restaurants are announced" sign-ups from the sales pages
  await query(`CREATE TABLE IF NOT EXISTS leads (
    id bigserial PRIMARY KEY,
    email text NOT NULL,
    event text NOT NULL,
    city text NOT NULL,
    source text,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (email, event, city)
  )`);
  await query(`ALTER TABLE checkouts ADD COLUMN IF NOT EXISTS recovery_sent_at timestamptz`);
  // Text-message opt-in, separate from Stripe's email marketing checkbox (1 = said yes)
  await query(`ALTER TABLE checkouts ADD COLUMN IF NOT EXISTS text_ok int`);
  await query(`ALTER TABLE passports ADD COLUMN IF NOT EXISTS text_ok int`);
  // Free single-coupon passports from the spinner page: source = 'free', one restaurant only
  await query(`ALTER TABLE passports ADD COLUMN IF NOT EXISTS free_restaurant text`);
  // Spin-winner price windows: { <offer>: <start time> }, one per offer (lib/freecoupon.js offerWindow)
  await query(`ALTER TABLE passports ADD COLUMN IF NOT EXISTS offer_windows jsonb`);
  await query(`ALTER TABLE passports ADD COLUMN IF NOT EXISTS zip text`);
  // Zip codes and restaurant addresses turned into map points (Google), so each is looked up once
  await query(`CREATE TABLE IF NOT EXISTS geocache (q text PRIMARY KEY, lat double precision, lng double precision, created_at timestamptz NOT NULL DEFAULT now())`);
  multiEventReady = true;
}

// Anything logged as an error or failure also goes to Slack #site-alerts (see lib/slack.js).
const ALERT_KIND = /(_error|_failed)$|^stripe_bad_metadata$|^unknown_items$/;
const ALERT_SKIP = new Set(['slack_error']); // a Slack failure can't be reported to Slack
// Still saved in the events table, but not posted to Slack (Sam, Dec 17):
// - the customer typed an email address that isn't a real address (Resend: "Invalid `to` field"): their typo, not ours
// - turning GHL Do Not Disturb on/off after a STOP/START text: GHL's own STOP handling already covers them
function quietAlert(kind, detail) {
  const s = JSON.stringify(detail ?? '');
  if (/Invalid `to` field/i.test(s)) return true;
  if (kind === 'ghl_error' && /^sms_dnd/.test(String(detail?.kind || ''))) return true;
  return false;
}

export async function logEvent(kind, detail) {
  try {
    await query('INSERT INTO events (kind, detail) VALUES ($1, $2)', [kind, JSON.stringify(detail ?? null)]);
  } catch (e) {
    console.error('logEvent failed', e);
    // The database itself is failing: tell Slack directly (it can't be logged)
    await sendAlert('db_error', { while: kind, error: String(e.message || e).slice(0, 200) });
  }
  if (ALERT_KIND.test(kind) && !ALERT_SKIP.has(kind) && !quietAlert(kind, detail)) await sendAlert(kind, detail);
}

async function sendAlert(kind, detail) {
  try { const { alertForEvent } = await import('./slack.js'); await alertForEvent(kind, detail); } catch (e) { console.error('alert failed', e); }
}
