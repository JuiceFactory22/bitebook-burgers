// Is this an email address that mail services (Resend, GoHighLevel) will accept?
// Stricter than "has an @ and a dot": catches typos like "jo@gmail..com", "jo@gmail.com.", "jo,smith@x.com".
const EMAIL = /^([A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*)@((?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24})$/;

export function isValidEmail(e) {
  const s = String(e || '').trim();
  const m = s.length <= 254 && s.match(EMAIL);
  return Boolean(m) && m[1].length <= 64;
}
