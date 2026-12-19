// Personal Instagram DM links (Will, Dec 4, 2026): getbitebook.com/f/<code>
// Each person we DM gets their own code, so every visit and sale traces back to the DM that sent it.
// The code itself says the city, the kind of contact and which opener they got:
//   city letter (d/n/p) + contact-type letter + opener number + 5 random characters, e.g. "nf1k7p2x"
// The handle each code went to lives in the DM Log sheet ("Diner DMs" tab), not here.
// The page has no Meta pixel and sales from it are never reported to Meta, so ad numbers stay clean.
import { scheduledPrice, pctOff } from './config.js';

export const DM_CITY = { d: 'denver', n: 'nashville', p: 'phoenix' };
export const DM_LIST = { f: 'follower', c: 'content-ask', t: 'tagger', m: 'commenter', r: 'restaurant-follower' };

// Followers' price (Will, Dec 8): a flat $14.99, shown against the crossed-out $29.99 list price.
// (Was 40% off today's price, which dropped it to $11.99 when the regular price went to $19.99.)
// Never above today's regular price. What happens at the Jan 1 / Jan 9 price drops is still to be decided by Will.
export const FOLLOWER_PRICE_CENTS = 1499;
export const followerPriceCents = (ev, d) => (isFreeDm(d) ? 0 : Math.min(FOLLOWER_PRICE_CENTS, Number(scheduledPrice(ev)) || 0));
// Restaurant taggers (Will, Dec 19): people who tagged a partner restaurant get the whole book free through their
// own link (DM wording in outreach/ORGANIC-GROWTH-PLAN.md). One free book per link; a 100%-off Stripe coupon
// brings checkout to $0, so no card is asked for.
export const isFreeDm = (d) => !!d && d.list === 'tagger';
export const TAGGER_FREE_COUPON = process.env.TAGGER_FREE_COUPON || 'REZyVIhY';
// % off as people see it on the page (counted from the crossed-out price), used in labels and Stripe metadata
export const followerPctOff = (ev) => pctOff(ev, followerPriceCents(ev));
export const FOLLOWER_DISCOUNT_PCT = 50; // label only: $14.99 vs the crossed-out $29.99

export function parseDmCode(raw) {
  const code = String(raw || '').toLowerCase().trim();
  const m = code.match(/^([dnp])([fctmr])(\d)([a-z0-9]{5})$/);
  if (!m) return null;
  return { code, cityId: DM_CITY[m[1]], list: DM_LIST[m[2]], opener: m[3] };
}

// Stored as the sale's source (checkouts.source, Stripe metadata), e.g. "igdm-follower-1-nf1k7p2x"
export const dmSource = (d) => `igdm-${d.list}-${d.opener}-${d.code}`;
