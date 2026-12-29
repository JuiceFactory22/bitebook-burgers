// Delivery email via Resend (plain fetch). Needs RESEND_API_KEY.
import { bonusLine } from './bonus.js';
import { CITIES, eventOf, FROM_EMAIL, SUPPORT_EMAIL, SITE_URL, eventWindow, POSTAL_ADDRESS } from './config.js';
import { esc, emailPreheader } from './html.js';
import { passportLabel } from './passports.js';

function firstName(n) {
  const s = String(n || '').trim().split(/\s+/)[0];
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'there';
}

// New look (Sam, Dec 14): built in nurture.js with the same design as the lead emails. If anything there fails
// (photo sheet down etc.), the plain version below still goes out.
async function redesigned(kind, args) {
  try { const { buyerEmail } = await import('./nurture.js'); return await buyerEmail(kind, args); } catch (e) { console.error('buyer email redesign failed', e); return null; }
}

export async function sendPassportEmail({ to, name, passports, pdfs }) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY is not set');
  const cityIds = [...new Set(passports.map((p) => p.city))];
  const cityNames = cityIds.map((c) => CITIES[c].name).join(' & ');
  const multi = passports.length > 1;
  const ev = eventOf(passports[0]);
  const started = cityIds.every((c) => new Date() >= eventWindow(c, ev.id).start);

  const subject = multi
    ? `Your ${passports.length} ${ev.name} coupon books are here ${ev.emoji}`
    : `Your ${ev.name} coupon book is here ${ev.emoji}`;

  const buttons = passports.map((p, i) => `
    <tr><td style="padding:6px 0">
      <a href="${SITE_URL}/book/${p.id}" style="display:block;background:#C8371D;color:#ffffff;text-decoration:none;font-weight:700;font-size:17px;text-align:center;padding:16px;border-radius:12px;border:2px solid #1F1A15">
        Open ${multi ? `coupon book ${i + 1} (${esc(CITIES[p.city].name)}, ${esc(passportLabel(p.id))})` : `my ${esc(CITIES[p.city].name)} coupon book`} →
      </a>
    </td></tr>`).join('');

  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light"><style>:root{color-scheme:light only;supported-color-schemes:light}</style></head><body style="margin:0;background:#000000;font-family:Helvetica,Arial,sans-serif;color:#1F1A15">
