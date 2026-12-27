// "50% off our next coupon book" (Sam, Dec 14, 2026; project doc messaging/FEEDBACK-REPLIES-V2-DRAFT.md).
// A recurring post-event loop: the feedback text goes out the day after an event ends, and every answer points to
// the NEXT coupon books, so leads who didn't buy this time come back as buyers.
//
//   1 Price, 3 Legit, 4 More than <food>, 5 Something else (after their written answer), or several numbers:
//     a 50%-off reply, and they're on the next-deal list automatically (no keyword to reply).
//   2 Not enough spots: a referral link only (the friend gets 50% off; nothing for the referrer).
//   Referral link getbitebook.com/ref/<code>: if a new book is on sale in that city, it opens with 50% off applied;
//     if not, a short signup puts the friend on the same list.
//   Launch: an event counts as dropped in a city when it's onSale, its saleStart day has come, its buy page loads with
//     a Buy button, it has a price, and at least NEXT_DEAL.minRestaurants are in the lineup. The first time, a heads-up
//     goes to #lead-feedback; the texts go out from 11am city time the next day (at least 12 hours later), no
//     approval needed. To stop them, set NEXT_DEAL_PAUSE=1 in Vercel.
//   Each person's code: 50% off, works on every book on sale in their city (one use per book), expires at the end of
//     the month the launched event starts (e.g. February books -> dead March 1).
import { createHash } from 'node:crypto';
import { EVENTS, CITIES, UPCOMING, NEXT_DEAL, eventWindow } from './config.js';
import { query, logEvent } from './db.js';
import { sendCustomerSms } from './ghl.js';
import { noTextDay } from './nurture.js';
import { liveLineup } from './sheet.js';

