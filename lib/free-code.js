// Free-book codes for people Will messages (Dec 26, 2026). Used by api/free-code.js.
// Every code here: works unlimited times (Will, Dec 21), ends with the event, and is checked before it's handed out.
import { EVENTS } from './config.js';
import { promotionCodeByCode, createPromotionCode } from './stripe.js';

export const FREE_COUPON = 'q34di0OE'; // Stripe: "Friends - free book (100% off)"
const SITE = 'https://www.getbitebook.com';

// The book running in this city on this day ('YYYY-MM-DD')
export function runningEvent(city, today) {
  return Object.values(EVENTS).find((e) => e.onSale && e.slug && e.cities.includes(city) && e.startDate <= today && today <= e.endDate) || null;
}

// End of the event's last day, Eastern time or a little later, in Unix seconds
export const expiryOf = (ev) => Date.parse(`${ev.endDate}T05:00:00Z`) / 1000 + 86400;

// Short codes from an Instagram handle: we_eat_nash -> WEEATNASH, 11thnailspa.hendersonville -> 11THNAILSPA
export function codeIdeas(handle) {
  const words = String(handle || '').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  let base = '';
  for (const w of words) { if (base && (base + w).length > 12) break; base += w; }
  base = base.slice(0, 12);
  if (base.length < 3) base = `${base}BITE`;
  return [base, `${base}VIP`, `${base}FREE`, `${base}2`, `${base}3`];
}

const couponOf = (pc) => { const c = pc.promotion?.coupon ?? pc.coupon; return typeof c === 'object' ? c?.id : c; };
const usable = (pc, until) => pc.active && !pc.max_redemptions && couponOf(pc) === FREE_COUPON && (!pc.expires_at || pc.expires_at >= until);

export class Plain extends Error {} // a message that is fine to show Will as is

export async function freeCode({ city, handle, code, today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Denver' }), check = false }) {
  const ev = runningEvent(city, today);
  if (!ev) throw new Plain(`no BiteBook is running in ${city || 'that city'} today, so there is no free book to give`);
  if (check) return { event: ev.name };
  const until = expiryOf(ev);
  const want = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code && (want.length < 3 || want.length > 20)) throw new Plain('a code needs 3 to 20 letters or numbers');
  for (const c of want ? [want] : codeIdeas(handle)) {
    const old = await promotionCodeByCode(c);
    if (old && usable(old, until)) return out(ev, city, c, false);
    if (old?.active) {
      if (want) throw new Plain(`${c} already exists with different rules (a use limit, end date or discount). Pick another name`);
      continue;
    }
    const made = await createPromotionCode({
      code: c, coupon: FREE_COUPON, maxRedemptions: null, expiresAt: until,
      metadata: { audience: 'influencer-free', event: ev.id, city, for: String(handle || '').slice(0, 60), source: 'slack' },
    });
    if (!usable(made, until)) throw new Error(`Stripe made ${c} with the wrong settings`);
    return out(ev, city, c, true);
  }
  throw new Plain('every short name for this person is taken. Type `code NAME` with a name you like');
}

const out = (ev, city, code, created) => ({
  code, created, event: ev.name, ends: ev.endDate, link: `${SITE}/${ev.slug}/${city}?code=${code}#buy`,
});
