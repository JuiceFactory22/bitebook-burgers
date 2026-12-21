// Starts a Stripe checkout for one event + city (POST { event, city, source }).
// Returns the client secret the page uses to show Stripe's checkout form inline.
// Prices live here on the server (from config.js), never in the browser.
import { EVENTS, CITIES, SITE_URL, SPIN_DISCOUNT_PCT, spinPriceCents, fullPriceCents } from '../config.js';
import { createCheckoutSession, isTestKey, promotionCodeDetails } from '../stripe.js';
import { query, logEvent, ensureMultiEventSchema } from '../db.js';
import { browserDetails } from '../meta.js';
import { offerWindow, offerKey } from '../freecoupon.js';
import { parseDmCode, dmSource, followerPriceCents, FOLLOWER_DISCOUNT_PCT, isFreeDm, TAGGER_FREE_COUPON } from '../dmlinks.js';
import { storyTag, storySource, storyPriceCents, STORY_DISCOUNT_PCT } from '../storylinks.js';

// Lowest price a promo code can bring one passport to (see the code check below)
const MIN_PROMO_PRICE_CENTS = 1000;

// List-price codes (Will, Dec 11, 2026): checkout shows the crossed-out list price marked down to a set price,
// e.g. BURGERFAM = $29.99 - $15.00 = $14.99, matching the Burger Blastoff buyer email. The line item is the list
// price and a fixed Stripe coupon brings it to `priceCents`. The coupon is applied directly (not the promotion
// code), so the code has no use limit: past buyers can share it. Once today's price is at or below the set price,
// the buyer just pays today's price.
const LIST_PRICE_CODES = {
  BURGERFAM: { priceCents: 1499, coupon: 'EaDR00p5', label: 'Burger Blastoff buyer price' },
};