const WWW = 'https://www.getbitebook.com';
const COUPON_ID = 'next-event-50';
const first = (n) => { const s = String(n || '').trim().split(/\s+/)[0]; return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'there'; };
const digits10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const andList = (n) => (n.length <= 1 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`);
const cityHour = (cityId, at = new Date()) => Number(new Intl.DateTimeFormat('en-US', { timeZone: CITIES[cityId]?.tz || 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(at));
const cityDay = (cityId, at = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: CITIES[cityId]?.tz || 'America/New_York' }).format(at);
// Texts go out 11am to 9pm city time (8pm in Nashville: Tennessee bars marketing texts 8pm-8am)
const inSendHours = (cityId, at = new Date()) => { const h = cityHour(cityId, at); return h >= 11 && h < (cityId === 'nashville' ? 20 : 21); };

export async function ensureNextDealTables() {
  await query(`CREATE TABLE IF NOT EXISTS next_deal_list (
    city text NOT NULL, phone10 text NOT NULL, name text, email text, passport_id text, from_event text,
    source text NOT NULL, picks text, ref_of text, added_at timestamptz NOT NULL DEFAULT now(),
    launch_event text, code text, sent_at timestamptz, result text, PRIMARY KEY (city, phone10))`);
  await query(`CREATE TABLE IF NOT EXISTS next_deal_launches (
    event text NOT NULL, city text NOT NULL, ready_at timestamptz NOT NULL DEFAULT now(), send_after timestamptz NOT NULL,
    people int, PRIMARY KEY (event, city))`);
  await query(`CREATE TABLE IF NOT EXISTS next_deal_refs (
    code text PRIMARY KEY, passport_id text NOT NULL UNIQUE, city text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`);
}

// ---------------------------------------------------------------- what's coming next (no one has to type it in)
// Events set up on the site that haven't started yet in this city, then UPCOMING ones not set up yet
export function comingNext(cityId, { except = null, now = new Date() } = {}) {
  const today = cityDay(cityId, now);
  const names = Object.values(EVENTS)
    .filter((e) => e.id !== except && (!cityId || (e.cities || []).includes(cityId)) && e.startDate > today)
    .sort((a, b) => a.startDate.localeCompare(b.startDate)).map((e) => e.name);
  for (const u of UPCOMING) if (u.starts > today && !names.includes(u.name)) names.push(u.name);
  return names;
}
const COMING_NEXT = [];

// ---------------------------------------------------------------- wording
// "50% off our next coupon book" / "..., Wild Card Month" / "50% off our next coupon books, Wild Card Month and Coffee Month"
function offerPhrase(names = COMING_NEXT) {
  if (!names.length) return `${NEXT_DEAL.pct}% off our next coupon book`;
  if (names.length === 1) return `${NEXT_DEAL.pct}% off our next coupon book, ${names[0]}`;
  return `${NEXT_DEAL.pct}% off our next coupon books, ${andList(names)}`;
}
const dropWord = (names = COMING_NEXT) => (names.length >= 2 ? 'they drop' : 'it drops');
// No "you're on the list" (Sam, Dec 15: people don't like being on lists)
const onList = (names) => `I'll text you your link the day ${dropWord(names)}. – Sam`;

// kind: 'price' (also any multi-pick), 'legit', 'more', 'thanks' (after a written answer to "What held you back?")
export function dealReply(kind, { name, food = 'wings', names = COMING_NEXT } = {}) {
  const f = first(name);
  const pct = `${NEXT_DEAL.pct}%`;
  switch (kind) {
    case 'legit':
      return `Fair enough, ${f}. To make it easy to try us out, you'll get ${offerPhrase(names)} 🙌\n\n${onList(names)}`;
    case 'more':
      if (!names.length) return `Makes sense! Our next coupon books go beyond ${food}, and as a thank-you you'll get ${pct} off 🙌\n\n${onList(names)}`;
      return `Makes sense! ${andList(names)} ${names.length > 1 ? 'are' : 'is'} coming up, and as a thank-you you'll get ${pct} off${names.length === 2 ? ' both' : names.length > 2 ? ' all of them' : ''} 🙌\n\n${onList(names)}`;
    case 'thanks':
      return `Thanks ${f}, that really helps. As a thank-you, you'll get ${offerPhrase(names)}. I'll text you your link the day ${dropWord(names)}. – Sam`;
    default:
      return `Totally fair, ${f}. How about ${offerPhrase(names)}? 🙌\n\n${onList(names)}`;
  }
}
export const referralReply = ({ name, link }) => `Got it, thanks ${first(name)}! Know someone who lives closer to the spots? Send them this link for ${NEXT_DEAL.pct}% off: ${link} – Sam`;
const cutoffLabel = (d) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(d);
export function launchText({ name, events, link, cutoff }) {
  const usd = (ev) => { const c = Math.round(Number(ev.priceCents) * (100 - NEXT_DEAL.pct) / 100); return `$${(c / 100).toFixed(c % 100 ? 2 : 0)}`; };
  const what = andList(events.map((e) => `${e.name} for ${usd(e)}`));
  return `Hey ${first(name)}, it's Sam from BiteBook. You're getting early access to our February passes at the members' price: ${what}. New spots are being added now.\n\n${link}\n\nGood through ${cutoffLabel(cutoff)}. – Sam`;
}
export const joinedText = (name) => `Hey ${first(name)}, it's Sam from BiteBook. Thanks for signing up! I'll text you your ${NEXT_DEAL.pct}% off link the day our next coupon book drops.\n\nReply STOP to opt out.`;

// ---------------------------------------------------------------- the list
export async function addToList({ city, phone, name = '', email = '', passportId = null, fromEvent = null, source, picks = '', refOf = null }) {
  const ten = digits10(phone);
  if (ten.length !== 10 || !CITIES[city]) return false;
  await ensureNextDealTables();
  await query(`INSERT INTO next_deal_list (city, phone10, name, email, passport_id, from_event, source, picks, ref_of)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    ON CONFLICT (city, phone10) DO UPDATE SET picks = COALESCE(EXCLUDED.picks, next_deal_list.picks)
      WHERE next_deal_list.sent_at IS NULL`, [city, ten, name || null, email || null, passportId, fromEvent, source, picks || null, refOf]);
  await logEvent('next_deal_listed', { city, source, passport: passportId });
  return true;
}

// The lead's own referral link (one per lead): getbitebook.com/ref/<FIRSTNAME + 4 letters>
export async function referralLink(lead) {
  await ensureNextDealTables();
  const have = (await query('SELECT code FROM next_deal_refs WHERE passport_id = $1', [lead.id]))[0];
  if (have) return `getbitebook.com/ref/${have.code}`;
  const base = first(lead.name).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 10) || 'FRIEND';
  for (let i = 0; i < 5; i++) {
    const tail = createHash('sha256').update(`${lead.id}:${i}`).digest('hex').replace(/[^a-f]/g, '').slice(0, 3).toUpperCase().padEnd(3, 'X');
    const code = `${base}${tail}`;
    const rows = await query('INSERT INTO next_deal_refs (code, passport_id, city) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING code', [code, lead.id, lead.city]);
    if (rows.length) return `getbitebook.com/ref/${code}`;
  }
  return `getbitebook.com/ref/${base}${Date.now().toString(36).slice(-4).toUpperCase()}`;
}

// ---------------------------------------------------------------- is a new book out?
// Events on sale in a city right now, other than `except`, that pass every check. Returns [{ ev, count }].
export async function droppedEvents(cityId, { except = null, now = new Date(), checkPage = true } = {}) {
  const out = [];
  for (const ev of Object.values(EVENTS)) {
    if (!ev.onSale || !ev.slug || ev.id === except || !(ev.cities || []).includes(cityId)) continue;
    if (ev.saleStart && cityDay(cityId, now) < ev.saleStart) continue;
    if (now >= eventWindow(cityId, ev.id).end) continue;
    if (!(Number(ev.priceCents) > 0)) continue;
    const live = await liveLineup({ cityName: CITIES[cityId].name, eventName: ev.name }).catch(() => null);
    const count = live?.stats?.count || (live?.groups || []).filter((g) => g.deal).length || 0;
    if (count < NEXT_DEAL.minRestaurants) continue;
    if (checkPage) {
      const page = await fetch(`${WWW}/${ev.slug}/${cityId}`, { redirect: 'follow', signal: AbortSignal.timeout(10000) }).catch(() => null);
      const html = page?.ok ? await page.text().catch(() => '') : '';
      if (!/data-buy/.test(html)) { await logEvent('next_deal_page_not_ready', { event: ev.id, city: cityId, status: page?.status || 0 }); continue; }
    }
    out.push({ ev, count });
  }
  return out;
}

// Midnight UTC on the 1st of the month after the event starts: the code's expiry (shown as the last day of that month)
function monthEnd(ev) {
  const [y, m] = String(ev.startDate).split('-').map(Number);
  return new Date(Date.UTC(y, m, 1));
}

async function ensureCoupon() {
  const { couponById, createCoupon } = await import('./stripe.js');
  if (await couponById(COUPON_ID)) return COUPON_ID;
  await createCoupon({ id: COUPON_ID, name: `Next coupon book - ${NEXT_DEAL.pct}% off`, percentOff: NEXT_DEAL.pct, metadata: { audience: 'next-deal' } });
  return COUPON_ID;
}

// One personal code: FIRSTNAME50 (or + 2 digits if taken). Works on each book on sale once, until `cutoff`.
export async function makeCode({ name, city, uses, cutoff, metadata, key, suffix = '50' }) {
  const { createPromotionCode } = await import('./stripe.js');
  const coupon = await ensureCoupon();
  const base = (first(name).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 12) || 'BITEBOOK') + suffix;
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = attempt === 0 ? base : `${base}${Math.floor(10 + Math.random() * 90)}`;
    try {
      const pc = await createPromotionCode({
        code, coupon, maxRedemptions: uses, expiresAt: Math.floor(cutoff.getTime() / 1000),
        metadata: { audience: 'next-deal', city, ...metadata }, idempotencyKey: `${key}-${attempt}`,
      });
      if (pc?.code) return pc.code;
    } catch (e) {
      if (!/already exists|in use/i.test(String(e.message))) throw e;
    }
  }
  throw new Error('no free code name left');
}

