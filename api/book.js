// A buyer's passport PDF, always up to date: getbitebook.com/book/<passportId>
//   /book/<id>        -> a tiny page that opens the PDF right away. It carries the link-preview tags
//                        (title, dates, BiteBook image), so the link shows a nice card in texts and chats.
//   /book/<id>?pdf=1  -> the PDF itself
import { getPassport, ensureCoupons, passportBySlug } from '../lib/passports.js';
import { buildPassportPdf } from '../lib/pdf.js';
import { CITIES, eventOf, SITE_URL } from '../lib/config.js';
import { page, esc } from '../lib/html.js';
import { SUPPORT_EMAIL } from '../lib/config.js';
import { restaurantById, loadLineups } from '../lib/restaurants.js';
import { logEvent } from '../lib/db.js';

const WWW = 'https://www.getbitebook.com';
// Link-preview fetchers (iMessage uses the facebookexternalhit/Twitterbot one). They get the page without the redirect.
const PREVIEW_BOT = /facebookexternalhit|facebot|twitterbot|whatsapp|slackbot|telegrambot|discordbot|linkedinbot|skypeuripreview|applebot|google-pagerenderer|embedly|iframely|redditbot|pinterest|snapchat|bingpreview|vkshare|preview/i;

function previewPage(passport, req) {
  const ev = eventOf(passport);
  const r = passport.free_restaurant ? restaurantById(passport.free_restaurant) : null;
  const title = r ? `Your free ${ev.food} deal: ${r.name}` : `Your ${ev.name} pass`;
  const desc = r
    ? `${r.short || r.deal}. Show it at the restaurant ${ev.datesLabel}.`
    : `A VIP perk at every participating spot, ${ev.datesLabel}.`;
  const image = `${WWW}/brand/${r ? 'og-your-deal' : 'og-your-pass'}.png`;
  // After a swap the PDF gets its own address, so nobody is shown the saved copy of their old coupon
  // (Dec 26: Evan swapped to Swanky's and kept getting Peckish). See the cache note below.
  const v = passport.swapped_at ? `&v=${new Date(passport.swapped_at).getTime().toString(36)}` : '';
  const pdf = `/book/${passport.id}?pdf=1${v}`;
  const bot = PREVIEW_BOT.test(String(req.headers['user-agent'] || ''));
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)} · BiteBook</title>
<meta name="description" content="${esc(desc)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="BiteBook">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(`${SITE_URL}/book/${passport.id}`)}">
<meta property="og:image" content="${image}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(title)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${image}">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="apple-touch-icon" href="/brand/icon-180.png">
${bot ? '' : `<meta http-equiv="refresh" content="0;url=${pdf}">`}
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f8efdd;color:#1c140f;font-family:Inter,system-ui,sans-serif;text-align:center;padding:24px}
a{display:inline-block;margin-top:16px;background:#e0442a;color:#fffaf0;border:2.5px solid #1c140f;box-shadow:5px 5px 0 #1c140f;padding:14px 22px;font-weight:700;font-size:18px;text-decoration:none}</style>
</head><body><div><b style="font-size:22px">BiteBook</b><p>Opening your ${r ? 'deal' : 'pass'}…</p><a href="${pdf}">Open it</a></div>
${bot ? '' : `<script>location.replace(${JSON.stringify(pdf)});</script>`}
</body></html>`;
}

export default async function handler(req, res) {
  await loadLineups(); // wheel + coupons from the backend sheet (lib/restaurants.js)
  // A restaurant's printable staff guide, for sharing by text or DM: /guide/<restaurant id> (Dec 13)
  if (req.query.guide) {
    const { loadLineups, restaurantById } = await import('../lib/restaurants.js');
    const { buildStaffSheet } = await import('../lib/staffsheet.js');
    await loadLineups();
    const r = restaurantById(String(req.query.guide));
    if (!r || !r.active) return res.status(404).send('Guide not found');
    const pdf = await buildStaffSheet(r, {});
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="BiteBook-Staff-Guide-${r.name.replace(/[^A-Za-z0-9]+/g, '-')}.pdf"`);
    res.setHeader('Cache-Control', 'public, s-maxage=300');
    return res.status(200).send(Buffer.from(pdf));
  }
  const id = String(req.query.id || '').trim();
  // Design preview (test links only, never on the live site): /book/sample-denver, -nashville, -phoenix
  const sample = id.match(/^sample-(denver|nashville|phoenix)$/);
  // Click-through test (test site only): a real test book in the test database, so Rate it, redeem and every link work
  if (sample && req.query.live && process.env.VERCEL_ENV !== 'production') {
    const { createPassportsForOrder } = await import('../lib/passports.js');
    const [p] = await createPassportsForOrder({ orderId: `preview-test-${sample[1]}`, books: [sample[1]], name: 'Test Buyer', isTest: true, event: 'wings', source: 'stripe' });
    res.setHeader('Cache-Control', 'no-store');
    return res.redirect(302, `/book/${p.id}`);
  }
  if (sample && process.env.VERCEL_ENV !== 'production') {
    const { restaurantsFor } = await import('../lib/restaurants.js');
    const list = restaurantsFor(sample[1], 'wings');
    if (req.query.list) return res.json({ count: list.length, names: list.map((r) => r.name) }); // preview check: who is in the sample
    const pdf = await buildPassportPdf({
      passport: { id: 'bbSAMPLE0000000', city: sample[1], name: 'Sample Buyer', event: 'wings', source: 'stripe' },
      coupons: list.map((r, i) => ({ token: `sample${i}`, restaurant_id: r.id })),
      perPage: Number(req.query.per) || 3, // ?per=2, 3 or 4: stacked coupon pages (Dec 14 test)
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="BiteBook-Wing-Month-sample.pdf"');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).send(Buffer.from(pdf));
  }
  try {
    const passport = /^bb[A-Za-z0-9]{14}$/.test(id) ? await getPassport(id)
      : req.query.slug ? await passportBySlug(req.query.slug) : null;
    if (!passport) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(404).send(page({
        title: 'Pass not found', label: 'BITEBOOK',
        body: `<main><h1>Pass not found</h1><p class="muted">Double-check the link in your email, or write to ${esc(SUPPORT_EMAIL)} and we'll sort it out.</p></main>`,
      }));
    }
    if (passport.voided_at) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(410).send(page({
        title: 'Pass cancelled', label: 'BITEBOOK',
        body: `<main><h1>This pass was cancelled</h1><p class="muted">If you were sent a replacement, use the link in that newer email. Questions? Write to ${esc(SUPPORT_EMAIL)}.</p></main>`,
      }));
    }
    if (req.query.pdf !== '1') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Robots-Tag', 'noindex');
      return res.status(200).send(previewPage(passport, req));
    }
    const coupons = await ensureCoupons(passport);
    // On the test site, links stay on the test site so they can be tried without touching real books
    const bytes = await buildPassportPdf({ passport, coupons, ...(process.env.VERCEL_ENV !== 'production' && req.headers.host ? { siteUrl: `https://${req.headers.host}` } : {}) });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="BiteBook-${eventOf(passport).fileName}${passport.source === 'free' ? '-Free-Coupon' : ''}.pdf"`);
    res.setHeader('Cache-Control', 'no-store'); // phones always ask again...
    // ...and Vercel keeps a ready copy, so a book opens right away after its first open. It is rebuilt in the
    // background when older than 2 minutes, so sheet changes and the friend count still show up (Will, Dec 15)
    res.setHeader('Vercel-CDN-Cache-Control', 'max-age=120, stale-while-revalidate=604800');
    res.setHeader('X-Robots-Tag', 'noindex');
    return res.status(200).send(Buffer.from(bytes));
  } catch (e) {
    console.error(e);
    await logEvent('passport_page_error', { error: String(e.message || e).slice(0, 200) });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(500).send(page({
      title: 'Something went wrong', label: 'BURGER BLASTOFF',
      body: `<main><h1>Something went wrong</h1><p class="muted">Please try again in a minute. If it keeps happening, write to ${esc(SUPPORT_EMAIL)}.</p></main>`,
    }));
  }
}
