// Personal Instagram DM links (Will, Dec 4, 2026): getbitebook.com/f/<code>
// Each person we DM gets their own code, so every visit and sale traces back to the DM that sent it.
// The code itself says the city, the kind of contact and which opener they got:
//   city letter (d/n/p) + contact-type letter + opener number + 5 random characters, e.g. "nf1k7p2x"
// The handle each code went to lives in the DM Log sheet ("Diner DMs" tab), not here.
// The page has no Meta pixel and sales from it are never reported to Meta, so ad numbers stay clean.
import { scheduledPrice } from './config.js';

export const DM_CITY = { d: 'denver', n: 'nashville', p: 'phoenix' };
export const DM_LIST = { f: 'follower', c: 'content-ask', t: 'tagger', m: 'commenter', r: 'restaurant-follower' };

// Followers' price: this % off today's price (Will, Dec 4: 40%), so it keeps up with the scheduled price drops
export const FOLLOWER_DISCOUNT_PCT = 40;
export const followerPriceCents = (ev) => Math.round((Number(scheduledPrice(ev)) || 0) * (100 - FOLLOWER_DISCOUNT_PCT) / 100);

export function parseDmCode(raw) {
  const code = String(raw || '').toLowerCase().trim();
  const m = code.match(/^([dnp])([fctmr])(\d)([a-z0-9]{5})$/);
  if (!m) return null;
  return { code, cityId: DM_CITY[m[1]], list: DM_LIST[m[2]], opener: m[3] };
}

// Stored as the sale's source (checkouts.source, Stripe metadata), e.g. "igdm-follower-1-nf1k7p2x"
export const dmSource = (d) => `igdm-${d.list}-${d.opener}-${d.code}`;