// ---------------------------------------------------------------- launch (15-minute job)
export async function runNextDeals({ dryRun = false, now = new Date(), perRun = 30 } = {}) {
  if (NEXT_DEAL.paused) return { ready: [], headsUp: [], sent: [], paused: true }; // no heads-ups either
  await ensureNextDealTables();
  const out = { ready: [], headsUp: [], sent: [], paused: NEXT_DEAL.paused || process.env.NEXT_DEAL_PAUSE === '1' };
  const waiting = await query(`SELECT city, from_event, count(*)::int AS n FROM next_deal_list WHERE sent_at IS NULL GROUP BY 1, 2`);
  const cities = [...new Set(waiting.map((w) => w.city))];
  for (const cityId of cities) {
    // Anyone from an older event is due once a different event's book drops in their city
    const dropped = await droppedEvents(cityId, { now });
    if (!dropped.length) continue;
    out.ready.push({ city: cityId, events: dropped.map((d) => d.ev.id) });
    const launched = await query('SELECT * FROM next_deal_launches WHERE city = $1 AND event = ANY($2)', [cityId, dropped.map((d) => d.ev.id)]);
    for (const d of dropped) {
      if (launched.find((l) => l.event === d.ev.id)) continue;
      const people = waiting.filter((w) => w.city === cityId && w.from_event !== d.ev.id).reduce((a, w) => a + w.n, 0);
      if (!people) continue;
      // Heads-up now; texts from 11am city time on the next day that's at least 12 hours away
      let send = new Date(now.getTime() + 12 * 3600000);
      while (cityHour(cityId, send) !== 11) send = new Date(send.getTime() + 3600000);
      send = new Date(send.getTime() - (send.getUTCMinutes() * 60000));
      out.headsUp.push({ city: cityId, event: d.ev.id, people, sendAfter: send.toISOString() });
      if (dryRun) continue;
      await query('INSERT INTO next_deal_launches (event, city, send_after, people) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [d.ev.id, cityId, send, people]);
      const when = new Intl.DateTimeFormat('en-US', { timeZone: CITIES[cityId].tz, weekday: 'long', hour: 'numeric', minute: '2-digit' }).format(send);
      const { post } = await import('./slack.js');
      await post('SLACK_FEEDBACK_WEBHOOK', `:rocket: *Heads-up – ${CITIES[cityId].name}*: ${d.ev.name} is live (${d.count} restaurants). ${people} ${people === 1 ? 'person' : 'people'} on the next-deal list get their ${NEXT_DEAL.pct}% off link ${when} (${CITIES[cityId].name} time). Nothing to do. To stop it, set NEXT_DEAL_PAUSE=1 in Vercel.`).catch(() => {});
      await logEvent('next_deal_heads_up', { city: cityId, event: d.ev.id, people });
    }
    if (out.paused || !inSendHours(cityId, now)) continue;
    const go = (await query('SELECT event FROM next_deal_launches WHERE city = $1 AND send_after <= $2', [cityId, now])).map((r) => r.event);
    const events = dropped.filter((d) => go.includes(d.ev.id)).map((d) => d.ev);
    if (!events.length) continue;
    if (noTextDay(cityId)) continue; // no texts Dec 24-25 (Sam, Dec 21); picks up on the 26th
    const due = await query(`SELECT * FROM next_deal_list WHERE city = $1 AND sent_at IS NULL AND NOT (COALESCE(from_event, '') = ANY($2)) ORDER BY added_at LIMIT $3`, [cityId, events.map((e) => e.id), perRun]);
    for (const person of due) {
      const mine = events.filter((e) => e.id !== person.from_event);
      // Stopped texts, or a number that can't get them
      const stopped = person.passport_id && (await query(`SELECT 1 FROM passports WHERE id = $1 AND (sms_dead_at IS NOT NULL OR COALESCE(text_ok::text, '') = '0')
        UNION SELECT 1 FROM sms_stops WHERE passport_id = $1 LIMIT 1`, [person.passport_id]).catch(() => [])).length;
      if (stopped) { if (!dryRun) await query(`UPDATE next_deal_list SET sent_at = now(), result = 'skipped_stopped' WHERE city = $1 AND phone10 = $2`, [cityId, person.phone10]); continue; }
      const cutoff = new Date(Math.max(...mine.map((e) => monthEnd(e).getTime())));
      const lastDay = new Date(cutoff.getTime() - 86400000);
      if (dryRun) { out.sent.push({ city: cityId, phone: person.phone10.slice(-4), events: mine.map((e) => e.id) }); continue; }
      let result;
      try {
        const code = await makeCode({ name: person.name, city: cityId, uses: mine.length, cutoff, metadata: { phone10: person.phone10, events: mine.map((e) => e.id).join(',') }, key: `next-deal-${cityId}-${person.phone10}-${mine[0].id}` });
        await query('UPDATE next_deal_list SET code = $3, launch_event = $4 WHERE city = $1 AND phone10 = $2', [cityId, person.phone10, code, mine.map((e) => e.id).join(',')]);
        const link = `getbitebook.com/${mine[0].slug}/${cityId}?code=${code}`;
        result = await sendCustomerSms({ cityId, name: person.name, email: person.email, phone: person.phone10, message: launchText({ name: person.name, events: mine, link, cutoff: lastDay }), kind: 'next_deal_launch', ref: person.passport_id });
        if (person.passport_id) await query(`INSERT INTO nurture_sends (passport_id, step, channel, result) VALUES ($1, 'next_deal', 'sms', $2) ON CONFLICT (passport_id, step) DO NOTHING`, [person.passport_id, String(result).slice(0, 200)]).catch(() => {});
      } catch (e) { result = `error: ${String(e.message || e).slice(0, 150)}`; }
      await query('UPDATE next_deal_list SET sent_at = now(), result = $3 WHERE city = $1 AND phone10 = $2', [cityId, person.phone10, String(result).slice(0, 200)]);
      await logEvent(String(result).startsWith('error') ? 'next_deal_failed' : 'next_deal_sent', { city: cityId, phone: person.phone10.slice(-4), result: String(result).slice(0, 120) });
      out.sent.push({ city: cityId, phone: person.phone10.slice(-4), result: String(result).slice(0, 80) });
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  return out;
}

// ---------------------------------------------------------------- referral link (getbitebook.com/ref/<code>)
// A book on sale in the referrer's city: a 50% code for the friend, straight to the page with it applied.
// Otherwise: a short "get 50% off when it drops" signup.
export async function referralDestination(code) {
  await ensureNextDealTables();
  const ref = (await query('SELECT * FROM next_deal_refs WHERE code = $1', [String(code || '').toUpperCase().slice(0, 20)]))[0];
  if (!ref) return { notFound: true };
  const from = (await query('SELECT event, name FROM passports WHERE id = $1', [ref.passport_id]))[0];
  // Refer-a-friend from the coupon book: while the referrer's own event is on sale, their friend buys that same book at
  // the regular price, tagged src=ref-<code>. Will, Dec 16: $5 paid out for every friend who buys (no free book).
  const own = from?.event ? (await droppedEvents(ref.city, { checkPage: false })).find((d) => d.ev.id === from.event) : null;
  if (own) {
    await logEvent('ref_click', { code: ref.code, city: ref.city, event: own.ev.id });
    return { url: `/${own.ev.slug}/${ref.city}?src=ref-${encodeURIComponent(ref.code)}#buy` };
  }
  const dropped = await droppedEvents(ref.city, { except: from?.event, checkPage: false });
  if (!dropped.length) return { signup: true, ref };
  const ev = dropped[0].ev;
  // One shared friend code per referrer and event round (up to 25 uses), made the first time a friend opens the link
  const cutoff = new Date(Math.max(...dropped.map((d) => monthEnd(d.ev).getTime())));
  let friendCode;
  try {
    friendCode = await makeCode({ name: ref.code.replace(/[^A-Z]/g, '').slice(0, -3) || 'FRIEND', city: ref.city, uses: 25, cutoff, suffix: 'FRIEND50', metadata: { referrer: ref.passport_id, event: ev.id }, key: `next-deal-ref-${ref.code}-${ev.id}` });
  } catch (e) {
    await logEvent('next_deal_ref_code_failed', { code: ref.code, error: String(e.message || e).slice(0, 200) });
    return { url: `/${ev.slug}/${ref.city}#buy` };
  }
  await logEvent('next_deal_ref_click', { code: ref.code, city: ref.city, event: ev.id });
  return { url: `/${ev.slug}/${ref.city}?code=${encodeURIComponent(friendCode)}&src=ref-${encodeURIComponent(ref.code)}#buy` };
}

// The friend's signup (POST from the referral page): on the list + one confirmation text
export async function joinFromReferral({ code, name, phone, consent }) {
  const ten = digits10(phone);
  if (!consent) return { error: 'Please check the box so we can text you.' };
  if (ten.length !== 10) return { error: 'Please enter a 10-digit mobile number.' };
  if (!String(name || '').trim()) return { error: 'Please enter your first name.' };
  await ensureNextDealTables();
  const ref = (await query('SELECT * FROM next_deal_refs WHERE code = $1', [String(code || '').toUpperCase().slice(0, 20)]))[0];
  if (!ref) return { error: 'This link has expired.' };
  const already = (await query('SELECT 1 FROM next_deal_list WHERE city = $1 AND phone10 = $2', [ref.city, ten])).length;
  await addToList({ city: ref.city, phone: ten, name: String(name).trim().slice(0, 60), source: 'referral', refOf: ref.passport_id });
  if (!already) {
    const result = await sendCustomerSms({ cityId: ref.city, name, phone: ten, message: joinedText(name), kind: 'next_deal_joined' }).catch((e) => `error: ${e.message}`);
    await logEvent('next_deal_ref_joined', { code: ref.code, city: ref.city, result: String(result).slice(0, 120) });
  }
  return { ok: true };
}

// ---------------------------------------------------------------- referral report
// Paid books bought through each referrer's link (checkouts.source = 'ref-<code>'), for one event.
// Will, Dec 16: $5 for every friend who buys, paid by Will by hand (was: 3 friends = free book, $5 after).
export async function referralReport(eventId = 'wings') {
  await ensureNextDealTables();
  const rows = await query(`
    SELECT r.code, r.passport_id, p.name, p.email, p.phone, p.city,
           COALESCE(SUM(c.quantity), 0)::int AS books, COUNT(c.id)::int AS orders
    FROM next_deal_refs r
    JOIN passports p ON p.id = r.passport_id
    JOIN checkouts c ON c.source = 'ref-' || r.code AND c.status = 'paid' AND c.event = $1 AND COALESCE(c.is_test::text, '0') <> '1'
    GROUP BY r.code, r.passport_id, p.name, p.email, p.phone, p.city
    ORDER BY books DESC`, [eventId]);
  return rows.map((x) => ({ ...x, owedDollars: x.books * 5 }));
}
