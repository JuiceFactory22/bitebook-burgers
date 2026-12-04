// Email check for the spin claim form (Dec 4, 2026). Used on the server (lib/shop/spin.js doClaim) and,
// as the same function text, in the page's own script, so the form and the server agree.
// Why: a few claims got past the old loose check with emails that Resend and GHL then refused
// (wrong shape, or a non-standard character), so the person missed the follow-up emails and GHL.
// Kept ES5 on purpose: the functions are copied into the page with Function.toString().

// Removes what the person can't see or didn't mean: spaces anywhere (incl. no-break and zero-width ones),
// and dots at the very end (a phone's double-space turns into ". ").
export function cleanEmail(raw) {
  return String(raw || '')
    .replace(/[\s\u00a0\u180e\u2000-\u200f\u2028\u2029\u202f\u205f\u2060\u3000\ufeff]+/g, '')
    .replace(/\.+$/, '')
    .toLowerCase();
}

// True for any normal address: letters, digits and . _ + - etc. before the @; a real-looking domain after it
// with an ending of 2+ letters (.com, .net, .org, .edu, .co.uk, .photography...).
// False for: no @, nothing after the dot, two dots in a row, or characters email services refuse (accents, curly quotes, emoji).
export function emailLooksValid(email) {
  if (!email || email.length > 254) return false;
  var at = email.lastIndexOf('@');
  if (at < 1 || at > 64) return false;
  var local = email.slice(0, at), domain = email.slice(at + 1);
  if (!/^[a-z0-9!#$%&'*+\/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+\/=?^_`{|}~-]+)*$/i.test(local)) return false;
  return /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+([a-z]{2,}|xn--[a-z0-9-]+)$/i.test(domain);
}

// A suggestion only (never blocks): common misspellings of the big email providers.
export function emailSuggestion(email) {
  var fix = {
    'gmial.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gamil.com': 'gmail.com', 'gmal.com': 'gmail.com', 'gmaill.com': 'gmail.com',
    'gnail.com': 'gmail.com', 'gmail.co': 'gmail.com', 'gmail.con': 'gmail.com', 'gmail.cm': 'gmail.com', 'gmail.om': 'gmail.com',
    'yahooo.com': 'yahoo.com', 'yaho.com': 'yahoo.com', 'yahoo.con': 'yahoo.com', 'yahoo.cm': 'yahoo.com',
    'hotmial.com': 'hotmail.com', 'hotmal.com': 'hotmail.com', 'hotmail.con': 'hotmail.com', 'hotmail.co': 'hotmail.com',
    'outlok.com': 'outlook.com', 'outlook.con': 'outlook.com', 'outloo.com': 'outlook.com',
    'iclod.com': 'icloud.com', 'icloud.con': 'icloud.com', 'icloud.co': 'icloud.com', 'icoud.com': 'icloud.com',
    'aol.con': 'aol.com', 'comcast.con': 'comcast.net'
  };
  var at = email.lastIndexOf('@');
  var d = at > 0 ? email.slice(at + 1) : '';
  return fix[d] ? email.slice(0, at + 1) + fix[d] : '';
}