${emailPreheader(`${multi ? `Your ${passports.length} coupon books` : 'Your coupon book'} for ${cityNames}, plus how to use it.`)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#000000"><tr><td align="center" style="padding:20px 10px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:2.5px solid #1F1A15;border-radius:14px;overflow:hidden">
  <tr><td style="background:#1F1A15;padding:12px 20px;color:#FBF4E4;font-size:22px;font-weight:800;line-height:32px"><img src="https://www.getbitebook.com/img/bitebook-logo-email.png" width="172" height="32" alt="BiteBook" style="display:inline-block;vertical-align:middle;border:0;color:#FBF4E4;font-size:21px;font-weight:800">
    <span style="float:right;color:#F2B33D;font-family:Courier,monospace;font-size:12px;letter-spacing:1.5px;line-height:30px">${esc(ev.name.toUpperCase())}</span></td></tr>
  <tr><td style="padding:26px 22px 8px">
    <div style="font-size:26px;font-weight:800;line-height:1.15">Hey ${esc(firstName(name))}, your coupon book${multi ? 's are' : ' is'} here!</div>
    <p style="font-size:16px;line-height:1.5;margin:14px 0 6px">${multi ? `Your ${passports.length} ${esc(ev.name)} coupon books` : `Your ${esc(ev.name)} coupon book`} for <b>${esc(cityNames)}</b> ${multi ? 'are' : 'is'} attached as a PDF, and you can open ${multi ? 'them' : 'it'} anytime with the button below.</p>
    ${multi ? `<p style="font-size:15px;line-height:1.5;margin:6px 0;color:#5E5246">Each coupon book has its own coupons. Keep one and forward the other to whoever's coming along.</p>` : ''}
  </td></tr>
  <tr><td style="padding:6px 22px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${buttons}</table></td></tr>
  <tr><td style="padding:14px 22px 4px">
    <div style="background:#F2B33D;border:2px solid #1F1A15;border-radius:12px;padding:14px 16px">
      <div style="font-family:Courier,monospace;font-size:12px;font-weight:700;letter-spacing:1.5px">HOW IT WORKS</div>
      <ol style="margin:8px 0 0;padding-left:20px;font-size:15px;line-height:1.55">
        <li>Visit any restaurant in your coupon book${started ? '' : ` starting <b>${esc(ev.startLabel)}</b>`}.</li>
        <li>Tell your server up front: "I have a BiteBook coupon."</li>
        <li>Open that restaurant's page and show them the QR code at the bottom. They scan it and tap Redeem. Enjoy!</li>
      </ol>
      <div style="margin-top:10px;font-size:14px;line-height:1.5"><b>Be a good BiteBooker:</b> be kind and patient, tip on the full value, and remember add-ons, toppings and tax are extra. Great guests keep the deals coming for everyone.</div>
    </div>
  </td></tr>
  <tr><td style="padding:14px 22px 22px;font-size:14px;line-height:1.55;color:#5E5246">
    Coupons work <b style="color:#C8371D">${esc(ev.datesLabel)}</b>, one time each. Please don't scan your own QR codes; that's your server's job.
    We're adding restaurants all month, and your coupon book link always shows the latest lineup.<br><br>
    Questions? Just reply to this email or write to ${esc(SUPPORT_EMAIL)}.
  </td></tr>
  <tr><td style="background:#1F1A15;color:#FBF4E4;padding:12px 22px;font-family:Courier,monospace;font-size:12px">getbitebook.com</td></tr>
</table></td></tr></table></body></html>`;

  const text = [
    `Hey ${firstName(name)}, your ${ev.name} coupon book${multi ? 's are' : ' is'} here!`,
    '',
    ...passports.map((p, i) => `${multi ? `Coupon book ${i + 1}` : 'Your coupon book'} (${CITIES[p.city].name}): ${SITE_URL}/book/${p.id}`),
    '',
    'How it works:',
    `1. Visit any restaurant in your coupon book${started ? '' : ` starting ${ev.startLabel}`}.`,
    '2. Tell your server up front: "I have a BiteBook coupon."',
    "3. Show them the QR code on that restaurant's page. They scan it and tap Redeem.",
    '',
    'Be a good BiteBooker: be kind and patient, tip on the full value, and remember add-ons, toppings and tax are extra.',
    '',
    `Coupons work ${ev.datesLabel}, one time each.`,
    `Questions? Reply to this email or write to ${SUPPORT_EMAIL}.`,
  ].join('\n');

  const nu = await redesigned('book', { name, ev, city: CITIES[passports[0].city], passports, started });
  const attachments = passports.map((p, i) => ({
    filename: `BiteBook-${ev.fileName}-${CITIES[p.city].name}${multi ? `-${i + 1}` : ''}.pdf`,
    content: Buffer.from(pdfs[i]).toString('base64'),
  }));

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM_EMAIL, to: [to], reply_to: SUPPORT_EMAIL, subject: nu?.subject || subject, html: nu?.html || html, text: nu?.text || text, attachments }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Resend failed (${res.status}): ${JSON.stringify(json).slice(0, 300)}`);
  return json; // { id }
}