function originFor(req) {
  // Preview deployments return to themselves; the live site always returns to getbitebook.com
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  if (/^[a-z0-9-]+\.vercel\.app$/i.test(host) || /^localhost(:\d+)?$/.test(host)) return `${host.startsWith('localhost') ? 'http' : 'https'}://${host}`;
  return SITE_URL.replace('://getbitebook.com', '://www.getbitebook.com'); // the bare domain redirects to www
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  const ev = EVENTS[String(body?.event || '')];
  const city = CITIES[String(body?.city || '')];
  if (!ev || !ev.onSale || !ev.priceCents) return res.status(400).json({ error: 'That event isn’t on sale.' });
  if (!city || !ev.cities.includes(city.id)) return res.status(400).json({ error: 'That city isn’t part of this event.' });
  // Follower price (Instagram DM link getbitebook.com/f/<code>, lib/dmlinks.js): flat $14.99 (Will, Dec 8).
  // The code must be for this city. Doesn't stack with promo codes or the spin price.
  const dm = parseDmCode(body?.dm);
  const dmDeal = !!(dm && dm.cityId === city.id);
  // Story price (Instagram story link getbitebook.com/s/<city>/<restaurant>, lib/storylinks.js): 25% off today's price.
  // Doesn't stack with the follower price, promo codes or the spin price.
  // Tagger link (Will, Dec 19): the whole book free, once per link. A link already used for a free book is refused.
  const freeDeal = dmDeal && isFreeDm(dm);
  if (freeDeal) {
    const used = await query(`SELECT 1 FROM checkouts WHERE source = $1 AND status = 'paid' LIMIT 1`, [dmSource(dm)]).catch(() => []);
    if (used.length) return res.status(400).json({ error: 'This free book link has already been used. Questions? Email info@getbitebook.com.' });
  }
  const storyDeal = !dmDeal && body?.story != null && String(body.story) !== '';
  const story = storyDeal ? storyTag(body.story) : '';
  const source = dmDeal ? dmSource(dm) : storyDeal ? storySource(story) : (String(body?.source || '').slice(0, 80) || null); // e.g. "ig", "fb-ad", "dm"
  // hosted: true sends the buyer to Stripe's own checkout page (the spinner pop-up) instead of the form built into our page
  const hosted = body?.hosted === true;
  // Promo codes are typed into BiteBook's own "Have a promo code?" box (or come in the link as ?code=),
  // then applied to the checkout. Stripe's own "Add code" button is turned off so the form has one dropdown, not two.
  const code = (dmDeal || storyDeal) ? '' : String(body?.code || '').trim().slice(0, 40);
  let promotionCodeId = null, promoNote = '';
  const listCode = LIST_PRICE_CODES[code.toUpperCase()] || null;
  const listCents = fullPriceCents(ev);
  const listDeal = !!(listCode && listCode.priceCents < ev.priceCents && listCents > listCode.priceCents);
  if (listCode && !listDeal) promoNote = `Good news: today's price is already lower than ${code.toUpperCase()} would make it, so you just pay today's price.`;
  if (code && !listCode) {
    let promo = null;
    try { promo = await promotionCodeDetails(code); } catch (e) { await logEvent('promo_lookup_failed', { code, error: String(e.message || e) }); }
    if (!promo) return res.status(400).json({ error: `“${code}” isn’t a valid code (or it has expired).`, badCode: true });
    promotionCodeId = promo.id;
    // The price drops on a schedule, so a fixed-dollar code could take it to almost nothing (BURGERCREW is $10 off;
    // on Jan 9 the passport is $10). A code never takes a passport below MIN_PROMO_PRICE_CENTS: if it would, the
    // buyer just pays today's price, which by then is already at or below what the code promised.
    if (promo.amountOff && ev.priceCents - promo.amountOff < MIN_PROMO_PRICE_CENTS) {
      promotionCodeId = null;
      promoNote = `Good news: today's price is already lower than ${code.toUpperCase()} would make it, so you just pay today's price.`;
      await logEvent('promo_skipped_low_price', { code, price: ev.priceCents, amountOff: promo.amountOff });
    }
  }
  // Spin-winner price: `offer` is the id of the person's free spinner coupon for this event and city.
  // Checked here on the server, so the discount can't be had without winning a coupon. Doesn't stack with promo codes.
  // The spin price only holds while that offer's 10-minute window is open (lib/freecoupon.js offerWindow);
  // a short grace covers the time between the countdown hitting zero and the page switching back.
  let spinDeal = false, offerUntil = null;
  const offer = String(body?.offer || '').trim().slice(0, 80);
  if (offer && !promotionCodeId && !listDeal && !dmDeal && !storyDeal) {
    try {
      const until = await offerWindow(offer, { cityId: city.id, eventId: ev.id }, offerKey(source));
      if (until && until.getTime() + 60 * 1000 > Date.now()) { spinDeal = true; offerUntil = until.toISOString(); }
    } catch (e) { await logEvent('spin_offer_lookup_failed', { error: String(e.message || e).slice(0, 200) }); }
  }
  // Spin-page card price (Will, Dec 8, 2026): a tap on a "You could win" card on the spin page opens the deals page
  // in spin mode (?sc=1), and its "Buy now" sends `spincard`. Same price as spin winners (SPIN_DISCOUNT_PCT off today's
  // price), with no coupon and no 10-minute window: Will chose to offer it to anyone who taps a card, not just winners.
  // Doesn't stack with promo codes, the follower price or the story price.
  let spinCard = false;
  if (!spinDeal && body?.spincard && !promotionCodeId && !listDeal && !dmDeal && !storyDeal) { spinDeal = true; spinCard = true; }

  try {
    // Thank-you page after paying. Its own web address per funnel so Meta can count sales by URL:
  //   spin-wheel buyers (spin price)  -> /spin/<event>/<city>/purchased
  //   everyone else (today's price)  -> /<event>/<city>/purchased
  // Both show the same thank-you page.
  // Follower (DM link) buyers -> /f/purchased: a thank-you page with no Meta pixel
  // Story (link sticker) buyers -> /s/purchased: same, no Meta pixel
  const doneUrl = dmDeal ? '/f/purchased?session_id={CHECKOUT_SESSION_ID}'
    : storyDeal ? '/s/purchased?session_id={CHECKOUT_SESSION_ID}'
    : `/${spinDeal ? 'spin/' : ''}${ev.slug}/${city.id}/purchased?session_id={CHECKOUT_SESSION_ID}`;
  const params = {
      mode: 'payment',
      ui_mode: 'embedded_page',
      line_items: [{
        price_data: {
          currency: 'usd',
          unit_amount: listDeal ? listCents : freeDeal ? ev.priceCents : dmDeal ? followerPriceCents(ev) : storyDeal ? storyPriceCents(ev) : spinDeal ? spinPriceCents(ev) : ev.priceCents,
          product_data: {
            // Receipt label only when the buyer really pays less than today's price (Will, Dec 16: one $9.99 price, so none)
            name: freeDeal ? `${ev.name} ${ev.passWords ? 'Pass' : 'Coupon Book'} (free, on us)` : `${ev.name} ${ev.passWords ? 'Pass' : 'Coupon Book'}${(listDeal ? listCents : dmDeal ? followerPriceCents(ev) : storyDeal ? storyPriceCents(ev) : spinDeal ? spinPriceCents(ev) : ev.priceCents) >= ev.priceCents && !listDeal ? '' : listDeal ? ` (${listCode.label})` : dmDeal ? ` (follower ${FOLLOWER_DISCOUNT_PCT}% off)` : storyDeal ? ` (local special ${STORY_DISCOUNT_PCT}% off)` : spinCard ? ' (spin page price)' : spinDeal ? ' (spin winner price)' : ''}`,
            description: ev.passWords ? `One BiteBook pass for ${ev.name}, ${ev.datesLabel}. A VIP perk at every participating spot. Delivered by email.` : `One BiteBook coupon book for ${ev.name}, ${ev.datesLabel}. Good at every participating restaurant in the book. Delivered by email.`,
            metadata: { event: ev.id, city: city.id },
          },
        },
        quantity: 1, // no quantity picker (Will, Dec 8: smaller payment box); one book per checkout
      }],
      ...(freeDeal ? { discounts: [{ coupon: TAGGER_FREE_COUPON }] } : listDeal ? { discounts: [{ coupon: listCode.coupon }] } : promotionCodeId ? { discounts: [{ promotion_code: promotionCodeId }] } : {}),
      // Card only (Will, Dec 2): card fields show right away, with Apple Pay / Google Pay buttons when the phone has them.
      // No list of 6 payment choices (Cash App, Klarna, Amazon Pay, bank...) and no Stripe "Link" code screen.
      // Stripe's newer API (Sept 2026) rejects `payment_method_types` on Checkout Sessions; this is its replacement.
      allowed_payment_method_types: ['card'],
      // Phone field back (Sam, Dec 14; removed Dec 8 for a smaller box): buyers get a text when their book is
      // emailed, with the option to get it by text (lib/nurture.js sendBookText).
      phone_number_collection: { enabled: true },
      // No checkboxes at all (Will, Dec 2, 2026): fewer things to fill in before Apple Pay.
      // Texts and emails are opt-out (reply STOP / unsubscribe link, since Nov 24). The passport terms
      // are a line of small print instead of a required checkbox: here, and under the form on the buy page.
      custom_text: {
        submit: { message: `Confirmation by email right away; coupons work from ${ev.startLabel}. Full refund if it's not for you. By paying, you agree to the terms (getbitebook.com/terms).` },
      },
      branding_settings: {
        display_name: 'BiteBook',
        button_color: '#E0442A',
        background_color: '#F8EFDD',
        border_style: 'rectangular',
        font_family: 'inter',
      },
      // Unfinished checkouts expire after 4 hours, so a reminder can go out the same day
      expires_at: Math.floor(Date.now() / 1000) + 4 * 3600,
      return_url: `${originFor(req)}${doneUrl}`,
      // Browser details let the Meta Conversions API match the purchase to the ad click
      metadata: { event: ev.id, city: city.id, source: source || '', code: code ? code.toUpperCase() : '', offer: dmDeal ? `follower${FOLLOWER_DISCOUNT_PCT}` : storyDeal ? `story${STORY_DISCOUNT_PCT}` : spinCard ? `spincard${SPIN_DISCOUNT_PCT}` : spinDeal ? `spin${SPIN_DISCOUNT_PCT}` : '',
        // DM-link sales: the code, and no browser details (they are never sent to Meta)
        // Story-link sales: the restaurant tag, and no browser details either
        ...(dmDeal ? { dm: dm.code } : storyDeal ? { story } : browserDetails(req)) },
      payment_intent_data: {
        description: `BiteBook ${ev.name} ${ev.passWords ? 'pass' : 'coupon book'} · ${city.name}`,
        metadata: { event: ev.id, city: city.id },
      },
    };
    if (hosted) {
      delete params.ui_mode;
      delete params.return_url;
      params.success_url = `${originFor(req)}${doneUrl}`;
      // Back button on Stripe's page: the passport page, still at the spin-winner price if they had it
      params.cancel_url = `${originFor(req)}/${ev.slug}/${city.id}?src=${encodeURIComponent(source || 'spin')}${spinDeal ? `&offer=${encodeURIComponent(offer)}` : ''}`;
    }
    // Some options need a one-time setting in the Stripe Dashboard (marketing consent terms, a terms-of-service
    // URL in Public details). Until those are set, sell without that option rather than not at all.
    let session;
    for (let attempt = 0; ; attempt++) {
      try { session = await createCheckoutSession(params); break; } catch (e) {
        const msg = String(e.message || '');
        if (attempt > 3) throw e;
        if (/terms_of_service/i.test(msg) && params.consent_collection?.terms_of_service) {
          delete params.consent_collection.terms_of_service;
          delete params.custom_text.terms_of_service_acceptance;
        } else if (/consent_collection|promotions/i.test(msg) && params.consent_collection?.promotions) {
          delete params.consent_collection.promotions;
        } else if (/custom_fields/i.test(msg) && params.custom_fields) {
          delete params.custom_fields;
        } else if (/branding_settings/i.test(msg) && params.branding_settings) {
          delete params.branding_settings;
        } else if (/payment_method_types/i.test(msg) && params.allowed_payment_method_types) {
          // Card-only is nice to have; never let it stop a sale (Dec 2: checkout was down ~1 hour over this).
          delete params.allowed_payment_method_types;
        } else throw e;
        if (params.consent_collection && !Object.keys(params.consent_collection).length) delete params.consent_collection;
        await logEvent('checkout_option_skipped', { error: msg.slice(0, 200) });
      }
    }

    try {
      await ensureMultiEventSchema();
      await query(
        `INSERT INTO checkouts (id, event, city, is_test, source) VALUES ($1, $2, $3, $4::int, $5) ON CONFLICT (id) DO NOTHING`,
        [session.id, ev.id, city.id, session.livemode === false || isTestKey() ? '1' : '0', source],
      );
    } catch (e) { await logEvent('checkout_log_failed', { session: session.id, error: String(e.message || e) }); }

    return res.status(200).json({ clientSecret: session.client_secret || null, url: session.url || null, spinDeal, spinCard, offerUntil, promoNote, dmDeal, storyDeal,
      listDeal, listPrice: listDeal ? `$${(listCode.priceCents / 100).toFixed(2)}` : null });
  } catch (e) {
    console.error(e);
    await logEvent('checkout_error', { event: ev.id, city: city.id, error: String(e.message || e) });
    return res.status(500).json({ error: 'Checkout is having trouble right now. Please try again in a minute.' });
  }
}
