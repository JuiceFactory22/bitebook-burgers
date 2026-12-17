// One backend function for passport sales (keeps the site under Vercel's 12-function limit).
//   GET  /wings, /wings/<city>, /wings/thanks   -> sales pages      (lib/shop/pages.js)
//   POST /api/checkout                          -> start a checkout (lib/shop/checkout.js)
//   POST /api/stripe-webhook                    -> Stripe events    (lib/shop/webhook.js)
//   POST /api/notify                            -> "tell me when restaurants are announced"
//   GET  /spin/<event>/<city>, POST /api/spin         -> free-coupon spinner (lib/shop/spin.js)
//   GET  /pick/<event>/<city>, POST /api/pick         -> pick-a-deal lead page (lib/shop/pick.js)
//   GET  /terms                                 -> passport terms
//   GET  /reserve?city=...                      -> restaurant sign-up page (lib/shop/reserve.js)
// The friendly URLs are mapped here in vercel.json.
import pages from '../lib/shop/pages.js';
import spin from '../lib/shop/spin.js';
import { logEvent } from '../lib/db.js';
// Only the pages visitors land on load up front; the rest load when first needed. The Stripe webhook pulls in
// the PDF library, which alone added ~150-250 ms to every cold start of the spin page.
// (Literal paths so Vercel still bundles these files.)
const checkout = async (req, res) => (await import('../lib/shop/checkout.js')).default(req, res);
const webhook = async (req, res) => (await import('../lib/shop/webhook.js')).default(req, res);
const notify = async (req, res) => (await import('../lib/shop/notify.js')).default(req, res);
const pick = async (req, res) => (await import('../lib/shop/pick.js')).default(req, res);
const reserve = async (req, res) => (await import('../lib/shop/reserve.js')).default(req, res);

export const config = { api: { bodyParser: false } }; // the webhook needs the raw body to check Stripe's signature

export default async function handler(req, res) {
  try {
    return await route(req, res);
  } catch (e) {
    console.error(e);
    await logEvent('page_error', { path: String(req.url || '').split('?')[0].slice(0, 120), error: String(e.message || e).slice(0, 200) });
    if (!res.headersSent) res.status(500).send('Something went wrong. Please try again in a minute.');
  }
}