// Internal alert to the team (info@ and will@)
export async function sendTeamAlert({ subject, html }) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY is not set');
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM_EMAIL, to: [SUPPORT_EMAIL, 'will@getbitebook.com'], subject, html }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Resend failed (${res.status}): ${JSON.stringify(json).slice(0, 300)}`);
  return json;
}

// Kickoff packet for a participating restaurant, with its printable staff guide attached
export async function sendRestaurantPacket({ to, contactName, restaurant: r, pdf, contact }) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY is not set');
  const f0 = String(contactName || '').trim().split(/\s+/)[0];
  const first = f0 ? f0.charAt(0).toUpperCase() + f0.slice(1) : 'there';
  const ev = eventOf(r); // this restaurant's event (Wing Month, ...)
  const terms = [r.condition, ...r.terms].filter(Boolean).map((t, i) => (i ? t.charAt(0).toLowerCase() + t.slice(1) : t)).join(', ');
  const day = (ymd) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric' }).format(new Date(`${ymd}T12:00:00Z`));
  const runs = ev.startDate.slice(0, 7) === ev.endDate.slice(0, 7) ? `${day(ev.startDate)} to ${Number(ev.endDate.slice(8))}` : `${day(ev.startDate)} to ${day(ev.endDate)}`;
  const before = new Date() < new Date(`${ev.startDate}T12:00:00Z`);
  // Wording: Sam, Dec 29
  const subject = `Your staff guide for ${ev.name}${before ? `, starting ${day(ev.startDate)}` : ''}`;
  const h = (t) => `<b style="display:block;font-size:17px;margin:0 0 4px">${t}</b>`;
  const para = (t) => `<p style="margin:0 0 16px">${t}</p>`;
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light"><style>:root{color-scheme:light only;supported-color-schemes:light}</style></head><body style="margin:0;background:#ffffff;font-family:Helvetica,Arial,sans-serif;color:#1F1A15">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:20px 10px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:2.5px solid #1F1A15;border-radius:14px;overflow:hidden">
<tr><td style="background:#1F1A15;padding:16px 22px;line-height:0"><img src="${SITE_URL}/img/bitebook-logo-email.png" width="150" height="28" alt="BiteBook" style="display:inline-block;border:0;color:#FBF4E4;font-size:20px;font-weight:800"></td></tr>
<tr><td style="padding:24px 22px 8px;font-size:16px;line-height:1.55">
${para(`Hi ${esc(first)},`)}
${para(`${esc(ev.name)} runs ${runs}. Your one-page staff guide is attached, and it takes about 2 minutes to read.`)}
<div style="background:#F2B33D;border:2px solid #1F1A15;border-radius:12px;padding:14px 16px;margin:0 0 18px">${h('Your deal')}${esc(r.short || r.deal)}${terms ? `<br>${esc(terms)}` : ''}${r.bonus ? `<br>${esc(bonusLine(r.bonus))}` : ''}</div>
${h('How it works')}
<ol style="margin:0 0 16px;padding-left:22px">
<li>The guest shows their BiteBook pass on their phone.</li>
<li>They tap the QR code and slide while your server watches. Your server can also scan it and slide.</li>
<li>Green means give them the deal. Red means it's already been used.</li>
</ol>
${para('Please print the guide and have your staff try the practice code.')}
${para(`If a guest is unhappy or something doesn't work, just let us know${contact ? ` at ${esc(contact)}` : ''}. We'll refund them and cover their meal.`)}
${para("If anything about your deal looks wrong, reply and we'll fix it.")}
${para('Will')}
</td></tr></table></td></tr></table></body></html>`;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: FROM_EMAIL, to, reply_to: SUPPORT_EMAIL, subject, html,
      attachments: [{ filename: `BiteBook-Staff-Guide-${r.name.replace(/[^A-Za-z0-9]+/g, '-')}.pdf`, content: Buffer.from(pdf).toString('base64') }],
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Resend failed (${res.status}): ${JSON.stringify(json).slice(0, 300)}`);
  return json;
}

// "You're in!" email right after a Stripe purchase, for events that haven't started yet.
// The coupon books themselves are emailed at kickoff (admin send action with &event=<id>).
export async function sendPurchaseConfirmation({ to, name, ev, city, quantity, amountCents, passports = [] }) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY is not set');
  const many = quantity > 1;
  const paid = `$${(Number(amountCents || 0) / 100).toFixed(2)}`;
  const subject = `You're in for ${ev.name}! ${ev.emoji}`;
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light"><style>:root{color-scheme:light only;supported-color-schemes:light}</style></head><body style="margin:0;background:#000000;font-family:Helvetica,Arial,sans-serif;color:#1F1A15">
${emailPreheader(`Your coupon book lands in your inbox ${ev.startLabel}.`)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#000000"><tr><td align="center" style="padding:20px 10px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:2.5px solid #1F1A15;border-radius:14px;overflow:hidden">
  <tr><td style="background:#1F1A15;padding:12px 20px;color:#FBF4E4;font-size:22px;font-weight:800;line-height:32px"><img src="https://www.getbitebook.com/img/bitebook-logo-email.png" width="172" height="32" alt="BiteBook" style="display:inline-block;vertical-align:middle;border:0;color:#FBF4E4;font-size:21px;font-weight:800">
    <span style="float:right;color:#F2B33D;font-family:Courier,monospace;font-size:12px;letter-spacing:1.5px;line-height:30px">${esc(ev.name.toUpperCase())}</span></td></tr>
  <tr><td style="padding:26px 22px 8px">
    <div style="font-size:26px;font-weight:800;line-height:1.15">You're in, ${esc(firstName(name))}!</div>
    <p style="font-size:16px;line-height:1.5;margin:14px 0 6px">Thanks for getting ${many ? `<b>${quantity} ${esc(ev.name)} coupon books</b>` : `your <b>${esc(ev.name)} coupon book</b>`} for <b>${esc(city.name)}</b>. You're supporting local restaurants, and we can't wait for you to dig in.</p>
  </td></tr>
  <tr><td style="padding:10px 22px 4px">
    <div style="background:#F2B33D;border:2px solid #1F1A15;border-radius:12px;padding:14px 16px;font-size:15px;line-height:1.55">
      <div style="font-family:Courier,monospace;font-size:12px;font-weight:700;letter-spacing:1.5px">WHAT HAPPENS NEXT</div>
      ${passports.length ? 'Your coupon book link is below.' : ''} We'll remind you when ${esc(ev.name)} kicks off on <b>${esc(ev.startLabel)}</b>. Coupons work <b>${esc(ev.datesLabel)}</b>. Restaurants are still being added, and your coupon book updates on its own.
    </div>
  </td></tr>
  ${passports.length ? `<tr><td style="padding:12px 22px 0">
    <div style="font-family:Courier,monospace;font-size:12px;font-weight:700;letter-spacing:1.5px;margin-bottom:6px">SAVE YOUR COUPON BOOK LINK${passports.length > 1 ? 'S' : ''}</div>
    ${passports.map((p, i) => `<a href="${SITE_URL}/book/${p.id}" style="display:block;background:#C8371D;color:#ffffff;text-decoration:none;font-weight:700;font-size:16px;text-align:center;padding:13px;border-radius:12px;border:2px solid #1F1A15;margin-bottom:8px">Open coupon book${passports.length > 1 ? ` ${i + 1}` : ''} →</a>`).join('')}
    <div style="font-size:13px;color:#5E5246;line-height:1.5">The coupons can't be used until ${esc(ev.startLabel)}, but you can open it anytime.</div>
  </td></tr>` : ''}
  <tr><td style="padding:14px 22px 22px;font-size:14px;line-height:1.55;color:#5E5246">
    Order total: <b>${paid}</b> for ${quantity} coupon book${many ? 's' : ''}.<br><br>
    Questions? Just reply to this email or write to ${esc(SUPPORT_EMAIL)}.
  </td></tr>
  <tr><td style="background:#1F1A15;color:#FBF4E4;padding:12px 22px;font-family:Courier,monospace;font-size:12px">getbitebook.com</td></tr>
</table></td></tr></table></body></html>`;
  const text = [
    `You're in, ${firstName(name)}!`, '',
    `Thanks for getting ${many ? `${quantity} ${ev.name} coupon books` : `your ${ev.name} coupon book`} for ${city.name}.`,
    `We'll remind you when ${ev.name} kicks off on ${ev.startLabel}. Coupons work ${ev.datesLabel}. Restaurants are still being added; your coupon book updates on its own.`,
    ...passports.map((p, i) => `Coupon book${passports.length > 1 ? ` ${i + 1}` : ''}: ${SITE_URL}/book/${p.id}`), '',
    `Order total: ${paid} for ${quantity} coupon book${many ? 's' : ''}.`,
    `Questions? Reply to this email or write to ${SUPPORT_EMAIL}.`,
  ].join('\n');
  const nu = await redesigned('confirm', { name, ev, city, quantity, amountCents, passports });
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM_EMAIL, to: [to], reply_to: SUPPORT_EMAIL, subject: nu?.subject || subject, html: nu?.html || html, text: nu?.text || text }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Resend failed (${res.status}): ${JSON.stringify(json).slice(0, 300)}`);
  return json;
}

// Reminder for someone who started checkout, entered their email, and didn't finish (sent to everyone who gave an email).
// It's a marketing email, so it carries the postal address and a way to opt out.
export async function sendCheckoutReminder({ to, name, ev, city, url }) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY is not set');
  const subject = `Still want your ${ev.name} coupon book? ${ev.emoji}`;
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light"><style>:root{color-scheme:light only;supported-color-schemes:light}</style></head><body style="margin:0;background:#000000;font-family:Helvetica,Arial,sans-serif;color:#1F1A15">
${emailPreheader(`Your ${ev.name} coupon book for ${city.name} is still waiting.`)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#000000"><tr><td align="center" style="padding:20px 10px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:2.5px solid #1F1A15;border-radius:14px;overflow:hidden">
  <tr><td style="background:#1F1A15;padding:12px 20px;color:#FBF4E4;font-size:22px;font-weight:800;line-height:32px"><img src="https://www.getbitebook.com/img/bitebook-logo-email.png" width="172" height="32" alt="BiteBook" style="display:inline-block;vertical-align:middle;border:0;color:#FBF4E4;font-size:21px;font-weight:800">
    <span style="float:right;color:#F2B33D;font-family:Courier,monospace;font-size:12px;letter-spacing:1.5px;line-height:30px">${esc(ev.name.toUpperCase())}</span></td></tr>
  <tr><td style="padding:26px 22px 8px">
    <div style="font-size:24px;font-weight:800;line-height:1.2">Hey ${esc(firstName(name))}, you were so close!</div>
    <p style="font-size:16px;line-height:1.5;margin:14px 0">Your ${esc(ev.name)} coupon book for <b>${esc(city.name)}</b> is still waiting: ${esc(ev.food)} deals at local spots across ${esc(city.area)}, ${esc(ev.datesLabel)}.</p>
  </td></tr>
  <tr><td style="padding:6px 22px 18px">
    <a href="${url}" style="display:block;background:#C8371D;color:#ffffff;text-decoration:none;font-weight:700;font-size:18px;text-align:center;padding:16px;border-radius:12px;border:2px solid #1F1A15">Finish getting my coupon book →</a>
  </td></tr>
  <tr><td style="padding:0 22px 22px;font-size:14px;line-height:1.55;color:#5E5246">
    Not happy for any reason? Full refund, no hassle. Questions? Just reply to this email.
  </td></tr>
  <tr><td style="background:#1F1A15;color:#FBF4E4;padding:12px 22px;font-family:Courier,monospace;font-size:12px">getbitebook.com</td></tr>
  <tr><td style="padding:10px 22px;font-size:11px;line-height:1.5;color:#5E5246">BiteBook · ${esc(POSTAL_ADDRESS)}<br>Don't want reminders like this? Reply with "unsubscribe" and we'll stop.</td></tr>
</table></td></tr></table></body></html>`;
  const text = `Hey ${firstName(name)}, you were so close!\n\nYour ${ev.name} coupon book for ${city.name} is still waiting.\nFinish here: ${url}\n\nNot happy for any reason? Full refund, no hassle. Questions? Reply to this email.\n\nBiteBook · ${POSTAL_ADDRESS}\nDon't want reminders like this? Reply \"unsubscribe\" and we'll stop.`;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM_EMAIL, to: [to], reply_to: SUPPORT_EMAIL, subject, html, text }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Resend failed (${res.status}): ${JSON.stringify(json).slice(0, 300)}`);
  return json;
}

// The free spinner coupon. A copy of what GHL texts, so it still arrives while texting registration is pending.
// Transactional (they asked for it), so no opt-out footer is needed.
export async function sendFreeCouponEmail({ to, name, ev, city, restaurant, link }) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY is not set');
  const subject = `Your free ${ev.name} coupon: ${restaurant.name} ${ev.emoji}`;
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light"><style>:root{color-scheme:light only;supported-color-schemes:light}</style></head><body style="margin:0;background:#000000;font-family:Helvetica,Arial,sans-serif;color:#1F1A15">
${emailPreheader(`Your ${restaurant.name} coupon is inside.`)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#000000"><tr><td align="center" style="padding:20px 10px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:2.5px solid #1F1A15;border-radius:14px;overflow:hidden">
  <tr><td style="background:#1F1A15;padding:12px 20px;color:#FBF4E4;font-size:22px;font-weight:800;line-height:32px"><img src="https://www.getbitebook.com/img/bitebook-logo-email.png" width="172" height="32" alt="BiteBook" style="display:inline-block;vertical-align:middle;border:0;color:#FBF4E4;font-size:21px;font-weight:800">
    <span style="float:right;color:#F2B33D;font-family:Courier,monospace;font-size:12px;letter-spacing:1.5px;line-height:30px">FREE COUPON</span></td></tr>
  <tr><td style="padding:24px 22px 8px">
    <div style="font-size:24px;font-weight:800;line-height:1.2">You won, ${esc(firstName(name))}!</div>
    <div style="background:#F2B33D;border:2px solid #1F1A15;border-radius:12px;padding:14px 16px;margin-top:14px">
      <div style="font-size:20px;font-weight:800">${esc(restaurant.short || restaurant.deal)}</div>
      <div style="font-weight:700;margin-top:4px">${esc(restaurant.name)}</div>
      <div style="font-size:14px;color:#5E5246">${esc(restaurant.address || '')}</div>
    </div>
  </td></tr>
  <tr><td style="padding:10px 22px">
    <a href="${link}" style="display:block;background:#C8371D;color:#ffffff;text-decoration:none;font-weight:700;font-size:18px;text-align:center;padding:16px;border-radius:12px;border:2px solid #1F1A15">Open my coupon →</a>
    <p style="font-size:15px;line-height:1.5">Show the QR code at the restaurant any day from <b>${esc(ev.datesLabel)}</b>. Staff scan it and you're set.</p>
  </td></tr>
  <tr><td style="padding:4px 22px 22px;font-size:15px;line-height:1.5">
    Want a deal at <b>every</b> ${esc(ev.name)} restaurant across ${esc(city.area)}? <a href="${SITE_URL}/${ev.slug}/${city.id}?src=free-coupon" style="color:#C8371D;font-weight:700">Get the coupon book</a>.
  </td></tr>
  <tr><td style="background:#1F1A15;color:#FBF4E4;padding:12px 22px;font-family:Courier,monospace;font-size:12px">getbitebook.com</td></tr>
</table></td></tr></table></body></html>`;
  const text = `You won, ${firstName(name)}!\n\n${restaurant.short || restaurant.deal}\n${restaurant.name}\n${restaurant.address || ''}\n\nOpen your coupon: ${link}\nShow the QR code at the restaurant any day from ${ev.datesLabel}.\n\nWant every deal? ${SITE_URL}/${ev.slug}/${city.id}?src=free-coupon`;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM_EMAIL, to: [to], reply_to: SUPPORT_EMAIL, subject, html, text }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Resend failed (${res.status}): ${JSON.stringify(json).slice(0, 300)}`);
  return json;
}
