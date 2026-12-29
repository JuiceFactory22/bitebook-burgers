// The big spender bonus a restaurant offers on top of its deal (February 2027 on).
// The sign-up form saves it inside CouponDetails: "Deal. Limit 1 per group. | Big spender perk: $10 gift card (spend $50+)".
// bigSpender(CouponDetails) -> { min: 50, text: '$10 gift card' }, or null when there isn't one.
// Restaurants also typed their own, so the spend amount is taken out of the wording wherever it sits.
export const BONUS_LABEL = /^big spender (perk|bonus):\s*/i;

export function bigSpender(details, fallbackMin = 100) {
  const part = String(details || '').split('|').map((x) => x.trim()).find((x) => BONUS_LABEL.test(x));
  if (!part) return null;
  let text = part.replace(BONUS_LABEL, '').trim();
  let min = fallbackMin;
  const take = (re) => { const m = text.match(re); if (!m) return; min = Number(m[1]); text = text.replace(re, ' '); };
  take(/\(\s*spend\s*\$(\d+)\s*\+?\s*\)/i);                                                        // (spend $50+), added by our form
  take(/\s*(?:with|for|on|when you)\s+(?:an?\s+)?(?:any\s+)?(?:purchases?|orders?|spend|spending)?\s*(?:of|over)?\s*\$(\d+)\s*(?:\+|or more|and up)/i); // with purchase of $100 or more
  take(/\s*(?:with|for|on)\s+(?:any\s+)?(?:purchases?|orders?)\s+over\s+\$(\d+)/i);                 // with orders over $100
  take(/^spend\s+(?:more\s+)?(?:than\s+)?\$(\d+)\+?(?:\s+or more)?(?:\s+on\s+(?:an?\s+)?(?:group\s+)?orders?)?[\s,:]*(?:and\s+)?(?:to\s+)?gets?\s+/i); // Spend $100 on group order get X
  text = text.replace(/\s+/g, ' ').replace(/\s+([.,!])/g, '$1').replace(/[.\s]+$/, '').trim();
  if (!text) return null;
  return { min, text: text.charAt(0).toUpperCase() + text.slice(1) };
}

// How it reads on the pass, the redeem screen and the staff guide: "Spend $100+ and also get free churros"
export function bonusLine(b) {
  if (!b) return '';
  const t = /^\$\d+ gift card/i.test(b.text) ? `a ${b.text}` : /^[A-Z][a-z]/.test(b.text) ? b.text.charAt(0).toLowerCase() + b.text.slice(1) : b.text;
  return `Spend $${b.min}+ and also get ${t}`;
}