async function route(req, res) {
  const op = String(req.query.op || 'page');
  if (op === 'price') {
    // Today's passport price for static pages (their buttons fill it in), so no page ever shows an old price
    const { EVENTS } = await import('../lib/config.js');
    const ev = EVENTS[String(req.query.event || 'wings')];
    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=60');
    if (!ev || !ev.priceCents) return res.status(404).json({ error: 'unknown event' });
    const c = ev.priceCents;
    return res.status(200).json({ cents: c, display: `$${(c / 100).toFixed(c % 100 ? 2 : 0)}` });
  }
  // /img/p/<Drive file id>: a restaurant photo from the BiteBook Restaurant Photos sheet, at phone size (1200px),
  // or cropped for emails with ?c=s (240x240) / ?c=h (600x360).
  // Fetched from Google once; the long CDN cache means visitors never wait on Drive. A new Main photo is a new file
  // id, so it gets a new address and shows up right away.
  if (op === 'photo') {
    const f = String(req.query.f || '');
    const tries = [];
    if (f === 'u') {
      const u = String(req.query.src || '');
      try { if (['files.leadconnectorhq.com', 'assets.cdn.filesafe.space'].includes(new URL(u).hostname)) tries.push(u); } catch (_) {}
    } else if (/^[A-Za-z0-9_-]{20,100}$/.test(f)) {
      // the original file first (it keeps the phone's rotation info), then Google's copy as a backup.
      // Logos (?c=logo) use Google's full-size file: its resized copies turn a see-through background black.
      tries.push(`https://drive.google.com/uc?export=download&id=${f}`, `https://lh3.googleusercontent.com/d/${f}${req.query.c === 'logo' ? '' : '=w1200'}`);
    }
    for (const src of tries) {
      try {
        const r = await fetch(src, { redirect: 'follow', signal: AbortSignal.timeout(20000) });
        const type = r.headers.get('content-type') || '';
        if (!r.ok || !type.startsWith('image/')) continue;
        let body = Buffer.from(await r.arrayBuffer()), outType = type;
        try {
          // turn phone photos upright and shrink to phone size (1200px wide, about 150 KB)
          const sharp = (await import('sharp')).default;
          // ?c=s / ?c=h: ready-cropped copies for emails (email apps can't crop): 240x240 tiles, 600x360 banners
          // m (400x400) and c (800x600) are for the picture texts (lib/nurture.js, lib/sms-pictures.js)
          const crop = { s: [240, 240], h: [600, 360], m: [400, 400], c: [800, 600] }[String(req.query.c || '')];
          // ?c=logo: a restaurant logo for the spin wheel and pop-up (lib/logos.js logoSrc): up to 320px, on white, PNG
          if (req.query.c === 'logo') {
            body = await sharp(body).resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).png({ compressionLevel: 9 }).toBuffer();
            outType = 'image/png';
          } else body = crop
            ? await sharp(body).rotate().resize({ width: crop[0], height: crop[1], fit: 'cover', position: sharp.strategy.attention }).jpeg({ quality: 80, mozjpeg: true }).toBuffer()
            : await sharp(body).rotate().resize({ width: 1200, withoutEnlargement: true }).jpeg({ quality: 80, mozjpeg: true }).toBuffer();
          if (req.query.c !== 'logo') outType = 'image/jpeg';
        } catch (e) { console.error('photo resize:', e.message || e); }
        res.setHeader('Content-Type', outType);
        res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=31536000, stale-while-revalidate=604800');
        return res.status(200).send(body);
      } catch (_) { /* try the next source */ }
    }
    res.setHeader('Cache-Control', 'public, s-maxage=300');
    return res.status(404).send('');
  }
  // /img/offer/<city>?e=<event>: text 2's picture (four best-known spots + count + price), lib/sms-pictures.js.
  // Cached 10 minutes, so the numbers follow the sheet.
  if (op === 'offerpic') {
    const { offerPictureFor } = await import('../lib/nurture.js');
    const img = await offerPictureFor(String(req.query.city || ''), String(req.query.e || 'wings')).catch((e) => { console.error('offer picture:', e.message || e); return null; });
    if (!img) { res.setHeader('Cache-Control', 'public, s-maxage=60'); return res.status(404).send(''); }
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=600, s-maxage=600, stale-while-revalidate=3600');
    return res.status(200).send(img);
  }
  // A lead texted the city's customer line back (GHL workflow "Customer replied" -> Webhook, POST here with
  // ?city=<city>). Spin winners who got text 1 get the list + link once (lib/nurture.js handleSmsReply).
  if (op === 'comment') {
    // GHL "Instagram/Facebook - comment on a post" workflows (each city) -> Slack for a person to answer
    const { handleComment } = await import('../lib/inbox.js');
    const b = typeof req.body === 'object' && req.body ? req.body : {};
    const result = await handleComment({
      cityId: String(req.query.city || ''), platform: String(req.query.p || b.platform || ''),
      body: (await import('../lib/inbox.js')).findCommentText(b) || (typeof b.comment === 'string' ? b.comment : '') || b.message?.body || '',
      name: b.full_name || [b.first_name, b.last_name].filter(Boolean).join(' ') || '',
      contactId: b.contact_id || b.contactId || '', postUrl: b.post_url || b.postUrl || '',
      keys: (await import('../lib/inbox.js')).payloadShape(b),
    }).catch((e) => `error: ${e.message || e}`);
    return res.status(200).json({ ok: true, result: String(result).slice(0, 120) });
  }
  if (op === 'smsreply') {
    const { handleSmsReply } = await import('../lib/nurture.js');
    const b = typeof req.body === 'object' && req.body ? req.body : {};
    const phone = b.phone || b.contact?.phone || b.contact_phone || '';
    const body = b.message?.body || b.body || b.message_body || (typeof b.message === 'string' ? b.message : '') || '';
    const name = b.full_name || [b.first_name, b.last_name].filter(Boolean).join(' ') || b.contact?.name || '';
    const contactId = b.contact_id || b.contactId || b.contact?.id || '';
    const result = await handleSmsReply({ cityId: String(req.query.city || ''), phone, body, name, contactId }).catch((e) => `error: ${e.message || e}`);
    return res.status(200).json({ ok: true, result: String(result).slice(0, 120) });
  }
  if (op === 'slack') {
    // Slack app "BiteBook Customer Replies": a thread reply in #redemptions goes to that customer (lib/slack-reply.js)
    const { verifySlack, handleSlackEvent } = await import('../lib/slack-reply.js');
    const chunks = [];
    for await (const c of req) chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
    const raw = chunks.length ? Buffer.concat(chunks).toString('utf8') : (typeof req.body === 'string' ? req.body : '');
    if (!verifySlack(raw, req.headers)) return res.status(401).json({ error: 'bad signature' });
    let payload = {};
    try { payload = JSON.parse(raw); } catch { return res.status(400).json({ error: 'bad body' }); }
    const out = await handleSlackEvent(payload, req.headers).catch(async (e) => {
      console.error('slack reply', e);
      await logEvent('slack_reply_error', { error: String(e.message || e).slice(0, 200) });
      return { ok: false };
    });
    return res.status(200).json(out);
  }
  if (op === 'webhook') return webhook(req, res);
  if (op === 'reserve') return reserve(req, res);
  if (op === 'go') {
    // Short link in follow-up texts: /c/<free coupon id>?s=<step> -> that city's spin-winner checkout
    const { query: q } = await import('../lib/db.js');
    const id = String(req.query.id || '').slice(0, 80);
    const step = String(req.query.s || 'sms').replace(/[^\w-]/g, '').slice(0, 20);
    // A buyer's coupon book counts only for the review link (&r= names the restaurant)
    const rows = id ? await q(`SELECT city, event FROM passports WHERE id = $1 AND (source = 'free' OR ($2 = 'review' AND $3 <> '')) LIMIT 1`, [id, step, String(req.query.r || '')]).catch(() => []) : [];
    const { EVENTS } = await import('../lib/config.js');
    const p = rows[0];
    const ev = p && EVENTS[p.event];
    // Keep the ad that first brought this person in (spins.source, e.g. fb|a<ad id>|c<campaign id>) so a sale
    // made from a follow-up still counts for that ad: src=nurture-em1-fb|a123|c456
    const orig = p ? ((await q('SELECT source FROM spins WHERE passport = $1 LIMIT 1', [id]).catch(() => []))[0]?.source || '') : '';
    const src = `nurture-${step}${orig ? `-${String(orig).replace(/[^\w|.:-]/g, '').slice(0, 50)}` : ''}`;
    // s=list (the reply to text 1): the city's coupon book page with every deal on a list and a map, checkout on the
    // same page, at the spin-winner price. Every other step goes to the same page's payment form (#buy), at the spin-winner price.
    // s=review (the after-redeeming text): Google's review page for the restaurant they won
    if (p && step === 'review') {
      const [{ loadLineups, restaurantById }, { reviewUrl }] = await Promise.all([import('../lib/restaurants.js'), import('../lib/nurture.js')]);
      await loadLineups();
      // &r=<restaurant> (a buyer's after-redeeming text) names the restaurant; else the one the lead won
      const fr = String(req.query?.r || '').slice(0, 80) || (await q('SELECT free_restaurant FROM passports WHERE id = $1', [id]).catch(() => []))[0]?.free_restaurant;
      const r = restaurantById(fr);
      await (await import('../lib/db.js')).logEvent('review_click', { passport: id, city: p.city, restaurant: fr }).catch(() => {});
      res.setHeader('Cache-Control', 'no-store');
      if (r) return res.redirect(302, reviewUrl(r));
    }
    const dest = !ev ? '/spin'
      : step === 'list' ? `/${ev.slug}/${p.city}?offer=${encodeURIComponent(id)}&src=${encodeURIComponent(src)}#all`
        : `/${ev.slug}/${p.city}?offer=${encodeURIComponent(id)}&src=${encodeURIComponent(src)}#buy`;
    res.setHeader('Cache-Control', 'no-store');
    return res.redirect(302, dest);
  }
  if (op === 'unsub') {
    // Unsubscribe link in follow-up emails (lib/nurture.js): ?p=<coupon id>&t=<signature>. POST = mail apps' one-click.
    const { unsubscribe } = await import('../lib/nurture.js');
    const ok = await unsubscribe(req.query.p, req.query.t);
    if (req.method === 'POST') return res.status(ok ? 200 : 400).end();
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const msg = ok
      ? ['You’re unsubscribed', 'You won’t get BiteBook marketing emails anymore. Any coupon or passport you have still works.']
      : ['That link didn’t work', 'Reply to any BiteBook email with “unsubscribe” and we’ll take care of it.'];
    return res.status(ok ? 200 : 400).send(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:Helvetica,Arial,sans-serif;background:#FBF4E4;color:#1F1A15;padding:40px 20px;text-align:center"><h1 style="font-size:24px">${msg[0]}</h1><p>${msg[1]}</p></body>`);
  }
  if (op === 'rate') {
    // "Rate your visit" from a coupon in the coupon book (lib/rate.js): our survey first, then Google for 4-5
    const { ratePage } = await import('../lib/rate.js');
    return ratePage(req, res);
  }
  if (op === 'ref') {
    // Referral link from the feedback text (getbitebook.com/ref/<code>, lib/next-deal.js): a new book on sale -> its page
    // with 50% off applied; none yet -> a short signup for "50% off when it drops". POST = that signup.
    const nd = await import('../lib/next-deal.js');
    const code = String(req.query.c || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 20);
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'POST') {
      let raw = '';
      try { for await (const c of req) raw += c; } catch { raw = ''; }
      let b = {};
      try { b = raw ? JSON.parse(raw) : {}; } catch { b = {}; }
      const out = await nd.joinFromReferral({ code, name: b.name, phone: b.phone, consent: !!b.consent });
      return res.status(out.ok ? 200 : 400).json(out);
    }
    const dest = await nd.referralDestination(code);
    if (dest.url) return res.redirect(302, dest.url);
    const { esc } = await import('../lib/html.js');
    const shell = (inner) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>50% off your first BiteBook</title><link rel="icon" href="/favicon.ico"><style>
      body{margin:0;background:#FBF4E4;color:#1F1A15;font-family:Inter,system-ui,-apple-system,sans-serif}main{max-width:440px;margin:0 auto;padding:40px 22px}
      h1{font-size:34px;line-height:1.05;margin:0 0 12px;font-weight:800}p{font-size:17px;line-height:1.45;margin:0 0 18px}
      label{display:block;font-weight:600;margin:14px 0 6px}input[type=text],input[type=tel]{width:100%;box-sizing:border-box;font-size:18px;padding:14px;border:2px solid #1F1A15;border-radius:10px;background:#fff}
      .ok{display:flex;gap:10px;align-items:flex-start;font-size:13px;line-height:1.4;color:#5E5246;margin-top:14px}.ok input{margin-top:3px}
      button{margin-top:20px;width:100%;height:60px;border:2px solid #1F1A15;border-radius:12px;background:#f26a0a;color:#fff;font-size:20px;font-weight:800;box-shadow:0 4px 0 #1F1A15;cursor:pointer}
      .err{color:#B3261E;font-weight:600;min-height:22px;margin-top:10px}.logo{font-weight:800;font-size:22px;margin-bottom:28px}.logo b{color:#f26a0a}</style></head><body><main><div class="logo"><b>BITE</b>BOOK</div>${inner}</main></body></html>`;
    if (dest.notFound) return res.status(404).send(shell('<h1>This link has expired</h1><p>Check out <a href="/">getbitebook.com</a> for local restaurant deals.</p>'));
    const city = (await import('../lib/config.js')).CITIES[dest.ref.city];
    return res.status(200).send(shell(`<h1>A friend sent you 50% off</h1>
      <p>BiteBook is a coupon book of exclusive deals at local spots in ${esc(city?.area || 'your area')}. Our next book drops soon. Get on the list and we'll text you your 50% off link the day it does.</p>
      <form id="f"><label for="n">First name</label><input id="n" type="text" autocomplete="given-name" required>
      <label for="p">Mobile number</label><input id="p" type="tel" autocomplete="tel" inputmode="tel" required>
      <div class="ok"><input id="c" type="checkbox"><label for="c" style="margin:0;font-weight:400">Text me my 50% off link and BiteBook deals. Msg &amp; data rates may apply. Reply STOP to opt out.</label></div>
      <button type="submit">Get my 50% off</button><div class="err" id="e"></div></form>
      <script>document.getElementById('f').addEventListener('submit',async function(ev){ev.preventDefault();var e=document.getElementById('e');e.textContent='';
      var r=await fetch(location.pathname.startsWith('/ref/')?location.pathname:'/api/shop?op=ref&c=${esc(code)}',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:document.getElementById('n').value,phone:document.getElementById('p').value,consent:document.getElementById('c').checked})}).catch(function(){return null});
      var j=r?await r.json().catch(function(){return{}}):{};if(j.ok){document.querySelector('main').innerHTML='<div class="logo"><b>BITE</b>BOOK</div><h1>You\\u2019re on the list!</h1><p>We\\u2019ll text you your 50% off link the day our next coupon book drops.</p>';}else{e.textContent=j.error||'Something went wrong. Please try again.';}});</script>`));
  }
  if (op === 'checkout' || op === 'notify' || op === 'spin' || op === 'pick' || op === 'visit') {
    // Body parsing is off for this function, so read the small JSON body here
    if (req.method === 'POST' && (req.body === undefined || typeof req.body !== 'object')) {
      let raw = '';
      try { for await (const c of req) raw += c; } catch { raw = ''; }
      try { req.body = raw ? JSON.parse(raw) : {}; } catch { req.body = {}; }
    }
    if (op === 'spin') return spin(req, res);
    if (op === 'pick') return pick(req, res);
    if (op === 'visit') {
      // Visit measurement beacons from the buy and spin pages (lib/shop/visits.js)
      const { recordVisit } = await import('../lib/shop/visits.js');
      return recordVisit(req, res);
    }
    return op === 'notify' ? notify(req, res) : checkout(req, res);
  }
  return pages(req, res);
}
