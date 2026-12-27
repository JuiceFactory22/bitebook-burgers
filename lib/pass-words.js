// One place for "pass, not coupon book" in every text and email a customer gets (Will, Dec 27, 2026; wording guide:
// copy/WORDING-GUIDE.md in the project). It runs right before sending, so older templates can't slip the old words through.
// Links, attributes and the reply keywords (DEAL, PASS; COUPON and BOOK still work) are never touched: those have to keep working.
const KEEP = /(https?:\/\/[^\s"'<>]+|(?:www\.)?getbitebook\.com\/[^\s"'<>]+|\b(?:href|src|id|class|name|style)="[^"]*"|\b(?:reply|text)(?:\s+back)?(?:\s+with)?\s+["“]?(?:COUPON|BOOK)\b)/;
const like = (from, to) => (from === from.toUpperCase() && /[A-Z]{2}/.test(from) ? to.toUpperCase() : /^[A-Z]/.test(from) ? to[0].toUpperCase() + to.slice(1) : to);
const RULES = [
  [/\ba BiteBook coupon\b/gi, 'a BiteBook pass'],
  [/\bcoupon books\b/gi, 'passes'], [/\bcoupon book\b/gi, 'pass'],
  [/\bfree coupons\b/gi, 'free deals'], [/\bfree coupon\b/gi, 'free deal'],
  [/\bcoupons\b/gi, 'perks'], [/\bcoupon\b/gi, 'perk'],
  [/\bpassports\b/gi, 'passes'], [/\bpassport\b/gi, 'pass'],
];
// "book" only where it means the thing you buy, never "book a table"
const BOOK = /\b(your|the|my|this|that|whole|another|each|every|free|one|a|BiteBook|Wing Month|next) (books?)\b(?!\s+(?:a|your|online|now)\b)/gi;
const swap = (s) => {
  for (const [re, to] of RULES) s = s.replace(re, (m) => like(m, to));
  return s.replace(BOOK, (m, d, b) => `${d} ${like(b, /s$/i.test(b) ? 'passes' : 'pass')}`);
};
export const passText = (s) => (typeof s === 'string' ? s.split(new RegExp(KEEP.source, 'i')).map((part, i) => (i % 2 ? part : swap(part))).join('') : s);
