// Passport sales pages with Stripe checkout built in:
//   /wings             pick a city
//   /wings/<city>      event page + inline checkout
//   /wings/thanks      after payment (?session_id=...)
//   /terms             passport terms (linked from checkout)
import { EVENTS, CITIES, eventWindow, bookSendTime, bookSendLabel, SUPPORT_EMAIL, spinPriceCents, fullPriceCents, pctOff } from '../config.js';
import { esc } from '../html.js';
import { getCheckoutSession, getSessionLineItems } from '../stripe.js';
import { signupsFor, estimatedValue } from '../signups.js';
import { liveLineup, sheetPhotos } from '../sheet.js';
import { logoFor, logoSrc } from '../logos.js';
import { visitScript } from './visits.js';
import { SPIN_PHOTOS } from '../spin-photos.js';
import { parseDmCode, followerPriceCents, FOLLOWER_DISCOUNT_PCT, isFreeDm } from '../dmlinks.js';
import { storyTag, storyPriceCents, STORY_DISCOUNT_PCT } from '../storylinks.js';

// Buy page photos: real wing photos from each city's restaurants (BiteBook Restaurant Photos sheet).
// `match` is the restaurant's name as written in the backend sheet; the deal text always comes live
// from the sheet's ShortDeal column, so a card never shows a wrong or old deal. A restaurant that
// leaves the event (or has no deal yet) simply drops off the page.
const FEATURED = {
  denver: {
    // Top photo (Will, Dec 2): not the same photo as the first card, and the wings must show in the wide phone crop
    hero: { img: '/img/wings/denver/peckish.jpg', alt: 'Wings at Peckish Pizza and Wings', pos: '40% 50%' },
    cards: [
      { match: 'The Barn South Broadway', img: '/img/wings/denver/the-barn.jpg', pos: '30% 75%' },
      { match: 'Krave It', img: '/img/wings/denver/krave-it.jpg' },
      { match: 'Peckish Pizza and Wings', img: '/img/wings/denver/peckish.jpg' },
      { match: 'Ingas Alpine Tavern', img: '/img/wings/denver/ingas.jpg' },
      { match: 'The Wing Spot', img: '/img/wings/denver/the-wing-spot.jpg' },
      { match: "Swanky's Vittles and Libations", img: '/img/wings/denver/swankys.jpg' },
    ],
  },
  nashville: {
    hero: { img: '/img/wings/nashville/southern-sides.jpg', alt: 'Wings at Southern Sides', pos: '50% 50%' },
    cards: [
      { match: "McCreary's Irish Pub & Eatery", img: '/img/wings/nashville/mccrearys.jpg' },
      { match: 'Tha Caddy Shack', img: '/img/wings/nashville/tha-caddy-shack.jpg', pos: '50% 80%' },
      { match: 'Southern Sides', img: '/img/wings/nashville/southern-sides.jpg' },
      { match: 'Broadway Brewhouse Downtown', img: '/img/wings/nashville/broadway-brewhouse.jpg' },
      { match: 'Union Hill Trading Post', img: '/img/wings/nashville/union-hill.jpg' },
      { match: 'Lost in da sauce', img: '/img/wings/nashville/lost-in-da-sauce.jpg', pos: '30% 70%' },
    ],
  },
  phoenix: {
    hero: { img: '/img/wings/phoenix/the-nest-north.jpg', alt: 'Wings at The Nest North Sports Grill', pos: '45% 60%' },
    cards: [
      { match: 'The Nest North Sports Grill', img: '/img/wings/phoenix/the-nest-north.jpg' },
      { match: 'Vito’s Pizza & Italian Ristorante', img: '/img/wings/phoenix/vitos.jpg' },
      { match: 'Pizza Mart', img: '/img/wings/phoenix/pizza-mart.jpg', pos: '50% 65%' },
      { match: '414 Pub Pizza & Karaoke', img: '/img/wings/phoenix/414-pub.jpg' },
      { match: 'Blu Burger Grille', img: '/img/wings/phoenix/blu-burger.jpg' },
      { match: 'Zzeeks Pizza & Wings', img: '/img/wings/phoenix/zzeeks.jpg' },
    ],
  },
};
// Photo for a restaurant on the spin pop-ups: its own photo from FEATURED when there is one,
// otherwise the city's hero wing photo. { img, pos, own }
export function wingPhoto(cityId, r, sheet) {
  const f = FEATURED[cityId];
  if (!f || !r) return null;
  // 1) the restaurant's Main photo in the BiteBook Restaurant Photos sheet (Events tab), live through the sheet feed
  const key = (n) => nameKey(String(n).split('(')[0].replace(/\band\b|&/gi, ' '));
  const names = [r.sheetName, r.name].filter(Boolean).map(key);
  const sp = (sheet || []).find((p) => {
    const k = key(p.restaurant);
    return k && names.some((x) => x === k || x.startsWith(k) || k.startsWith(x));
  });
  // placeholder: the Main photo is another restaurant's (the photo sheet's stand-in rule); fine for pop-ups,
  // skipped on the spin page's "You could win" cards
  if (sp) return { img: photoSrc(sp), pos: '50% 50%', own: true, ...(sp.placeholder ? { standin: true } : {}) };
  // 2) backup when the feed has no photo for them: the copies saved in the site (lib/spin-photos.js)
  if (!sheet || !sheet.length) {
    const saved = (SPIN_PHOTOS[cityId] || []).find(([n]) => {
      const k = key(n);
      return k && names.some((x) => x === k || x.startsWith(k) || k.startsWith(x));
    });
    if (saved) return { img: saved[1], pos: '50% 50%', own: true, placeholder: !!saved[2] };
  }
  const c = f.cards.find((x) => {
    const k = nameKey(x.match);
    return [r.sheetName, r.name].some((n) => n && (nameKey(n) === k || nameKey(n).startsWith(k)));
  });
  return c ? { img: c.img, pos: c.pos || '50% 50%', own: true } : { img: f.hero.img, pos: f.hero.pos || '50% 50%', own: false };
}
// The restaurant's OWN wing photo, never a stand-in (map page, Dec 9): the photo sheet's Main photo when it's
// really theirs, else the photo saved on the site for them (FEATURED cards). null when we have none.
function ownWingPhoto(cityId, r, sheet) {
  const ph = wingPhoto(cityId, r, sheet);
  if (ph && ph.own && !ph.standin && !ph.placeholder) return ph;
  const k = (n) => nameKey(n);
  const c = (FEATURED[cityId]?.cards || []).find((x) => [r.sheetName, r.name].some((n) => n && (k(n) === k(x.match) || k(n).startsWith(k(x.match)))));
  return c ? { img: c.img, pos: c.pos || '50% 50%', own: true } : null;
}
// Our own address for a sheet photo: /img/p/<Drive file id> (or /img/p/u?src=… for a GHL file). The site fetches it
// once, at phone size, and Vercel's CDN keeps it, so visitors never wait on Google Drive (api/shop.js op=photo).
export function photoSrc(p) {
  if (p.driveFile) return '/img/p/' + encodeURIComponent(p.driveFile);
  return '/img/p/u?src=' + encodeURIComponent(p.url);
}
const slugify = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const nameKey = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');

// The photo cards for a city, each with its restaurant's live name + deal. Skips any without a deal.
function featuredCards(cityId, list) {
  const f = FEATURED[cityId];
  if (!f) return [];
  return f.cards.map((c) => {
    const k = nameKey(c.match);
    const r = list.find((x) => [x.sheetName, x.name].some((n) => n && (nameKey(n) === k || nameKey(n).startsWith(k))));
    return r && r.deal ? { ...c, name: r.name, deal: r.deal, area: r.area || '', reviews: r.reviews || 0, value: Number(r.value) || 0, logo: r.logo || logoFor(cityId, [r.name, r.sheetName]) } : null;
  }).filter(Boolean);
}

// "YYYY-MM-DD" for today in a city's time zone
const todayIn = (tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

const WWW = 'https://www.getbitebook.com';
const money = (cents) => `$${(Number(cents || 0) / 100).toFixed(Number(cents) % 100 ? 2 : 0)}`;
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || 'friend';
const mapLink = (r) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${r.name} ${r.address}`)}`;

function shell({ title, desc, ev, body, scripts = '', head = '', url = '', navCta = '', bodyClass = '', pixel = true, locations = true, clarity = false }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" type="image/png" sizes="48x48" href="/brand/icon-48.png">
<link rel="icon" type="image/png" sizes="192x192" href="/brand/icon-192.png">
<link rel="apple-touch-icon" href="/brand/icon-180.png">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
${url ? `<meta property="og:url" content="${esc(url)}"><link rel="canonical" href="${esc(url)}">` : ''}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,400;12..96,600;12..96,700;12..96,800&family=Space+Mono:wght@400;700&family=Inter:wght@400;500;600&display=swap" rel="stylesheet">
${pixel ? '<script src="/meta-pixel.js"></script>' : '<meta name="robots" content="noindex">'}
${!pixel && clarity ? '<script src="/clarity.js" async></script>' : ''}
${/og:image"/.test(head) ? '' : `<meta property="og:image" content="${WWW}/img/og/pass-home.jpg"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="1200"><meta name="twitter:card" content="summary_large_image">`}
${head}
<style>
  /* Matches the getbitebook.com homepage design system */
  :root{ --ink:#1c140f; --ink-soft:#3a2c22; --paper:#f8efdd; --paper-2:#f1e4c9; --gold:#f2ac1d; --tomato:#e0442a; --teal:#127e73; --line:rgba(28,20,15,.14); }
  *{box-sizing:border-box;margin:0;padding:0}
  html{scroll-behavior:smooth}
  body{font-family:'Inter',system-ui,sans-serif;background:var(--paper);color:var(--ink);line-height:1.55;-webkit-font-smoothing:antialiased;overflow-x:hidden}
  a{color:inherit}
  .wrap{max-width:1140px;margin:0 auto;padding:0 24px}
  .narrow{max-width:760px}
  .display{font-family:'Bricolage Grotesque',sans-serif;line-height:.98;letter-spacing:-.02em}
  .mono{font-family:'Space Mono',monospace}
  /* nav (same as homepage) */
  nav{position:sticky;top:0;z-index:50;background:var(--paper);border-bottom:2.5px solid var(--ink)}
  .nav-in{display:flex;align-items:center;justify-content:space-between;padding:16px 24px;max-width:1140px;margin:0 auto}
  .brand{font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.45rem;letter-spacing:-.03em;display:flex;align-items:center;gap:9px;text-decoration:none}
  .brand .dot{width:15px;height:15px;background:var(--tomato);border-radius:50%;border:2.5px solid var(--ink);flex:none}
  .nav-links{display:flex;align-items:center;gap:24px;margin-left:32px}
  .nav-link{font-family:'Bricolage Grotesque',sans-serif;font-weight:700;font-size:.95rem;text-decoration:none;color:var(--ink);background:none;border:none;cursor:pointer;display:flex;align-items:center;gap:5px;padding:0}
  .nav-dropdown{position:relative}
  .caret{font-size:.7rem;transition:transform .15s ease}
  .nav-dropdown.open .caret{transform:rotate(180deg)}
  .dropdown-menu{display:none;position:absolute;top:calc(100% + 14px);left:0;background:var(--paper);border:2.5px solid var(--ink);box-shadow:6px 6px 0 rgba(28,20,15,1);min-width:160px;z-index:60}
  .nav-dropdown.open .dropdown-menu{display:block}
  .dropdown-menu a{display:block;padding:12px 16px;font-family:'Space Mono',monospace;font-size:.85rem;text-decoration:none;color:var(--ink);border-bottom:1.5px solid var(--line)}
  .dropdown-menu a:last-child{border-bottom:none}
  .dropdown-menu a:hover{background:var(--paper-2)}
  .event-pill{font-family:'Space Mono',monospace;font-size:.72rem;letter-spacing:.08em;text-transform:uppercase;border:2px solid var(--ink);border-radius:40px;padding:6px 14px;background:var(--gold)}
  .nav-cta{display:inline-flex;align-items:center;gap:10px;font-family:'Bricolage Grotesque',sans-serif;font-weight:700;font-size:1rem;border:2.5px solid var(--ink);padding:10px 18px;text-decoration:none;background:var(--tomato);color:var(--paper);box-shadow:4px 4px 0 rgba(28,20,15,1);white-space:nowrap;transition:transform .14s ease, box-shadow .14s ease}
  .nav-cta:hover{transform:translate(-2px,-2px);box-shadow:6px 6px 0 rgba(28,20,15,1)}
  .nav-cta .go{font-family:'Space Mono',monospace}
  @media(max-width:700px){.nav-links{margin-left:14px;gap:14px}.nav-link{font-size:.85rem}.event-pill,.nav-cta{display:none}}
  /* hero */
  .hero{padding:56px 0 34px}
  .eyebrow{font-family:'Space Mono',monospace;font-size:.78rem;letter-spacing:.16em;text-transform:uppercase;color:var(--teal);font-weight:700;margin-bottom:18px}
  h1{font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:clamp(3rem,7.2vw,5.6rem);line-height:.98;letter-spacing:-.02em}
  h1 .swap{color:var(--tomato)}
  .dates{font-family:'Space Mono',monospace;font-weight:700;font-size:.95rem;letter-spacing:.06em;text-transform:uppercase;margin-top:18px}
  .countdown{display:inline-block;margin-top:14px;font-family:'Space Mono',monospace;font-weight:700;font-size:.72rem;letter-spacing:.12em;text-transform:uppercase;background:var(--gold);border:2px solid var(--ink);border-radius:40px;padding:6px 14px}
  .lede{font-size:1.16rem;max-width:40ch;margin:22px 0 0;color:var(--ink-soft)}
  .gift{font-size:1rem;margin:14px 0 0;color:var(--ink-soft)}
  .btn{display:flex;align-items:center;justify-content:space-between;gap:10px;font-family:'Bricolage Grotesque',sans-serif;font-weight:700;font-size:1.1rem;border:2.5px solid var(--ink);padding:14px 20px;text-decoration:none;background:var(--tomato);color:var(--paper);cursor:pointer;transition:transform .14s ease, box-shadow .14s ease;box-shadow:5px 5px 0 rgba(28,20,15,1);max-width:380px;margin-top:26px}
  .btn:hover{transform:translate(-2px,-2px);box-shadow:8px 8px 0 rgba(28,20,15,1)}
  .btn .go{font-family:'Space Mono',monospace;font-weight:700}
  main{padding:10px 0 56px}
  section{margin:0 0 46px;scroll-margin-top:90px}
  h2{font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:clamp(1.8rem,4vw,2.7rem);line-height:1;letter-spacing:-.02em;margin-bottom:16px}
  .chips{display:flex;flex-wrap:wrap;gap:8px;list-style:none}
  .chips li{font-family:'Space Mono',monospace;font-size:.72rem;letter-spacing:.08em;text-transform:uppercase;font-weight:700;border:2px solid var(--ink);border-radius:40px;padding:6px 13px;background:var(--paper)}
  .value{background:var(--gold);border:2.5px solid var(--ink);box-shadow:6px 6px 0 rgba(28,20,15,1);padding:16px 18px;font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.5rem;margin-top:16px}
  /* buy box = the homepage ticket look */
  .buybox{background:var(--paper);border:2.5px solid var(--ink);box-shadow:10px 10px 0 rgba(28,20,15,1)}
  .buy-top{padding:22px 24px 18px}
  .kicker{font-family:'Space Mono',monospace;font-size:.7rem;letter-spacing:.14em;text-transform:uppercase;color:var(--tomato);font-weight:700}
  .pricerow{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap;margin-top:6px}
  .price{font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:2.6rem;line-height:1;letter-spacing:-.03em}
  .price small{font-family:'Space Mono',monospace;font-weight:400;font-size:.8rem;letter-spacing:.04em;color:var(--ink-soft)}
  .perf{border-top:2.5px dashed var(--ink);position:relative}
  .perf::before,.perf::after{content:"";position:absolute;top:-13px;width:24px;height:24px;background:var(--paper);border:2.5px solid var(--ink);border-radius:50%}
  .perf::before{left:-14px}.perf::after{right:-14px}
  .buy-bot{padding:18px 24px 22px}
  .promise{display:flex;gap:10px;align-items:flex-start;background:var(--teal);color:var(--paper);border:2px solid var(--ink);padding:11px 14px;font-size:.95rem;line-height:1.45}
  .promise b{color:var(--gold)}
  .secure{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;font-family:'Space Mono',monospace;font-size:.7rem;letter-spacing:.04em;color:var(--ink-soft);margin-top:14px}
  .secure .pill{border:1.5px solid var(--ink);padding:2px 7px;background:var(--paper-2);color:var(--ink)}
  #checkout{margin-top:16px;min-height:420px;background:#fff;border:2.5px solid var(--ink)}
  #checkout .loading{padding:40px 16px;text-align:center;color:var(--ink-soft);font-family:'Space Mono',monospace;font-size:.8rem}
  .err{color:var(--tomato);font-weight:600;margin-top:12px}
  /* how it works (same as homepage steps) */
  .steps{display:grid;grid-template-columns:repeat(3,1fr);gap:22px;list-style:none}
  .steps li{border-top:3px solid var(--ink);padding-top:16px}
  .steps .n{font-family:'Space Mono',monospace;font-weight:700;font-size:.82rem;letter-spacing:.1em;color:var(--tomato)}
  .steps b{display:block;font-family:'Bricolage Grotesque',sans-serif;font-weight:700;font-size:1.35rem;letter-spacing:-.01em;margin:10px 0 6px}
  .steps span.t{color:var(--ink-soft);font-size:.98rem}
  /* lineup */
  .spots{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:18px}
  .spot{background:var(--paper);border:2.5px solid var(--ink);box-shadow:6px 6px 0 rgba(28,20,15,1);padding:18px}
  .spot h3{font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.35rem;line-height:1.05;letter-spacing:-.01em}
  .spot .deal{font-family:'Space Mono',monospace;font-weight:700;font-size:.8rem;color:var(--tomato);margin:8px 0}
  .spot .addr{font-size:.9rem;color:var(--ink-soft)}
  .ticker{overflow:hidden;margin:0 -24px;padding:6px 24px 16px;-webkit-mask-image:linear-gradient(90deg,transparent,#000 24px,#000 calc(100% - 24px),transparent);mask-image:linear-gradient(90deg,transparent,#000 24px,#000 calc(100% - 24px),transparent)}
  .track{display:flex;width:max-content;animation:ticker var(--dur,40s) linear infinite}
  .track .set{display:flex;gap:18px;padding-right:18px}
  .track .spot{width:250px;flex:none}
  @keyframes ticker{from{transform:translateX(0)}to{transform:translateX(-50%)}}
  @media(prefers-reduced-motion:reduce){.ticker{overflow-x:auto}.track{animation:none}.track .set[aria-hidden]{display:none}}
  details.all{border:none;margin-top:6px}
  details.all summary{font-size:1rem;padding:8px 0}
  details.all .spots{margin:6px 0 4px}
  .lineup-signup{margin-top:22px}
  .promo{margin-top:16px}
  .promo summary{padding:6px 0;font-family:'Space Mono',monospace;font-weight:700;font-size:.8rem;letter-spacing:.06em;text-transform:uppercase}
  details.promo{border:none}
  .promo form{display:flex;gap:10px;flex-wrap:wrap;margin-top:6px}
  .promo input{flex:1 1 160px;font-family:'Space Mono',monospace;font-size:1rem;text-transform:uppercase;padding:11px 14px;border:2.5px solid var(--ink);background:var(--paper);color:var(--ink)}
  .promo button{font-family:'Bricolage Grotesque',sans-serif;font-weight:700;font-size:1rem;border:2.5px solid var(--ink);padding:11px 18px;background:var(--gold);color:var(--ink);cursor:pointer;box-shadow:4px 4px 0 rgba(28,20,15,1)}
  .promo .applied{font-family:'Space Mono',monospace;font-weight:700;font-size:.85rem;color:var(--teal);margin-top:8px}
  /* city page: focused layout */
  .hero2{padding:52px 0 44px}
  .hero2 h1{font-size:clamp(2.7rem,8.4vw,5.2rem)}
  .hero2 h1 .amt{color:var(--tomato)}
  .lede2{font-size:1.2rem;line-height:1.5;color:var(--ink-soft);max-width:36ch;margin-top:20px}
  .btn-big{max-width:420px;font-size:1.25rem;padding:18px 24px;margin-top:28px}
  .trust{list-style:none;display:flex;flex-wrap:wrap;gap:6px 20px;margin-top:16px;font-size:.92rem;color:var(--ink-soft)}
  .trust li::before{content:'✓ ';color:var(--tomato);font-weight:700}
  .kick{font-family:'Space Mono',monospace;font-size:.72rem;letter-spacing:.12em;text-transform:uppercase;color:var(--ink-soft);margin-top:14px}
  main section{margin-bottom:64px}
  .sub{color:var(--ink-soft);font-size:1.02rem;margin:-4px 0 18px}
  .sub b{color:var(--ink)}
  .fine{font-size:.8rem;color:var(--ink-soft);margin-top:10px;line-height:1.5}
  .steps2{list-style:none;display:grid;gap:20px}
  .steps2 li{display:grid;grid-template-columns:40px 1fr;column-gap:16px;align-items:start}
  .steps2 .n{grid-row:span 2;width:36px;height:36px;border-radius:50%;background:var(--ink);color:var(--paper);display:flex;align-items:center;justify-content:center;font-family:'Bricolage Grotesque',sans-serif;font-weight:800}
  .steps2 b{font-family:'Bricolage Grotesque',sans-serif;font-weight:700;font-size:1.2rem;line-height:1.2;padding-top:5px}
  .steps2 .t{color:var(--ink-soft)}
  .buy2{border:2px solid var(--ink);background:#fffaf0;padding:24px;position:relative}
  /* "Pre-order" sticker on the price box (Will, Dec 8): books arrive by email when the event starts */
  .preorder{position:absolute;top:-15px;left:12px;z-index:2;transform:rotate(-4deg);background:var(--tomato,#e0442a);color:#fff;border:2px solid var(--ink);box-shadow:2px 2px 0 var(--ink);font-family:'Space Mono',monospace;font-weight:700;font-size:.74rem;letter-spacing:.12em;text-transform:uppercase;padding:3px 10px;line-height:1.3;pointer-events:none}
  .price2{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 12px}
  .price2 .now{font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:3.2rem;line-height:1;letter-spacing:-.03em}
  .price2 .was{font-size:1.7rem;font-weight:700;color:var(--ink-soft);margin-right:10px;text-decoration-color:var(--tomato);text-decoration-thickness:3px}
  .price2 .for{font-family:'Bricolage Grotesque',sans-serif;font-weight:700;font-size:1.25rem;color:var(--tomato)}
  .buy-sub{color:var(--ink-soft);margin-top:8px;font-size:.95rem}
  .promise2{margin-top:14px;font-weight:600}
  .promise2 span{color:var(--tomato)}
  .secure2{font-size:.8rem;color:var(--ink-soft);margin-top:12px}
  .terms2{margin-top:4px}.terms2 a{color:inherit}
  .buy2 #checkout{border:1.5px solid var(--line);margin-top:14px}
  .foot2{border-top:2px solid var(--line);padding-top:28px}
  .notify2 label{display:block;font-weight:600;margin-bottom:8px}
  .notify2 .row{display:flex;gap:8px;flex-wrap:wrap;max-width:460px}
  .notify2 input{flex:1 1 200px;font:inherit;padding:11px 14px;border:2px solid var(--ink);background:#fff;color:var(--ink)}
  .notify2 button{font-family:'Bricolage Grotesque',sans-serif;font-weight:700;font-size:1rem;border:2px solid var(--ink);padding:11px 18px;background:var(--ink);color:var(--paper);cursor:pointer}
  .foot2 .others{margin-top:22px}
  /* lineup: map + list */
  .value-note{font-size:.82rem;margin-top:10px}
  .lu-count{font-family:'Space Mono',monospace;font-size:.85rem;letter-spacing:.04em;margin:0 0 14px;color:var(--ink-soft)}
  .lu-count b{font-family:'Bricolage Grotesque',sans-serif;font-size:1.5rem;color:var(--tomato);letter-spacing:0;margin-right:2px}
  .lu{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(0,1fr);border:2px solid var(--ink);background:#fffaf0}
  .lu.nomap{grid-template-columns:1fr}
  .lu #map{height:480px;margin:0;border:0;border-right:2px solid var(--ink);position:relative;z-index:0}
  .lu-side{display:flex;flex-direction:column;min-height:0;height:480px}
  .lu.nomap .lu-side{height:auto;max-height:620px}
  .lu-search{font-family:'Inter',sans-serif;font-size:1rem;padding:12px 14px;border:0;border-bottom:2.5px solid var(--ink);background:#fff;color:var(--ink);width:100%}
  .lu-search:focus{outline:3px solid var(--gold);outline-offset:-3px}
  .lu-list{list-style:none;margin:0;padding:0;overflow-y:auto;flex:1;position:relative}
  .lu-list li{border-bottom:1.5px solid rgba(28,20,15,.18)}
  .lu-item{all:unset;box-sizing:border-box;display:grid;grid-template-columns:1fr auto;gap:2px 10px;width:100%;padding:12px 14px;cursor:pointer}
  .lu-item:hover,.lu-item.on{background:var(--paper-2)}
  .lu-item.on{box-shadow:inset 5px 0 0 var(--tomato)}
  .lu-item:focus-visible{outline:3px solid var(--gold);outline-offset:-3px}
  .lu-name{font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.08rem;line-height:1.15}
  .lu-area{font-family:'Space Mono',monospace;font-size:.68rem;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-soft);text-align:right;padding-top:3px}
  .lu-deal{grid-column:1/-1;font-family:'Space Mono',monospace;font-weight:700;font-size:.8rem;color:var(--tomato)}
  .lu-deal.soon-deal{color:var(--ink-soft);font-weight:400;font-style:italic}
  .lu-tag{color:var(--ink);font-weight:700;font-style:normal;letter-spacing:.06em}
  .leaflet-popup-content .lu-tag{color:#1c140f;font-family:'Space Mono',monospace;font-size:.8rem}
  .lu-empty{padding:16px 14px;color:var(--ink-soft)}
  .lu-fine{margin-top:12px;font-size:.88rem}
  .lu-pin{background:none;border:0}
  .lu-pin svg{display:block;overflow:visible;filter:drop-shadow(2px 2px 0 rgba(28,20,15,.85))}
  .leaflet-popup-content{font-family:'Inter',sans-serif;margin:12px 14px}
  .leaflet-popup-content img.pp{display:block;width:100%;height:120px;object-fit:cover;border-radius:8px;border:2px solid #1c140f;margin-bottom:8px}
  .leaflet-popup-content b{font-family:'Bricolage Grotesque',sans-serif;font-size:1.05rem}
  .leaflet-control-attribution a{pointer-events:none;color:inherit;text-decoration:none}
  .leaflet-popup-content .pa{font-family:'Space Mono',monospace;font-size:.68rem;letter-spacing:.08em;text-transform:uppercase;color:#6b5d50;margin-top:2px}
  .leaflet-popup-content .pd{font-family:'Space Mono',monospace;font-weight:700;font-size:.8rem;color:#e0442a;margin-top:6px}
  @media(max-width:760px){.lu{grid-template-columns:1fr}.lu #map{height:320px;border-right:0;border-bottom:2.5px solid var(--ink)}.lu-side{height:auto;max-height:460px}}
  .soon{background:var(--teal);color:var(--paper);border:2.5px solid var(--ink);box-shadow:10px 10px 0 rgba(28,20,15,1);padding:26px 24px;line-height:1.55}
  .soon b{font-family:'Bricolage Grotesque',sans-serif;font-size:1.4rem;display:block;margin-bottom:6px}
  .notify{display:flex;gap:10px;flex-wrap:wrap;margin-top:16px}
  .notify input{flex:1 1 220px;font-family:'Inter',sans-serif;font-size:1rem;padding:13px 16px;border:2.5px solid var(--ink);background:var(--paper);color:var(--ink)}
  .notify input:focus{outline:3px solid var(--gold);outline-offset:1px}
  .notify button{font-family:'Bricolage Grotesque',sans-serif;font-weight:700;font-size:1rem;border:2.5px solid var(--ink);padding:13px 18px;background:var(--gold);color:var(--ink);cursor:pointer;box-shadow:5px 5px 0 rgba(28,20,15,1)}
  .soon .note{color:rgba(248,239,221,.9);margin-top:10px}
  .gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:14px}
  .gallery img{width:100%;aspect-ratio:1;object-fit:cover;border:2.5px solid var(--ink);display:block}
  /* clean buy page (wings/<city>) */
  /* top photo (Will, Dec 7): 4:3 everywhere so most of the photo shows; it used to be a thin strip on phones */
  .lp-hero{position:relative;width:100%;aspect-ratio:4/3;height:auto;max-height:520px;background:var(--ink)}
  .lp-hero img{width:100%;height:100%;object-fit:cover;display:block}
  .lp-head{padding:22px 0 4px}
  .lp-logos{display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px;margin-top:14px}
  .lp-logos ul{list-style:none;display:flex;padding-left:8px}
  .lp-logos li{width:55px;height:55px;margin-left:-9px;border-radius:50%;background:#fff;border:2px solid var(--ink);overflow:hidden;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 4px rgba(28,20,15,.18)}
  .lp-logos img{width:100%;height:100%;object-fit:contain;padding:5px;display:block}
  .lp-logos span{font-weight:700;font-size:.95rem;color:var(--ink)}
  main .lp-buy{margin:14px 0 48px}
  .lp-buy .buy-sub{margin-top:14px}
  .promo-low{margin-top:10px}
  .paywrap.shut{height:0;overflow:hidden}
  .pay-open{display:flex;justify-content:space-between;width:100%;max-width:none;margin-top:18px}
  /* phones: headline, price, button and the top of the deal photos all on the first screen (Will, Dec 2) */
  @media(max-width:700px){
    .lp-head{padding:12px 0 0}
    .lp-dates{margin-bottom:6px}
    .lp-head h1{font-size:2.2rem;line-height:1.02}
    .lp-head .lede2{margin-top:8px;font-size:1.12rem;line-height:1.4}
    main .lp-buy{margin:12px 0 44px}
    .lp-buy .co-label{padding-bottom:8px;margin-bottom:10px}
    .lp-buy .pay-open{margin-top:14px}
    main .lp-about{margin:0 0 30px}
    .lp-buy .buy2{padding:16px 16px 14px}
    #lineup h2{font-size:1.5rem;margin-bottom:10px}
  }
  .promo-low summary{font-family:'Inter',sans-serif;font-weight:500;font-size:.85rem;letter-spacing:0;text-transform:none;color:var(--ink-soft);text-decoration:underline}
  .lp-head h1{font-size:clamp(2.6rem,9vw,4.6rem)}
  /* longer headline (Will, Dec 8): smaller type so it stays ~3 lines on a phone and the Buy now box stays close to the top */
  .lp-head h1.lp-h1-long{font-size:clamp(2rem,4.4vw,3.4rem);line-height:1.05;letter-spacing:-.01em;max-width:16ch}
  @media(max-width:700px){.lp-head h1.lp-h1-long{font-size:1.9rem;max-width:none}}
  .lp-dates{font-family:'Space Mono',monospace;font-weight:700;font-size:.78rem;letter-spacing:.1em;text-transform:uppercase;color:var(--ink-soft);margin-bottom:12px}
  .lp-head .lede2{margin-top:14px}
  .about2{font-size:1.05rem;line-height:1.5;color:var(--ink);margin-top:12px;max-width:52ch}
  .about2 b{display:block;font-family:'Bricolage Grotesque',sans-serif;font-size:1.2rem;margin-bottom:10px}
  .about2 p + p{margin-top:22px}
  .co-label{display:flex;align-items:center;gap:6px;font-family:'Space Mono',monospace;font-weight:700;font-size:.72rem;letter-spacing:.1em;text-transform:uppercase;color:var(--ink-soft);padding-bottom:10px;border-bottom:1.5px dashed rgba(28,20,15,.25);margin-bottom:12px}
  .co-row{display:flex;justify-content:space-between;align-items:baseline;gap:10px}
  .co-item{font-weight:700;font-size:1.08rem;line-height:1.25}
  .co-sub{font-size:.88rem;color:var(--ink-soft);margin-top:3px}
  .co-left{font-size:.95rem;font-weight:700;color:var(--tomato);margin-top:5px}
  .co-left:empty{display:none}
  .co-price{font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:2rem;line-height:1;white-space:nowrap}
  .co-price .was{font-size:1.1rem;color:var(--ink-soft);margin-right:6px}
  .co-price .list{font-size:1rem;font-weight:600;color:var(--ink-soft);margin-right:6px;text-decoration-color:var(--tomato);text-decoration-thickness:2px}
  .co-price .was:not([hidden]) + .list,.co-price .dl-was:not([hidden]) + .list{display:none}
  .co-value{display:inline-block;margin-top:8px;font-weight:700;font-size:.9rem;color:var(--tomato);background:rgba(224,72,40,.09);padding:4px 9px;border-radius:20px}
  .lp-buy .pay-open{font-size:1.2rem;padding:17px 18px;margin-top:16px}
  .co-ways{display:flex;justify-content:center;gap:6px;margin-top:12px;flex-wrap:wrap}
  .co-ways span{font-size:.72rem;font-weight:700;border:1.5px solid rgba(28,20,15,.35);border-radius:6px;padding:4px 7px;color:var(--ink);background:#fff}
  .lp-head .btn-big{margin-top:22px}
  main .lp-benefits{margin:6px 0 48px}
  .lp-benefits ul{list-style:none;display:grid;gap:16px}
  .lp-load{display:flex;align-items:center;gap:14px;margin:18px 0 10px;font-family:'Space Mono',monospace;font-size:.95rem;white-space:nowrap}
  .lp-bar{flex:1;max-width:240px;height:14px;border:2px solid var(--ink);border-radius:20px;background:#fffaf0;overflow:hidden}
  .lp-bar i{display:block;height:100%;width:70%;background:var(--tomato,#e0442a);animation:lp-load 3.2s ease-in-out infinite}
  @keyframes lp-load{0%{width:4%}35%{width:38%}50%{width:44%}80%,100%{width:100%}}
  @media(prefers-reduced-motion:reduce){.lp-bar i{animation:none}}
  .lp-benefits li{display:flex;align-items:center;gap:14px;font-weight:600;font-size:1.15rem}
  .lp-benefits svg{color:var(--tomato);flex:none}
  /* How it works, swipeable (Will, Dec 9) */
  .hw{margin:48px 0 0}
  .hw-head{display:flex;justify-content:space-between;align-items:flex-end;gap:12px}
  .hw h2{margin:0}
  .hw-sub{margin:6px 0 0;font-size:.98rem;color:var(--ink-soft)}
  .hw-arrows{display:none;gap:8px;flex:none}
  .hw-arrows button{width:46px;height:46px;border-radius:50%;border:2.5px solid var(--ink);background:#fffaf0;font-size:1.3rem;font-weight:800;color:var(--ink);cursor:pointer;box-shadow:3px 3px 0 var(--ink)}
  @media(min-width:760px){.hw-arrows{display:flex}}
  .hw-track{list-style:none;margin:0 -24px;padding:16px 24px 18px;display:flex;gap:14px;overflow-x:auto;scroll-snap-type:x mandatory;scroll-padding:0 24px;scrollbar-width:none;-webkit-overflow-scrolling:touch}
  .hw-track::-webkit-scrollbar{display:none}
  .hw-card{flex:0 0 min(220px,60vw);scroll-snap-align:start;box-sizing:border-box;background:#fffaf0;border:2.5px solid var(--ink);border-radius:16px;padding:20px 16px;box-shadow:4px 4px 0 var(--ink);display:flex;flex-direction:column;align-items:center;text-align:center;gap:8px}
  .hw-ico{width:68px;height:68px;border-radius:50%;background:var(--tomato);color:#fff;border:2.5px solid var(--ink);display:flex;align-items:center;justify-content:center;margin-bottom:4px}
  .hw-n{font-family:'Space Mono',monospace;font-weight:700;font-size:.8rem;color:#b52e17}
  .hw-card h3{margin:0;font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.25rem;line-height:1.15}
  .hw-card p{margin:0;font-size:.95rem;line-height:1.5}
  .hw-art{height:150px;box-sizing:border-box;background:var(--paper-2);border-radius:10px;padding:14px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;font-size:.85rem}
  .hw-buy{width:100%;display:grid;gap:8px}.hw-row{display:flex;justify-content:space-between;align-items:baseline;font-weight:700}.hw-row b{font-family:'Bricolage Grotesque',sans-serif;font-size:1.25rem}
  .hw-cta{background:#f26a0a;color:#fff;border-radius:10px;padding:9px;text-align:center;font-family:'Bricolage Grotesque',sans-serif;font-weight:800;box-shadow:0 3px 0 #a94300}
  .hw-pays{display:flex;gap:6px;justify-content:center}.hw-pays span{font-size:.7rem;font-weight:700;background:#fff;border:1.5px solid var(--ink);border-radius:6px;padding:3px 8px}.hw-pays .dk{background:var(--ink);color:#fff}
  .hw-mail{width:210px;background:#fff;border:2px solid var(--ink);border-radius:10px;overflow:hidden}.hw-mbar{background:var(--ink);color:var(--paper);font-family:'Bricolage Grotesque',sans-serif;font-weight:800;padding:6px 10px}
  .hw-mbody{padding:10px;display:grid;gap:3px}.hw-mbody small{color:var(--ink-soft)}.hw-mbody span{margin-top:6px;background:#c8371d;color:#fff;text-align:center;border-radius:8px;padding:6px;font-weight:700}
  .hw-cal{flex-direction:row!important;display:flex;align-items:center;gap:14px}.hw-cal div{width:92px;background:#fff;border:2px solid var(--ink);border-radius:10px;overflow:hidden;text-align:center}
  .hw-cal span{display:block;background:var(--tomato);color:#fff;font-family:'Space Mono',monospace;font-weight:700;padding:4px}.hw-cal b{display:block;font-family:'Bricolage Grotesque',sans-serif;font-size:2.6rem;line-height:1.2}
  .hw-cal p{margin:0;font-family:'Space Mono',monospace;font-weight:700;font-size:.8rem;line-height:1.5}
  .hw-list{width:100%;display:grid;gap:7px}.hw-list div{background:#fff;border:1.5px solid var(--ink);border-radius:8px;padding:6px 10px}.hw-list .on{border:2.5px solid var(--tomato)}
  .hw-say{background:#fff;border:2px solid var(--ink);border-radius:16px;padding:12px 16px;font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.1rem;box-shadow:3px 3px 0 var(--ink);text-align:center}
  .hw-qr{display:flex;align-items:center;gap:14px}.hw-qr svg{background:#fff;border:2px solid var(--ink);border-radius:6px;padding:6px}
  .hw-slide{width:120px;background:var(--tomato);border:2px solid var(--ink);border-radius:999px;padding:4px;display:flex;align-items:center;gap:6px}
  .hw-slide i{font-style:normal;width:26px;height:26px;border-radius:50%;background:var(--paper);border:2px solid var(--ink);display:flex;align-items:center;justify-content:center;font-weight:800}
  .hw-slide span{color:#fff;font-family:'Space Mono',monospace;font-weight:700;font-size:.62rem;line-height:1.3}
  .hw-stamp{transform:rotate(-6deg);border:3px double var(--teal);color:var(--teal);border-radius:6px;padding:5px 14px;font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.35rem;letter-spacing:.06em}
  .hw-done small{font-weight:600}
  .hw-rate{background:#fff;border:2px solid var(--ink);border-radius:12px;padding:12px 16px;text-align:center;box-shadow:3px 3px 0 var(--ink)}.hw-rate b{display:block;font-family:'Bricolage Grotesque',sans-serif;font-size:1.1rem}.hw-rate span{display:block;color:var(--gold);font-size:1.6rem;letter-spacing:.1em;-webkit-text-stroke:1px #1c140f}
  .hw-dots{display:flex;justify-content:center;gap:7px}.hw-dots span{width:8px;height:8px;border-radius:4px;background:#cdbb98;transition:width .2s}.hw-dots span.on{width:22px;background:var(--ink)}
  /* Map-first page (Will, Dec 9; /<event>/<city>?layout=map): the map is the top picture, a deals table under the buy box */
  .lp-maphero{isolation:isolate;aspect-ratio:4/5!important;max-height:72vh;background:#efe3c7}
  .lp-maphero #map{position:absolute;inset:0;height:auto;margin:0;border:0;z-index:0}
  /* Phones (Will, Dec 15): a bit shorter, so there's page below the map to scroll with instead of dragging the map */
  @media(max-width:760px){.lp-maphero{aspect-ratio:1/1!important;max-height:58vh}}
  /* Phones (Sam, Dec 16): the count sits on the logo's row, right side, so it doesn't cover the map */
  @media(max-width:760px){nav .mh-chip{position:absolute;left:auto;right:12px;top:19px;line-height:18px;font-size:.64rem;letter-spacing:.02em;padding:5px 10px}}
  @media(max-width:389px){.mh-chip .mh-a{display:none}}
  @media(min-width:761px){nav .mh-chip{display:none}}
  .mh-chip{position:absolute;left:12px;top:64px;z-index:500;background:var(--ink);color:var(--paper);border-radius:999px;padding:6px 12px;font-family:'Space Mono',monospace;font-size:.72rem;font-weight:700;letter-spacing:.06em;text-transform:uppercase;pointer-events:none}
  .mh-tip{position:absolute;left:50%;bottom:12px;transform:translateX(-50%);z-index:500;background:rgba(255,250,240,.95);border:1.5px solid var(--ink);border-radius:999px;padding:5px 13px;font-size:.82rem;font-weight:600;white-space:nowrap;pointer-events:none}
  /* Logo pins (Will, Dec 16; from the map preview): each pin shows the restaurant's logo; tap one to see its deal above it */
  .lp-maphero .leaflet-tile-pane{filter:grayscale(1) sepia(.5) saturate(1.25) brightness(1.04) contrast(.9)}
  .bpw{position:relative}
  .bp{position:relative;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:#fff;border:2px solid #1c140f;box-shadow:-2px 2px 0 #1c140f;box-sizing:border-box}
  .bp .f{position:absolute;inset:2px;border-radius:50%;overflow:hidden;transform:rotate(45deg);background:#fff;display:grid;place-items:center;font:800 12px 'Bricolage Grotesque',sans-serif;color:#e0442a}
  .bp .f img{width:90%;height:90%;object-fit:contain}
  .bp.bp-soon{border-style:dashed}
  .bpw.on .bp{border-color:#f26b1d;transform:rotate(-45deg) scale(1.15);box-shadow:0 0 0 5px rgba(242,107,29,.3),-2px 2px 0 #1c140f}
  .bpl{position:absolute;left:50%;bottom:calc(100% + 24px);transform:translateX(-50%);background:#1c140f;color:#f8efdd;font:700 12.5px/1.25 Inter,sans-serif;padding:7px 10px;border-radius:10px;width:max-content;max-width:210px;white-space:normal;text-align:center;box-shadow:2px 2px 0 #f26b1d}
  .bpl .bpn{display:block;font:800 13.5px/1.2 'Bricolage Grotesque',sans-serif;color:#ffb547;margin-bottom:2px}
  .bpw.drop{animation:bpdrop .55s cubic-bezier(.3,1.6,.5,1) both}
  @keyframes bpdrop{from{transform:translateY(-46px);opacity:0}to{transform:none;opacity:1}}
  @media (prefers-reduced-motion:reduce){.bpw.drop{animation:none}}
  .mh-card{position:absolute;left:10px;right:10px;bottom:10px;z-index:600;display:grid;grid-template-columns:52px 1fr auto;gap:10px;align-items:center;background:#fff;border:2px solid #1c140f;border-radius:14px;padding:7px;box-shadow:3px 3px 0 #1c140f}
  .mh-card[hidden]{display:none}
  .lp-maphero.carded .leaflet-bottom{bottom:76px}
  .mh-card .ph{width:52px;height:52px;border-radius:10px;overflow:hidden;background:#fff;display:grid;place-items:center}
  .mh-card .ph img{width:100%;height:100%;object-fit:cover}.mh-card .ph img.lo{object-fit:contain;width:88%;height:88%}
  .mh-card b{display:block;font:800 15px/1.15 'Bricolage Grotesque',sans-serif}
  .mh-card .mt{font-size:12.5px;color:#6b5d50;margin-top:3px}.mh-card .mt a{color:#1c140f;font-weight:700;margin-left:6px}
  .mh-card button{align-self:start;border:0;background:none;font-size:1.4rem;line-height:1;color:#1c140f;padding:2px 6px;cursor:pointer}
  .mg{margin-top:40px}.mg h2{margin:0}.mg-sub{margin:8px 0 16px;font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.45rem;line-height:1.2;color:var(--tomato)}
  .mg-search{display:block;width:100%;box-sizing:border-box;font:inherit;font-size:1rem;padding:12px 14px;border:2px solid var(--ink);border-radius:10px;background:#fff;margin:6px 0 12px}
  .mg-label{font-size:.82rem;font-weight:600}
  .mg-t{width:100%;border-collapse:separate;border-spacing:0;overflow:clip;border:2px solid var(--ink);border-radius:10px;background:#fffaf0;font-size:.88rem;line-height:1.3}
  .mg-t th[scope=col]{text-align:left;padding:9px 8px;background:var(--ink);color:var(--paper);font-family:'Space Mono',monospace;font-size:.68rem;letter-spacing:.1em;text-transform:uppercase}
  .mg-t td,.mg-t tbody th{text-align:left;padding:9px 8px;border-bottom:1px solid #e3d5b8;vertical-align:top}
  .mg-t tbody tr>*{background:#fffaf0}
  .mg-t .lu-item{all:unset;cursor:pointer;font-weight:700;text-decoration:underline;text-decoration-color:rgba(28,20,15,.25);text-underline-offset:3px}
  .mg-t .lu-item:focus-visible{outline:3px solid var(--gold);outline-offset:2px}
  .mg-t .lu-item.on{color:var(--tomato)}
  .mg-t td.w{color:var(--ink-soft);font-size:.8rem}.mg-t td.d{color:#c23a20;font-weight:600}
  .mg-t.mg-collapsed tr.mg-extra{display:none}
  .mh-recenter{width:34px;height:34px;display:flex;align-items:center;justify-content:center;background:#fff;color:var(--ink);border:2px solid rgba(0,0,0,.25);border-radius:4px;cursor:pointer;padding:0}
  .mg-t tr[data-buy-row]{cursor:pointer}
  .mg-t tr[data-buy-row]:hover>*{background:#fdf0d8}
  .mg-t tr[data-buy-row]:focus-visible{outline:3px solid var(--gold);outline-offset:-3px}
  .mg-t .mg-go{font-weight:800;color:var(--ink);white-space:nowrap}
  .pick-line{margin:12px 0 4px;padding:10px 12px;border:2px solid var(--ink);border-radius:10px;background:#fff3dc;font-weight:600;line-height:1.35}
  .pick-line b{color:#c23a20}
  .pick-line[hidden]{display:none}
  .mg-t td.d.soon{color:var(--ink-soft);font-weight:400;font-style:italic}
  /* Photo pop-up (Dec 11) */
  dialog.cp{padding:0;border:2.5px solid var(--ink);border-radius:16px;background:#fffaf0;color:var(--ink);width:min(440px,calc(100vw - 28px));max-height:calc(100dvh - 40px);overflow:auto;box-shadow:6px 6px 0 var(--ink)}
  dialog.cp::backdrop{background:rgba(28,20,15,.55)}
  html.cp-on{overflow:hidden}
  .cp-x{position:absolute;top:10px;right:10px;z-index:2;width:40px;height:40px;border-radius:50%;border:2px solid var(--ink);background:#fffaf0;font-size:1.6rem;line-height:1;font-weight:700;color:var(--ink);cursor:pointer}
  .cp-ph{position:relative}
  .cp-ph #cpImg{display:block;width:100%;aspect-ratio:4/3;object-fit:cover;border-bottom:2px solid var(--ink)}
  .cp-lg{position:absolute;left:12px;bottom:-26px;width:56px;height:56px;border-radius:50%;background:#fff;border:2px solid var(--ink);object-fit:contain;padding:5px}
  .cp-body{padding:30px 20px 20px}
  .cp-body h3{margin:0;font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.45rem;line-height:1.15}
  .cp-area{margin:4px 0 0;color:var(--ink-soft);font-size:.9rem}
  .cp-deal{margin:14px 0 0;padding:12px 14px;border:2px solid var(--gold);border-radius:12px;background:#fff;font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.2rem;line-height:1.2}
  .cp-terms{margin:10px 0 0;padding-left:18px;font-size:.88rem;color:var(--ink-soft)}
  .cp-rv{margin:8px 0 0;font-size:.85rem;font-weight:600}
  .cp-buy{margin-top:16px}
  .cp-note{margin:8px 0 0;text-align:center;font-size:.85rem;color:var(--ink-soft)}
  .lp-cards{list-style:none;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px 12px}
  @media(min-width:700px){.lp-cards{grid-template-columns:repeat(3,minmax(0,1fr))}}
  .lp-card img{width:100%;aspect-ratio:7/6;height:auto;object-fit:cover;display:block;border-radius:10px;border:2px solid var(--ink)}
  .lp-ph{position:relative}
  a.lp-cardlink{display:block;color:inherit;text-decoration:none;-webkit-tap-highlight-color:transparent}
  a.lp-cardlink:active img{transform:scale(.98)}
  .lp-card img{transition:transform .12s ease}
  .lp-about .about2{margin-top:0}
  .lp-how ol{margin:12px 0 0;padding-left:1.4em;display:grid;gap:10px}
  .lp-how li{padding-left:4px}
  main #lineup + .lp-about{margin-top:40px}
  .lp-ph .rv{position:absolute;right:7px;bottom:7px;font-style:normal;font-size:.72rem;font-weight:600;line-height:1;color:#fff;background:rgba(28,20,15,.62);padding:5px 8px;border-radius:20px;white-space:nowrap}
  .lp-card b{display:block;font-weight:600;font-size:1rem;line-height:1.3;margin-top:8px}
  .lp-card span{display:block;font-size:.88rem;color:var(--ink-soft);margin-top:2px}
  .lp-count{margin-top:22px;font-size:1.05rem;color:var(--ink-soft)}
  .lp-ph .lg2{position:absolute;left:8px;top:8px;width:auto;height:auto;max-width:44%;max-height:46px;object-fit:contain;filter:drop-shadow(0 0 1.5px rgba(255,255,255,.95)) drop-shadow(0 0 1.5px rgba(255,255,255,.95)) drop-shadow(0 2px 4px rgba(0,0,0,.45))}
  .more-btn{display:flex;align-items:center;gap:10px;margin:26px auto 0;font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.15rem;color:var(--ink);background:#fffaf0;border:2.5px solid var(--ink);border-radius:999px;padding:12px 26px;box-shadow:4px 4px 0 var(--ink);cursor:pointer}
  .more-btn:active{transform:translate(2px,2px);box-shadow:2px 2px 0 var(--ink)}
  .more-btn .more-arrow{font-size:.9rem;transition:transform .2s}
  .more-btn.open .more-arrow{transform:rotate(180deg)}
  .more-cards{margin-top:24px}
  #moreDeals details.lp-all{margin-top:18px}
  .more-cta{margin-top:26px;padding:20px 18px;border:2.5px solid var(--ink);background:var(--paper-2, #fffaf2);text-align:center}
  .more-cta p{font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.3rem;margin-bottom:12px}
  .more-cta .pay-open{max-width:420px;margin:0 auto}
  /* Buy buttons (Will, Dec 7): a classic "Buy now" button that can't be missed. Bright orange with white
     text, rounded, a raised 3D edge and a soft glow, so it stands out from the cream page and the gold accents.
     Presses down on tap. A light shine sweeps across it every few seconds (off for reduce-motion users).
     Used for every buy button: the price box, "Ready to start saving?", the deals page and the sticky bar. */
  .ticket-btn{position:relative;overflow:hidden;flex-direction:row;align-items:center;justify-content:center;gap:12px;padding:19px 26px;width:100%;max-width:none;border:0;border-radius:14px;
    background:linear-gradient(180deg,#ff8a1f 0%,#f26a0a 55%,#e35d04 100%);color:#fff;text-align:center;
    box-shadow:0 6px 0 #a94300,0 12px 22px rgba(226,93,4,.38);transition:transform .12s ease,box-shadow .12s ease,filter .12s ease}
  .more-cta .ticket-btn{max-width:420px}
  .ticket-btn .tb-label{font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:clamp(1.45rem,6.2vw,1.65rem);line-height:1;color:#fff;white-space:nowrap;letter-spacing:.01em;text-shadow:0 1px 1px rgba(90,30,0,.45)}
  .ticket-btn .go{font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.5rem;line-height:1;color:#fff;text-shadow:0 1px 1px rgba(90,30,0,.45)}
  .ticket-btn:hover,.ticket-btn:focus-visible{transform:none;filter:brightness(1.06);box-shadow:0 6px 0 #a94300,0 14px 26px rgba(226,93,4,.45)}
  .ticket-btn:focus-visible{outline:3px solid var(--ink);outline-offset:3px}
  .ticket-btn:active{transform:translateY(5px);box-shadow:0 1px 0 #a94300,0 4px 10px rgba(226,93,4,.3)}
  .ticket-btn::after{content:'';position:absolute;top:0;bottom:0;left:-60%;width:40%;background:linear-gradient(100deg,rgba(255,255,255,0) 0%,rgba(255,255,255,.38) 50%,rgba(255,255,255,0) 100%);transform:skewX(-18deg);animation:bb-shine 4.5s ease-in-out 1.2s infinite;pointer-events:none}
  @keyframes bb-shine{0%{left:-60%}22%{left:130%}100%{left:130%}}
  @media (prefers-reduced-motion: reduce){.ticket-btn::after{animation:none;display:none}}
  .lp-count b{color:var(--ink)}
  main details.lp-all{border:none;margin-top:6px}
  details.lp-all summary{font-family:'Inter',sans-serif;font-weight:600;font-size:1rem;color:var(--tomato);text-decoration:underline;padding:8px 0}
  details.lp-all summary::after{content:''}
  details.lp-all .lu{margin-top:10px}
  .lp-map{margin-top:28px}.lp-map h3{margin:0 0 10px;font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.35rem}
  /* desktop: headline left, photo right (shown near its real size, so it stays sharp); everything below centered */
  @media(min-width:900px){
    .lp-top{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:56px;align-items:center;max-width:1140px;margin:0 auto;padding:56px 24px 8px}
    .lp-hero{order:2;height:auto;aspect-ratio:4/3;border:2.5px solid var(--ink);border-radius:16px;overflow:hidden;box-shadow:10px 10px 0 rgba(28,20,15,1);max-height:540px}
    .lp-head{order:1;padding:0}
    .lp-head .wrap{padding:0;max-width:none}
    main .lp-benefits{margin:40px 0 64px}
    main .lp-buy{max-width:620px;margin:40px auto 56px}
    .lp-benefits ul{grid-template-columns:repeat(3,minmax(0,1fr));gap:24px;text-align:left}
    .lp-benefits li{font-size:1.05rem;align-items:flex-start}
    #lineup h2,#buy h2,.lp-faq h2,.lp-count,details.lp-all summary{text-align:center}
  }
  /* phones: the BiteBook logo sits on top of the photo, fading into it */
  @media(max-width:700px){
    body.lp nav{position:absolute;left:0;right:0;background:linear-gradient(rgba(20,14,10,.72),rgba(20,14,10,0));border-bottom:0}
    body.lp nav .brand,body.lp nav .nav-link{color:#fff}
    body.lp nav a.nav-link[href="/news"]{display:none}
    /* logo with the white left page (Sam, Dec 7): shown as is over the photo, no color flip */
    body.lp nav .brand img{filter:drop-shadow(0 1px 2px rgba(0,0,0,.5))}
  }
  /* FAQ */
  details{border-top:2.5px solid var(--ink)}
  details:last-of-type{border-bottom:2.5px solid var(--ink)}
  summary{cursor:pointer;padding:18px 0;font-family:'Bricolage Grotesque',sans-serif;font-weight:700;font-size:1.15rem;list-style:none}
  summary::-webkit-details-marker{display:none}
  summary::after{content:'+';float:right;font-family:'Space Mono',monospace;color:var(--tomato)}
  details[open] summary::after{content:'–'}
  details p{margin:0 0 18px;color:var(--ink-soft);max-width:65ch}
  .note{font-size:.95rem;color:var(--ink-soft);margin-top:12px}
  .cities{display:flex;flex-direction:column;gap:12px;max-width:420px}
  .cities a{display:flex;align-items:center;justify-content:space-between;font-family:'Bricolage Grotesque',sans-serif;font-weight:700;font-size:1.3rem;border:2.5px solid var(--ink);padding:16px 20px;text-decoration:none;background:var(--tomato);color:var(--paper);box-shadow:5px 5px 0 rgba(28,20,15,1)}
  .cities a span{font-family:'Space Mono',monospace;font-size:.8rem}
  .card{background:var(--paper);border:2.5px solid var(--ink);box-shadow:10px 10px 0 rgba(28,20,15,1);padding:24px;line-height:1.6}
  .card p+p{margin-top:12px}
  .share{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-top:16px}
  .share a,.share button{display:flex;align-items:center;justify-content:center;font-family:'Bricolage Grotesque',sans-serif;font-weight:700;font-size:1.02rem;border:2.5px solid var(--ink);padding:13px 16px;text-decoration:none;background:var(--gold);color:var(--ink);cursor:pointer;box-shadow:5px 5px 0 rgba(28,20,15,1)}
  .share .main{background:var(--tomato);color:var(--paper)}
  .others{font-size:1rem}
  .others a{font-weight:600}
  .sticky{position:fixed;left:0;right:0;bottom:0;padding:10px 16px calc(10px + env(safe-area-inset-bottom));background:var(--paper);border-top:2.5px solid var(--ink);display:none;z-index:40}
  .sticky a{display:flex;justify-content:center;gap:12px;align-items:center;font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.3rem;border:0;border-radius:12px;padding:14px 18px;text-decoration:none;background:linear-gradient(180deg,#ff8a1f 0%,#f26a0a 55%,#e35d04 100%);color:#fff;text-shadow:0 1px 1px rgba(90,30,0,.45);box-shadow:0 4px 0 #a94300}
  .sticky a:active{transform:translateY(3px);box-shadow:0 1px 0 #a94300}
  .sticky.on{display:block}
  body.has-sticky{padding-bottom:80px}
    /* bigger screens use the buy button in the top menu instead of the bottom bar */
  @media(min-width:701px){.sticky,.sticky.on{display:none}body.has-sticky{padding-bottom:0}}
  @media(max-width:860px){.steps{grid-template-columns:1fr}.hero{padding:40px 0 26px}}
  /* footer (same as homepage) */
  footer{padding:52px 0 40px;border-top:2.5px solid var(--ink)}
  .foot-in{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;flex-wrap:wrap}
  .foot-brand{font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.3rem;display:flex;align-items:center;gap:9px}
  .foot-brand .dot{width:14px;height:14px;background:var(--tomato);border-radius:50%;border:2.5px solid var(--ink)}
  .foot-note{font-size:.9rem;color:var(--ink-soft);max-width:40ch;margin-top:10px}
  .foot-note a{text-decoration:underline}
</style>
</head>
<body${bodyClass ? ` class="${bodyClass}"` : ''}>
<nav>
  <div class="nav-in">
    <a class="brand" href="/"><img src="/brand/logo-mark-white.png" alt="" width="40" height="30" style="height:30px;width:auto;display:block;flex:none">BiteBook</a>
    <div class="nav-links">
      ${locations ? `<div class="nav-dropdown" id="locationsDropdown">
        <button class="nav-link" id="locationsToggle" type="button">Locations <span class="caret">▾</span></button>
        <div class="dropdown-menu"><a href="/denver">Denver</a><a href="/nashville">Nashville</a><a href="/phoenix">Phoenix</a></div>
      </div>` : ''}
      <a class="nav-link" href="/news">News &amp; Updates</a>
    </div>
    ${navCta ? `<a class="nav-cta" href="#buy">${esc(navCta)} <span class="go">→</span></a>` : `<div class="event-pill">${esc(ev.name)} · ${esc(ev.datesLabel)}</div>`}
  </div>
</nav>
${body}
<footer>
  <div class="wrap foot-in">
    <div>
      <div class="foot-brand"><img src="/brand/logo-mark-white.png" alt="" width="32" height="24" style="height:24px;width:auto;display:block;flex:none">BiteBook</div>
      <p class="foot-note">Local food events that fill dining rooms and help hungry people find their next favorite spot.</p>
    </div>
    <div>
      <p class="foot-note">Questions? <a href="mailto:${esc(SUPPORT_EMAIL)}">${esc(SUPPORT_EMAIL)}</a><br><a href="/terms">Terms</a></p>
    </div>
  </div>
</footer>
<script>
  (function () {
    var d = document.getElementById('locationsDropdown'), t = document.getElementById('locationsToggle');
    if (!d || !t) return;
    t.addEventListener('click', function (e) { e.stopPropagation(); d.classList.toggle('open'); });
    document.addEventListener('click', function () { d.classList.remove('open'); });
  })();
</script>
${scripts}${body.includes('class="co-left"') ? DAYS_LEFT_JS : ''}
</body>
</html>`;
}

function pickerPage(ev) {
  const links = ev.cities.map((id) => CITIES[id]).map((c) => `<a href="/${ev.slug}/${c.id}">${esc(c.name)} <span>GET YOUR PASS →</span></a>`).join('');
  return shell({
    title: `${ev.name} · BiteBook`,
    desc: `${ev.name}: one pass, a VIP perk at ${ev.id === 'coffee' ? 'local coffee shops' : 'local restaurants'} near you. ${ev.datesLabel}.`,
    ev, url: `${WWW}/${ev.slug}`,
    body: `<header class="hero"><div class="wrap narrow">
  <div class="eyebrow">BiteBook presents</div>
  <h1>${esc(ev.name)}.<br><span class="swap">One pass.</span></h1>
  <div class="dates">${esc(ev.datesLabel)}</div>
  <p class="lede">One pass. A VIP perk at ${ev.id === 'coffee' ? 'local coffee shops' : 'local restaurants'} all over your area. Pick your city to get yours.</p>
</div></section>
<main><div class="wrap narrow"><div class="cities">${links}</div></div></main>`,
  });
}

// "Sunday, Jan 31" while an event is on pre-order (passes are emailed that day, lib/config.js bookSendTime); '' after
const preorderDay = (ev, city) => (new Date() < bookSendTime(city.id, ev.id) ? bookSendLabel(city.id, ev.id) : '');
const EARLY_SPOTS = 10;
const isEarly = (ev, city, list) => todayIn(city.tz) < ev.startDate && list.length < EARLY_SPOTS;

function faqItems(ev, city) {
  // Will's answers (Dec 9)
  const dates = String(ev.datesLabel).replace(/,\s*\d{4}/g, '');
  const mail = `<a href="mailto:${esc(SUPPORT_EMAIL)}">${esc(SUPPORT_EMAIL)}</a>`;
  const ig = city?.instagram ? `<a href="https://www.instagram.com/${esc(city.instagram)}/" target="_blank" rel="noopener">@${esc(city.instagram)}</a>` : '';
  const items = [
    ['When do I get it?', `${preorderDay(ev, city) ? `This is a pre-order. You get a confirmation email right away, and your pass comes by email ${esc(preorderDay(ev, city))}, the day before the event starts.` : 'Right away. We email you a link to your book as soon as you buy.'} These coupons are for ${esc(ev.name)}, ${esc(dates)}. We run a new event every month, with new coupons.`],
    ['Can I share it or give it as a gift?', 'Yes. Each coupon has its own QR code and works once, no matter who uses it. Share the book with family and friends.'],
    ['Do you do events like this often?', 'Yes, every month. Most months feature a different food or menu item, so there’s lots of variety. Some events may come back once a year. BiteBook buyers also get exclusive discounts.'],
    ['What if I change my mind?', `How dare you? Just kidding. Email ${mail} and we’ll refund you. No worries, we’ve tried diets too.`],
    ['How do I reach you?', `${ig ? `DM us on Instagram at ${ig}, email` : 'Email'} ${mail}, or reply to any BiteBook email.`],
  ];
  return items.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${a}</p></details>`).join('');
}

// More deal cards for "See More Deals" (Will, Dec 3): every other restaurant with a deal and its own photo
// (BiteBook Restaurant Photos sheet; no shared placeholder photos), best-known first (Google reviews).
function moreCards(cityId, groups, photos, featured) {
  const seen = new Set(featured.map((c) => nameKey(c.name)));
  return (groups || [])
    .filter((g) => g.deal && !seen.has(nameKey(g.name)))
    .map((g) => ({ g, ph: wingPhoto(cityId, g, photos) }))
    .filter((x) => x.ph && x.ph.own && !x.ph.placeholder)
    .sort((a, b) => (b.g.reviews || 0) - (a.g.reviews || 0) || a.g.name.localeCompare(b.g.name))
    .map(({ g, ph }) => ({ img: ph.img, pos: ph.pos, name: g.name, deal: g.deal, area: g.area || '', reviews: g.reviews || 0, value: Number(g.value) || 0, logo: g.logo || logoFor(cityId, [g.name, g.sheetName]) }));
}

// Best deals first (Will, Dec 8): every restaurant with its own wing photo, ranked by the deal's dollar value
// (backend sheet DealValue), then Google reviews. The first 6 are the photo cards on the buy page; the rest follow
// in the same order, so weaker deals sit at the bottom. Hand-picked photos/crops from FEATURED are still used.
export const byDealValue = (a, b) => (Number(b.value) || 0) - (Number(a.value) || 0) || (b.reviews || 0) - (a.reviews || 0) || String(a.name).localeCompare(String(b.name));
function rankedCards(cityId, groups, photos) {
  const featured = featuredCards(cityId, groups || []);
  return featured.concat(moreCards(cityId, groups || [], photos, featured)).sort(byDealValue);
}

// "How it works" (Will, Dec 9): a swipeable, step-by-step guide on every buy page, written in plain full
// sentences. Matches how it really works: Stripe checkout -> "You're in" email with the book link right away ->
// the book again (with a PDF) at kickoff -> tell the server -> they scan the QR and slide to redeem, once per spot.
function howItWorks({ ev, spots, priceLabel, names = [], started = false, sendDay = '' }) {
  // Will's steps (Dec 9): little text, one icon each. Dec 16: dropped "Tell your server" and "Be a good BiteBooker" (6 steps)
  const dates = String(ev.datesLabel).replace(/,\s*\d{4}/g, '');
  const ico = (d) => `<svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const steps = [
    ['<path d="M2 4h7a3 3 0 0 1 3 3v14a2 2 0 0 0-2-2H2z"/><path d="M22 4h-7a3 3 0 0 0-3 3v14a2 2 0 0 1 2-2h8z"/>', 'Buy the BiteBook', sendDay ? `You’ll get a confirmation right away. Your pass comes by email ${esc(sendDay)}.` : 'Check your email. We’ll send you the book.'],
    ['<path d="M12 22s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/>', 'Visit a restaurant', spots ? `Any of the ${spots} in your book.` : 'Any restaurant in your book.'],
    ['<path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h-3zM18 18h3v3h-3z"/>', 'Show the QR code', `Your server scans it and slides to redeem. Each coupon is redeemable once during the event dates, ${esc(dates)}.`],
    ['<path d="M7 2v8a2 2 0 0 0 4 0V2M9 10v12"/><path d="M17 22V2c-2 1-3 4-3 7h3"/>', 'Enjoy your meal', 'And the savings that come with it.'],
    ['<path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>', 'How was it?', 'We’ll follow up after your meal. Just reply by email or text to tell us how it went.'],
    ['<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>', 'Save again next month', 'New BiteBook events every month. We’ll email you when the next one opens.'],
  ];
  const total = steps.length;
  return `<section class="hw" aria-labelledby="hwH">
  <div class="hw-head"><div><h2 id="hwH">How it works</h2><p class="hw-sub">Swipe to see each step →</p></div>
    <div class="hw-arrows"><button type="button" class="hw-prev" aria-label="Previous step">←</button><button type="button" class="hw-next" aria-label="Next step">→</button></div></div>
  <ol class="hw-track" id="hwTrack">${steps.map(([d, t, sub], i) => `<li class="hw-card"><div class="hw-ico">${ico(d)}</div><div class="hw-n">${i + 1}</div><h3>${t}</h3><p>${sub}</p></li>`).join('')}</ol>
  <div class="hw-dots" aria-hidden="true">${steps.map((_, i) => `<span${i ? '' : ' class="on"'}></span>`).join('')}</div>
</section>
<script>(function(){var t=document.getElementById('hwTrack');if(!t)return;var d=t.parentNode.querySelectorAll('.hw-dots span'),c=t.children;
function step(){return c.length>1?c[1].offsetLeft-c[0].offsetLeft:t.clientWidth}
function upd(){var i=Math.round(t.scrollLeft/step());for(var k=0;k<d.length;k++)d[k].className=k===i?'on':''}
t.addEventListener('scroll',function(){requestAnimationFrame(upd)},{passive:true});
t.parentNode.querySelector('.hw-prev').onclick=function(){t.scrollBy({left:-step(),behavior:'smooth'})};
t.parentNode.querySelector('.hw-next').onclick=function(){t.scrollBy({left:step(),behavior:'smooth'})};})();</script>`;
}

// dm = a follower's personal Instagram DM link (getbitebook.com/f/<code>, lib/dmlinks.js): same page, but the
// follower top section + "Followers only" stamp (Will, Dec 4), the follower price, and no Meta pixel at all.
// story = the restaurant tag of an Instagram story link (getbitebook.com/s/<city>/<restaurant>, lib/storylinks.js):
// same page at the story price (Will, Dec 5: 25% off), a "Local special" stamp (Will: customers see "Local special"; we track it as story posts), and no Meta pixel (like the follower page).
function cityPage(ev, city, live, photos, dm = null, story = null, layout = '') {
  const st = !dm && story != null;
  const special = !!dm || st;
  const pk = process.env.STRIPE_PUBLISHABLE_KEY || '';
  const price = money(ev.priceCents);
  const full = money(fullPriceCents(ev)); // crossed out next to any offer price ($29.99 while the list price is set)
  // A crossed-out price only when someone really pays less than it: a free pass, or an offer below today's price (Will, Dec 27)
  const showWas = isFreeDm(dm) || [spinPriceCents(ev), ...(dm ? [followerPriceCents(ev, dm)] : []), ...(st ? [storyPriceCents(ev)] : [])].some((c) => c < fullPriceCents(ev));
  const spinPrice = money(spinPriceCents(ev));
  const dmPrice = dm ? (isFreeDm(dm) ? 'Free' : money(followerPriceCents(ev))) : st ? money(storyPriceCents(ev)) : '';
  const startIso = eventWindow(city.id, ev.id).start.toISOString();
  const endIso = eventWindow(city.id, ev.id).end.toISOString();
  // Holiday gift line until giftLineUntil (city's local date), then the after-holiday line
  const gift = ev.giftLine && (!ev.giftLineUntil || todayIn(city.tz) <= ev.giftLineUntil)
    ? `🎁 ${ev.giftLine}` : (ev.giftLineAfter ? `👯 ${ev.giftLineAfter}` : '');
  const others = ev.cities.filter((id) => id !== city.id).map((id) => `<a href="/${ev.slug}/${id}">${esc(CITIES[id].region || CITIES[id].name)}</a>`).join(' · ');

  // Headline value ("$200+ in wing deals"): set by hand in config.js (valueByCity), or the backend sheet's
  // DealValue column (lib/sheet.js); lib/signups.js estimate if the sheet can't be read.
  const est = Math.floor((live?.stats.value || (ev.id === 'wings' ? estimatedValue(city.id) : 0)) / 10) * 10;
  const value = ev.valueByCity?.[city.id] || (est >= 50 ? `$${est}+` : '');
  // Lineup: every restaurant that has signed up (confirmed or not) from the backend sheet (lib/sheet.js),
  // shown as a clickable map with a list beside it. Restaurants with a deal come first.
  const shown = (live ? live.locations : (ev.id === 'wings' ? signupsFor(city.id) : []))
    .slice().sort((a, b) => (!a.deal - !b.deal) || a.name.localeCompare(b.name));
  const mapped = shown.filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng));
  const row = (r, i) => `<li><button type="button" class="lu-item" data-i="${i}"${Number.isFinite(r.lat) ? '' : ' data-nomap'}>
      <span class="lu-name">${esc(r.name)}</span>
      <span class="lu-area">${esc(r.area || '')}</span>
      <span class="lu-deal${r.deal ? '' : ' soon-deal'}"><b class="lu-tag">DEAL:</b> ${esc(r.deal || 'Being finalized')}</span>
    </button></li>`;
  // Email "heads-up when new restaurants join": a quiet line at the bottom of the page, not a big box
  const notify = `<form class="notify2" id="notify"><label for="notifyEmail">Want a heads-up when new restaurants join?</label>
        <span class="row"><input type="email" id="notifyEmail" name="email" required placeholder="Your email"><button type="submit">Notify me</button></span></form>
        <div id="notifyMsg" class="note" role="status"></div>`;
  // Map-first version (Will, Dec 9; ?layout=map): the live map is the top picture instead of a wing photo
  const mapFirst = layout === 'map' && mapped.length > 0 && !isEarly(ev, city, shown);
  const lineup = mapFirst ? '' : shown.length
    ? `<div class="lu${mapped.length ? '' : ' nomap'}">
         ${mapped.length ? '<div id="map" aria-label="Map of participating restaurants"></div>' : ''}
         <div class="lu-side">
           <input type="search" id="luSearch" class="lu-search" placeholder="Search restaurants or towns" aria-label="Search restaurants or towns">
           <ul class="lu-list" id="luList">${shown.map(row).join('')}</ul>
           <p class="lu-empty" id="luEmpty" hidden>No matches. Try another name or town.</p>
         </div>
       </div>
       <p class="fine">${est ? 'Savings are estimated from typical local menu prices; restaurants still finalizing their deal count at the average deal. ' : ''}Final deals and fine print are in your book.</p>`
    : `<p class="sub">Restaurants are being announced now. Every spot that joins shows up in your book automatically.</p>`;

  // Payment form first; "Have a promo code?" sits under it (Will, Dec 2: fewer things in the way of paying).
  // When the link carries a code or a spin offer, the script moves the box back above the form so its message shows.
  const buy = pk
    ? `<div id="checkout"><div class="loading">Loading secure checkout…</div></div><div id="err" class="err" role="alert"></div>
       <details class="promo promo-low" id="promo"${special ? ' hidden' : ''}><summary>Have a promo code?</summary>
        <form id="promoForm"><input name="code" id="promoInput" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Enter code" aria-label="Promo code"><button type="submit">Apply</button></form>
        <div id="promoMsg" class="applied" role="status"></div></details>`
    : `<div class="card"><b>Books go on sale very soon.</b> Check back shortly!</div>`;

  const head = mapped.length ? '<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css">' : '';
  const scripts = `${pk ? '<script src="https://js.stripe.com/v3/"></script>' : ''}
${mapped.length ? '<script src="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js"></script>' : ''}
<script>
(function () {
  var q = new URLSearchParams(location.search);
  // Where the buyer came from. Meta ads add utm_source={{site_source_name}} (fb/ig), utm_content={{ad.id}} and
  // utm_campaign={{campaign.id}}, so each direct sale traces to the exact ad: "fb|a<ad id>|c<campaign id>" (same as the spin page)
  var source = q.get('src') || ((q.get('utm_source') || '') +
    (q.get('utm_content') ? '|a' + q.get('utm_content') : '') + (q.get('utm_campaign') ? '|c' + q.get('utm_campaign') : ''));
  source = source.replace(/[^\\w|.:-]/g, '').slice(0, 70);
  var dmCode = ${JSON.stringify(dm ? dm.code : '')};
  var storyT = ${JSON.stringify(st ? story : '')};
  var start = new Date(${JSON.stringify(startIso)}), end = new Date(${JSON.stringify(endIso)});
  var item = { content_type: 'product', content_ids: [${JSON.stringify(`${ev.id}-${city.id}`)}], content_name: ${JSON.stringify(`${ev.name} Book · ${city.name}`)}, value: ${(ev.priceCents || 0) / 100}, currency: 'USD' };
  if (window.bbTrack) bbTrack('ViewContent', item);
  // Countdown
  var cd = document.getElementById('countdown');
  if (cd) {
    var now = new Date(), days = Math.ceil((start - now) / 864e5);
    if (now >= end) cd.textContent = 'This event has ended';
    else if (now >= start) cd.textContent = 'Happening now · ends ${esc(ev.endLabel)}';
    else cd.textContent = days <= 1 ? 'Kicks off tomorrow' : 'Kicks off in ' + days + ' days';
  }
  // Sticky "get my pass" bar on phones (bigger screens have the button in the top menu)
  var sticky = document.getElementById('sticky'), buy = document.getElementById('buy');
  if (sticky && buy && 'IntersectionObserver' in window) {
    document.body.classList.add('has-sticky');
    // Show it once the big top button has scrolled away, and hide it while the checkout itself is on screen
    var heroBtn = document.querySelector('.btn-big'), heroOn = !!heroBtn, buyOn = false;
    function upd() { sticky.classList.toggle('on', !heroOn && !buyOn); }
    new IntersectionObserver(function (es) { buyOn = es[0].isIntersecting; upd(); }, { rootMargin: '0px 0px -40% 0px' }).observe(buy);
    if (heroBtn) new IntersectionObserver(function (es) { heroOn = es[0].isIntersecting; upd(); }).observe(heroBtn);
  }
  // Wing photo taps go to the deals page; keep the ad's tracking tags (utm_*) on the link so a sale still traces to the ad
  if (location.search) Array.prototype.forEach.call(document.querySelectorAll('a[data-deals]'), function (a) { a.href = a.pathname + location.search + a.hash; });
  // "Tell me when restaurants are announced"
  var nf = document.getElementById('notify');
  if (nf) nf.addEventListener('submit', async function (e) {
    e.preventDefault();
    var msg = document.getElementById('notifyMsg'), btn = nf.querySelector('button');
    btn.disabled = true;
    try {
      var r = await fetch('/api/notify', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: nf.email.value, event: ${JSON.stringify(ev.id)}, city: ${JSON.stringify(city.id)}, source: source }) });
      if (!r.ok) throw new Error();
      nf.style.display = 'none'; msg.textContent = "You're on the list! We'll email you when new restaurants join.";
    } catch (_) { btn.disabled = false; msg.textContent = 'That didn’t go through. Please try again.'; }
  });
${shown.length ? `  // Lineup: map + list. Click a restaurant to find it on the map, or a pin to find it in the list.
  try {
    // p = the restaurant's own wing photo for its map pop-up (Will, Dec 9), when it has one
    var pts = ${JSON.stringify(shown.map((r) => { const ph = ownWingPhoto(city.id, r, photos); return { n: r.name, d: r.deal || 'Being finalized', a: r.area || '', lat: r.lat, lng: r.lng, p: ph ? ph.img : '', pp: ph ? ph.pos : '', lg: logoSrc(city.id, [r.name, r.sheetName], r.logo) || '', s: r.deal ? 0 : 1 }; }))};
    var items = Array.prototype.slice.call(document.querySelectorAll('.lu-item'));
    var markers = [], m = null, sel = -1, hid = {}, first = true;
    var hero = !!document.querySelector('.lp-maphero'), card = document.getElementById('mhCard');
    var chip = document.querySelector('.mh-chip'), tip = document.querySelector('.mh-tip');
    // Phones (Sam, Dec 16): the count sits in the logo bar, above its dark fade, so it reads white, not dimmed
    try { var nv = document.querySelector('nav'); if (chip && nv && window.matchMedia('(max-width: 760px)').matches) nv.appendChild(chip); } catch (_) {}
    function escH(x) { return String(x).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
    function ini(n) { return n.replace(/^The /, '').split(/\\s+/).filter(function (w) { return /^[A-Za-z]/.test(w); }).slice(0, 2).map(function (w) { return w[0]; }).join('').toUpperCase(); }
    // Logo pins (Will, Dec 16, from the map preview): logos grow as you zoom in; the tapped pin shows its deal above it
    // Zoomed in past the starting view, pins are 15% bigger so logos read clearer (Will, Dec 16); the starting view stays as is
    var z0 = null;
    function size() { var z = m.getZoom(), s = z >= 13 ? 56 : z >= 12 ? 44 : z >= 11 ? 36 : 30; return z0 != null && z > z0 ? Math.round(s * 1.15) : s; }
    function icon(i) {
      var p = pts[i], s = size(), on = i === sel;
      var f = p.lg ? '<img src="' + escH(p.lg) + '" alt="">' : escH(ini(p.n));
      var dl = first ? ' drop" style="animation-delay:' + Math.round(Math.random() * 160) + 'ms' : '';
      return L.divIcon({ className: '', iconSize: [s, s], iconAnchor: [s / 2, Math.round(s * 1.21)],
        html: '<div class="bpw' + (on ? ' on' : '') + dl + '"><div class="bp' + (p.s ? ' bp-soon' : '') + '" style="width:' + s + 'px;height:' + s + 'px"><span class="f">' + f + '</span></div>' +
          (on ? '<b class="bpl"><span class="bpn">' + escH(p.n) + '</span>' + escH(p.s ? 'Deal coming soon' : p.d) + '</b>' : '') + '</div>' });
    }
    function redraw(i) { if (markers[i]) { markers[i].setIcon(icon(i)); markers[i].setZIndexOffset(i === sel ? 1000 : 0); markers[i].setOpacity(hid[i] ? 0.25 : 1); } }
    function showCard(i) {
      if (!card) return;
      var hb = card.parentNode;
      if (i < 0) { card.hidden = true; hb.classList.remove('carded'); if (tip) tip.hidden = false; if (chip) chip.hidden = false; return; }
      var p = pts[i];
      card.innerHTML = '<div class="ph">' + (p.p ? '<img src="' + escH(p.p) + '" alt=""' + (p.pp ? ' style="object-position:' + escH(p.pp) + '"' : '') + '>' : p.lg ? '<img class="lo" src="' + escH(p.lg) + '" alt="">' : '') + '</div>' +
        '<div><b>' + escH(p.n) + '</b>' + (p.a ? '<div class="mt">' + escH(p.a) + '</div>' : '') + '</div>' + // no Directions link: it sends people off the page (Will, Dec 16)
        '<button type="button" aria-label="Close">×</button>';
      card.querySelector('button').onclick = function () { pick(-1, true); };
      card.hidden = false; hb.classList.add('carded'); if (tip) tip.hidden = true; if (chip) chip.hidden = true;
    }
    // Keep the tapped pin's deal label on screen (away from the top corner and the card at the bottom)
    function fit(i) {
      var box = document.getElementById('map').getBoundingClientRect(), lab = document.querySelector('.bpl'), dx = 0, dy = 0;
      if (!lab) return;
      var r = lab.getBoundingClientRect(), top = box.top + (hero ? 110 : 10), pt = m.latLngToContainerPoint(markers[i].getLatLng());
      if (r.top < top) dy = r.top - top; else if (card && pt.y > box.height - 100) dy = pt.y - (box.height - 100);
      if (r.left < box.left + 8) dx = r.left - box.left - 8; else if (r.right > box.right - 8) dx = r.right - box.right + 8;
      if (dx || dy) m.panBy([dx, dy]);
    }
    function pick(i, fromMap) {
      var old = sel; sel = i;
      items.forEach(function (el) { el.classList.toggle('on', i >= 0 && +el.dataset.i === i); });
      if (m) { redraw(old); redraw(i); }
      if (i < 0) { showCard(-1); return; }
      showCard(i);
      var el = items[i];
      if (fromMap && el) { var list = document.getElementById('luList'); if (list && list.tagName === 'UL') list.scrollTop = el.parentNode.offsetTop - 8; }
      if (!m || !markers[i]) return;
      if (!fromMap) {
        if (window.matchMedia('(max-width: 760px)').matches) document.getElementById('map').scrollIntoView({ behavior: 'smooth', block: 'center' });
        m.setView(markers[i].getLatLng(), Math.max(m.getZoom(), 13), { animate: false });
      }
      fit(i);
    }
    function initMap() {
      if (m || !window.L || !document.getElementById('map')) return;
      m = L.map('map', { scrollWheelZoom: false });
      // No "Leaflet" link under the map (Will, Dec 11): people tapped it thinking it was the "Tap a pin" button and left the page.
      // The OpenStreetMap credit stays (required), as plain text.
      m.attributionControl.setPrefix(false);
      if (hero) m.zoomControl.setPosition('bottomright'); // the logo sits over the top-left corner
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '&copy; OpenStreetMap contributors' }).addTo(m);
      var b = [];
      m.on('click', function () { if (sel >= 0) pick(-1, true); });
      pts.forEach(function (p, i) {
        if (typeof p.lat !== 'number') return;
        markers[i] = L.marker([p.lat, p.lng], { title: p.n, riseOnHover: true });
        b.push([p.lat, p.lng]);
      });
      // Open centered in the part of the map below the logo bar (Sam, Dec 16), not under it
      var navH = 0;
      if (hero) { var nv = document.querySelector('nav'); if (nv) navH = Math.max(0, Math.round(nv.getBoundingClientRect().bottom - document.getElementById('map').getBoundingClientRect().top)); }
      var fitOpts = { paddingTopLeft: [30, 30 + navH], paddingBottomRight: [30, hero ? 50 : 30], maxZoom: 13 };
      m.fitBounds(b, fitOpts);
      z0 = m.getZoom();
      markers.forEach(function (mk, i) {
        if (!mk) return;
        mk.setIcon(icon(i)).addTo(m);
        mk.on('click', function () { pick(sel === i ? -1 : i, true); });
      });
      first = false;
      m.on('zoomend', function () { markers.forEach(function (mk, i) { if (mk) mk.setIcon(icon(i)); }); });
      // Recenter button (Will, Dec 9): back to the whole area
      {
        var Re = L.Control.extend({ options: { position: 'bottomright' }, onAdd: function () {
          var btn = L.DomUtil.create('button', 'mh-recenter'); btn.type = 'button'; btn.setAttribute('aria-label', 'Show all restaurants');
          btn.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2" fill="currentColor"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4"/></svg>';
          L.DomEvent.disableClickPropagation(btn);
          L.DomEvent.on(btn, 'click', function () { pick(-1, true); m.fitBounds(b, fitOpts); });
          return btn; } });
        new Re().addTo(m);
      }
    }
    var moreBtn = document.getElementById('moreBtn'), moreBox = document.getElementById('moreDeals'), moreLbl = document.getElementById('moreLbl');
    function setMore(open) {
      if (!moreBtn) return;
      moreBox.hidden = !open; moreBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      moreBtn.classList.toggle('open', open); moreLbl.textContent = open ? 'See Fewer Deals' : 'See More Deals';
    }
    if (moreBtn) moreBtn.addEventListener('click', function () { setMore(moreBox.hidden); });
    if (location.hash === '#all') setMore(true);
    // Follower / story pages: a tap on a wing photo opens "See More Deals" right here (keeps the special price)
    document.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a[data-more]');
      if (!a) return;
      e.preventDefault(); setMore(true);
      document.getElementById('moreDeals').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    var all = document.getElementById('all');
    // links to /<event>/<city>#all (e.g. "+ N more spots" on the spin pop-up) open the full list
    if (all && location.hash === '#all') all.open = true;
    if (all && all.tagName === 'DETAILS') { all.addEventListener('toggle', function () { if (all.open) initMap(); }); if (all.open) initMap(); } else initMap();
    items.forEach(function (el) {
      if (el.classList.contains('mg-name')) return; // deals table rows open the payment form (see openPayFor below)
      el.addEventListener('click', function () { pick(+el.dataset.i, false); });
    });
    var sb = document.getElementById('luSearch'), empty = document.getElementById('luEmpty');
    var mgT = document.getElementById('mgT'), mgMore = document.getElementById('mgMore');
    if (mgMore) mgMore.addEventListener('click', function () { mgT.classList.remove('mg-collapsed'); mgMore.hidden = true; });
    if (sb && mgT) sb.addEventListener('input', function () { if (sb.value.trim()) { mgT.classList.remove('mg-collapsed'); if (mgMore) mgMore.hidden = true; } });
    if (sb) sb.addEventListener('input', function () {
      var q = sb.value.trim().toLowerCase(), any = false;
      items.forEach(function (el, i) {
        var p = pts[+el.dataset.i], hit = !q || (p.n + ' ' + p.a + ' ' + p.d).toLowerCase().indexOf(q) > -1;
        var tr = el.closest('tr'); (tr || el.parentNode).hidden = !hit; if (hit) any = true;
        hid[+el.dataset.i] = !hit; if (markers[+el.dataset.i]) markers[+el.dataset.i].setOpacity(hit ? 1 : 0.25);
      });
      empty.hidden = any;
    });
  } catch (_) {}
` : ''}${pk ? `  // Stripe checkout, shown right on the page (loads when the buy section comes near the screen)
  var box = document.getElementById('checkout'), err = document.getElementById('err'), started = false, current = null;
  // Promo code: from the link (?code=NASHWINGS50) or typed into "Have a promo code?"
  var promoCode = String(q.get('code') || q.get('promo') || '').trim().toUpperCase();
  // Spin-winner discount link from the spinner page (?offer=<their free coupon id>), checked on the server
  var spinOffer = String(q.get('offer') || '').trim();
  // Spin-page card link (?sc=1, Will, Dec 8): came from a "You could win" card on the spin page via the deals page.
  // Spin price without a coupon (the server decides; see lib/shop/checkout.js).
  var spinCard = q.get('sc') === '1' && !dmCode && !storyT;
  var promoBox = document.getElementById('promo'), promoForm = document.getElementById('promoForm'),
      promoInput = document.getElementById('promoInput'), promoMsg = document.getElementById('promoMsg');
  // Spin winners arriving with ?offer= see the spin price right away (headline, buttons, price, top bar);
  // if the server doesn't accept the offer, it switches back to the regular price.
  function spinPrice(on) {
    Array.prototype.forEach.call(document.querySelectorAll('.pp'), function (n) { n.textContent = on ? ${JSON.stringify(spinPrice)} : ${JSON.stringify(price)}; });
    Array.prototype.forEach.call(document.querySelectorAll('.price2 .was, .co-price .was'), function (n) { n.hidden = !on; });
    var nav = document.querySelector('.nav-cta');
    if (nav && nav.firstChild && nav.firstChild.nodeType === 3) nav.firstChild.nodeValue = nav.firstChild.nodeValue.replace(on ? ${JSON.stringify(price)} : ${JSON.stringify(spinPrice)}, on ? ${JSON.stringify(spinPrice)} : ${JSON.stringify(price)});
  }
  if (spinOffer || spinCard) spinPrice(true);
  if (promoCode || spinOffer || spinCard) { promoBox.classList.remove('promo-low'); box.parentNode.insertBefore(promoBox, box); }
  // Collapsed payment form (Will, Dec 2): the box shows price + one button, so the wing photos sit right below it.
  // The Stripe form still loads in the background, so it opens instantly.
  // Without the script the form simply stays open (safe default); the script collapses it.
  var payWrap = document.getElementById('paywrap'), payOpenBox = document.getElementById('payOpenBox');
  if (payWrap && payOpenBox) { payWrap.classList.add('shut'); payOpenBox.hidden = false; }
  function openPay(scroll) {
    if (!payWrap || !payWrap.classList.contains('shut')) return;
    payWrap.classList.remove('shut'); if (payOpenBox) payOpenBox.hidden = true;
    if (!started) load();
    if (scroll) setTimeout(function () { document.getElementById('buy').scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 30);
  }
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href="#buy"]');
    if (!a || !payWrap) return;
    e.preventDefault();
    if (payWrap.classList.contains('shut')) openPay(true);
    else document.getElementById('buy').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  // Deals table (Sam, Dec 16): a tap on any row opens the payment form with "<deal> at <restaurant> + N more deals
  // for <price>". The price is read off the page at tap time, so it is whatever price this visitor is being shown.
  var pickLine = document.getElementById('pickLine');
  function openPayFor(tr) {
    if (!payWrap) return;
    if (pickLine) {
      var n = tr.getAttribute('data-n') || '', d = tr.getAttribute('data-d') || '';
      var pp = document.querySelector('#buy .pp'), pr = pp ? pp.textContent.trim() : '';
      var others = ${Math.max(0, shown.length - 1)};
      pickLine.textContent = '';
      var b = document.createElement('b'); b.textContent = d ? d + ' at ' + n : n;
      pickLine.appendChild(b);
      pickLine.appendChild(document.createTextNode((others ? ' + ' + others + ' more deals' : '') + (pr ? ' for ' + pr : '')));
      pickLine.hidden = false;
    }
    if (payWrap.classList.contains('shut')) openPay(true);
    else document.getElementById('buy').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  document.addEventListener('click', function (e) {
    var tr = e.target.closest && e.target.closest('tr[data-buy-row]');
    if (tr) openPayFor(tr);
  });
  document.addEventListener('keydown', function (e) {
    var tr = e.target.closest && e.target.closest('tr[data-buy-row]');
    if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openPayFor(tr); }
  });
  // sc=1 (spin pop-ups and spin cards) lands with the form closed (Sam, Dec 11); the deals page's Buy now adds #buy
  if (location.hash === '#buy' || promoCode || spinOffer) openPay(false);
  // Load the closed form in the background once the page has finished loading, so it opens instantly when tapped
  // (closed, it never comes on screen, so the on-screen loader below wouldn't start it).
  else if (payWrap && payWrap.classList.contains('shut')) {
    var preload = function () { setTimeout(function () { if (!started) load(); }, 400); };
    if (document.readyState === 'complete') preload(); else window.addEventListener('load', preload);
  }
  function showPromo(text, bad) { promoBox.open = true; promoMsg.textContent = text; promoMsg.style.color = bad ? 'var(--tomato)' : ''; }
  if (promoCode) { promoInput.value = promoCode; promoBox.open = true; }
  promoForm.addEventListener('submit', function (e) {
    e.preventDefault();
    promoCode = promoInput.value.trim().toUpperCase();
    if (!promoCode) return;
    promoMsg.textContent = 'Applying…'; promoMsg.style.color = '';
    if (current) { try { current.destroy(); } catch (_) {} current = null; }
    box.innerHTML = '<div class="loading">Loading secure checkout…</div>';
    started = false; load();
  });
  // Spin-winner price countdown: each offer is good for 10 minutes (checked again on the server). At zero the
  // checkout reloads at today's price.
  var offerT = null;
  function startOfferClock(until) {
    var end = new Date(until).getTime();
    if (offerT) clearInterval(offerT);
    function step() {
      var left = Math.max(0, Math.round((end - Date.now()) / 1000));
      if (left > 0) { showPromo('⏱ Spin-winner price applied. It ends in ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0') + '.', false); return; }
      clearInterval(offerT); offerT = null;
      spinOffer = ''; spinPrice(false);
      if (current) { try { current.destroy(); } catch (_) {} current = null; }
      box.innerHTML = '<div class="loading">Loading secure checkout…</div>';
      started = false; load();
      showPromo('Your spin-winner price has ended, so this is today’s price.', false);
    }
    step(); offerT = setInterval(step, 1000);
  }
  async function fetchClientSecret() {
    var r = await fetch('/api/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: ${JSON.stringify(ev.id)}, city: ${JSON.stringify(city.id)}, source: source, code: promoCode, offer: spinOffer, spincard: spinCard ? 1 : 0, dm: dmCode, story: storyT }) });
    var j = await r.json().catch(function () { return {}; });
    if (j.badCode) {
      // Bad code: say so, and load the normal checkout so they can still buy
      showPromo(j.error, true); promoCode = '';
      return fetchClientSecret();
    }
    if (!r.ok || !j.clientSecret) throw new Error(j.error || 'Checkout is having trouble right now.');
    if (spinOffer || spinCard) spinPrice(!!j.spinDeal);
    // Follower link the server didn't accept: show today's regular price instead of the follower price
    if ((dmCode && !j.dmDeal) || (storyT && !j.storyDeal)) {
      Array.prototype.forEach.call(document.querySelectorAll('.pp'), function (n) { n.textContent = ${JSON.stringify(price)}; });
      Array.prototype.forEach.call(document.querySelectorAll('.co-price .was, .dm-stamp2'), function (n) { n.hidden = true; });
    }
    // List-price code (e.g. BURGERFAM): show the crossed-out list price and the code's price everywhere on the page
    if (j.listDeal && j.listPrice) {
      Array.prototype.forEach.call(document.querySelectorAll('.pp'), function (n) { n.textContent = j.listPrice; });
      Array.prototype.forEach.call(document.querySelectorAll('.price2 .was, .co-price .was'), function (n) { n.hidden = false; });
    }
    if (j.listDeal && j.listPrice) showPromo('✓ ' + promoCode + ' applied: ' + j.listPrice + ' (normally ${full}).', false);
    else if (promoCode && j.promoNote) showPromo(j.promoNote, false);
    else if (promoCode) showPromo('✓ ' + promoCode + ' applied. Your discount shows in the total below.', false);
    else if (j.spinDeal && j.offerUntil) startOfferClock(j.offerUntil);
    else if (j.spinDeal && j.spinCard) showPromo('✓ Spin page price applied: ${spinPrice}. It shows in the total below.', false);
    else if (j.spinDeal) showPromo('✓ Spin-winner price applied: ${spinPrice}. It shows in the total below.', false);
    else if (spinOffer) { spinOffer = ''; showPromo('Your spin-winner price has ended, so this is today’s price.', false); }
    return j.clientSecret;
  }
  var stripe = null;
  async function load() {
    if (started) return; started = true;
    try {
      stripe = stripe || Stripe(${JSON.stringify(pk)});
      var make = stripe.createEmbeddedCheckoutPage ? stripe.createEmbeddedCheckoutPage.bind(stripe) : stripe.initEmbeddedCheckout.bind(stripe);
      var checkout = await make({ fetchClientSecret: fetchClientSecret });
      box.innerHTML = '';
      checkout.mount('#checkout');
      current = checkout;
    } catch (e) {
      started = false;
      box.innerHTML = '<div class="loading">Checkout didn’t load. <a href="#" id="retry">Try again</a></div>';
      err.textContent = (e && e.message) || '';
      document.getElementById('retry').onclick = function (ev) { ev.preventDefault(); load(); };
    }
  }
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (es) { if (es[0].isIntersecting) { io.disconnect(); load(); } }, { rootMargin: '600px 0px' });
    io.observe(box);
  } else load();
  // Meta "InitiateCheckout" = the first tap inside the payment form (Dec 2). The form now sits near the top, so
  // "on screen" no longer means much. A tap inside Stripe's frame takes focus away from our page, which we can see.
  var initSent = false;
  window.addEventListener('blur', function () {
    setTimeout(function () {
      var a = document.activeElement;
      if (!initSent && a && a.tagName === 'IFRAME' && box.contains(a)) { initSent = true; if (window.bbTrack) bbTrack('InitiateCheckout', item); }
    }, 0);
  });
` : ''}})();
</script>`;

  // Clean buy page (Will, Dec 1; form moved up Dec 2): wing photo, one headline, price + payment form right away,
  // then six real deals with real photos, three benefits, questions.
  // Hero photo is a wing photo, so only Wing Month uses it; other books show the map once restaurants join
  const hero = ev.id === 'wings' ? FEATURED[city.id]?.hero : null;
  // Small crossed-out $29.99 before the pre-order price (Will, Dec 8); hidden when another crossed-out price shows
  const boxWas = Math.max(Number(ev.listPriceCents) || 0, Number(ev.boxWasCents) || 0); // checkout box's crossed-out price (Will, Dec 16: $19.99)
  const listPrice = boxWas > ev.priceCents ? `<s class="list">${money(boxWas)}</s>` : '';
  const ranked = rankedCards(city.id, live ? live.groups : shown, photos);
  const cards = ranked.slice(0, 6), more = ranked.slice(6);
  // Pre-order with only a few spots signed up (Will, Dec 21): no "1+ spots" headline yet; the page shows
  // "Lineup loading..." with a bar until EARLY_SPOTS have joined or the event starts
  const early = isEarly(ev, city, shown);
  const spots = early ? 0 : shown.length;
  const icon = (d) => `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  // Google review count on the photo's bottom corner (Will, Dec 2), when Google has one for the restaurant
  const rv = (n) => (n > 0 ? `<i class="rv">★ ${Number(n).toLocaleString('en-US')} Google reviews</i>` : '');
  const dealsUrl = `/${ev.slug}/${city.id}/deals`;
  // Map-first page: every location in a table (restaurant, where, deal); tap a name to find it on the map
  // A tap on a name opens that restaurant's wing photo right in the table (Will, Dec 9: no jumping back up to the map)
  // A tap anywhere on a row opens the payment form with "<their deal> + N more deals for <price>" above it
  // (Sam, Dec 16; replaces the photo that opened inside the table, Dec 9)
  const mgRows = shown.map((r, i) => {
    const x = i >= 12 ? ' mg-extra' : '';
    const name = `<span class="lu-item mg-name" data-i="${i}">${esc(r.name)}</span>`;
    return `<tr class="mg-r${x}"${pk ? ` data-buy-row tabindex="0" role="link" data-n="${esc(r.name)}" data-d="${esc(r.deal || '')}"` : ''}><th scope="row">${name}</th><td class="w">${esc(r.area || '')}</td><td class="d${r.deal ? '' : ' soon'}">${esc(r.deal || 'Being finalized')}${pk ? ' <span class="mg-go" aria-hidden="true">→</span>' : ''}</td></tr>`;
  }).join('');
  const mapGrid = mapFirst ? `<section class="mg" aria-labelledby="mgH">
    <h2 id="mgH">Every deal in the book</h2>
    <p class="mg-sub">It pays for itself in 1 to 2 uses.</p>
    <table class="mg-t${shown.length > 12 ? ' mg-collapsed' : ''}" id="mgT"><thead><tr><th scope="col" style="width:34%">Restaurant</th><th scope="col" style="width:24%">Where</th><th scope="col" style="width:42%">The deal</th></tr></thead><tbody id="luList">${mgRows}</tbody></table>
    <p class="lu-empty" id="luEmpty" hidden>No matches. Try another name or town.</p>
    ${shown.length > 12 ? `<button type="button" class="more-btn" id="mgMore">Show all ${shown.length} spots <span class="more-arrow" aria-hidden="true">▾</span></button>` : ''}
  </section>` : '';
  // Photo pop-up (Will, Dec 11): tapping a wing photo opens it bigger on the same page with the deal, where it is,
  // the fine print and a Get Your Book button, instead of jumping to the deals list. The link stays for no-JS.
  const nk = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const popCards = [...cards, ...more];
  const popData = popCards.map((c) => {
    const g = live ? live.groups.find((x) => nk(x.name) === nk(c.name) || nk(x.sheetName) === nk(c.name)) : null;
    const locs = g && live ? live.locations.filter((l) => l.group === g.group) : [];
    const towns = [...new Set(locs.map((l) => l.area).filter(Boolean))];
    return { n: c.name, d: c.deal, i: c.img, p: c.pos || '', l: c.logo || '', r: c.reviews || 0,
      a: locs.length > 1 ? `${locs.length} locations: ${towns.join(', ')}` : (g?.area || ''),
      ad: locs.length === 1 ? (locs[0].address || '') : '', t: (g?.terms || locs[0]?.terms || []) };
  });
  const popIndex = new Map(popCards.map((c, k) => [c, k]));
  const card = (c) => `<li class="lp-card" data-pop="${popIndex.get(c)}">${special ? `<a class="lp-cardlink" href="#moreDeals" data-more>` : `<a class="lp-cardlink" href="${dealsUrl}#r-${slugify(c.name)}" data-deals>`}<div class="lp-ph"><img src="${esc(c.img)}" alt="Wings at ${esc(c.name)}" loading="lazy" width="350" height="300"${c.pos ? ` style="object-position:${esc(c.pos)}"` : ''}>${c.logo ? `<img class="lg2" src="${esc(c.logo)}" alt="" loading="lazy">` : ''}${rv(c.reviews)}</div>
      <b>${esc(c.deal)}</b><span>${esc(c.name)}</span></a></li>`;

  // Follower page extras (Will, Dec 4): "Followers only" rubber stamp on the photo, a red "for our followers only"
  // line, and his own wording blended with the regular page's "What's BiteBook?" text
  const pct = pctOff(ev, followerPriceCents(ev, dm)); // shown % counts from the crossed-out price
  const free = isFreeDm(dm); // tagger link: the whole book free (Will, Dec 19)
  const dmHead = special ? `
<style>
  .dm-stamp{position:absolute;right:16px;bottom:18px;transform:rotate(-9deg);border:4px double #c8301a;border-radius:6px;padding:8px 14px 7px;background:rgba(248,239,221,.92);color:#c8301a;text-align:center;box-shadow:0 2px 10px rgba(0,0,0,.25);z-index:2}
  .dm-stamp b{display:block;font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.7rem;line-height:1;letter-spacing:.06em;text-transform:uppercase}
  .dm-stamp span{display:block;font-family:'Space Mono',monospace;font-weight:700;font-size:.7rem;letter-spacing:.16em;text-transform:uppercase;margin-top:5px}
  .dm-eyebrow{font-family:'Space Mono',monospace;font-weight:700;font-size:.78rem;letter-spacing:.14em;text-transform:uppercase;color:#b52e17;margin-bottom:8px}
  .lp-head h1.dm-h1{font-size:clamp(2.4rem,8vw,4rem)}
  .dm-stamp2{display:inline-block;margin-top:10px;transform:rotate(-3deg);border:2.5px solid #c8301a;border-radius:4px;padding:4px 10px;color:#c8301a;font-family:'Space Mono',monospace;font-weight:700;font-size:.75rem;letter-spacing:.12em;text-transform:uppercase}
</style>` : '';
  const spct = pctOff(ev, storyPriceCents(ev));
  // One price for everyone (Will, Dec 16: $9.99, no crossed-out price): follower and story links then have no
  // discount, so their "% off" stamps, labels and buttons are left out and they look like the regular page
  const dmOff = !!dm && pct > 0, stOff = st && spct > 0;
  const stamp = free ? `<div class="dm-stamp" aria-label="Free for you"><b>Free for you</b><span>★ On us ★</span></div>`
    : dmOff ? `<div class="dm-stamp" aria-label="Followers only"><b>Followers only</b><span>★ Secret ${pct}% off ★</span></div>`
    : stOff ? `<div class="dm-stamp" aria-label="Local special"><b>Local special</b><span>★ ${spct}% off ★</span></div>` : '';
  // Top of the page (Will, Dec 7): photo, headline, then the price box and "Buy now" button right away, so
  // everyone who lands sees the button. The "What's BiteBook?" text moved below the button (about, below).
  // Partner logos under the headline (Will, Dec 7): a row of real restaurant logos so visitors see right away
  // that local spots they know are in the book, then "+ N more local spots". Featured restaurants first.
  const logoSeen = new Set();
  const topLogos = [...cards, ...more].filter((c) => c.logo && !logoSeen.has(c.logo) && logoSeen.add(c.logo)).slice(0, 6);
  const moreSpots = Math.max(0, spots - topLogos.length);
  const logoRow = topLogos.length >= 3 ? `<div class="lp-logos" aria-label="Restaurants in the book">
    <ul>${topLogos.map((c) => `<li><img src="${esc(c.logo)}" alt="${esc(c.name)}" width="55" height="55" decoding="async"></li>`).join('')}</ul>
    ${spots ? `<span>${spots} local restaurants</span>` : ''}
  </div>` : '';
  const intro = (dm
    ? `<h1 class="lp-h1-long">${spots ? `${spots}+ local spots in 1 coupon book` : 'Local restaurant deals. 1 coupon book.'}</h1>` // same headline; the photo stamp says followers only (Will, Dec 8)
    : stOff ? `<div class="dm-eyebrow">Local special</div>
  <h1 class="lp-h1-long">${spots ? `${spots}+ local spots in 1 coupon book` : 'Local restaurant deals. 1 coupon book.'}</h1>`
    : `<h1 class="lp-h1-long">${spots ? `${spots}+ local spots in 1 coupon book` : 'Local restaurant deals. 1 coupon book.'}</h1>`) + logoRow; // headline (Will, Dec 8: "<N>+ local spots in 1 coupon book", N = this city's restaurant count)
  // How it works: swipeable steps on every version of the page (Will, Dec 9; replaces the short 3-line list)
  const about = howItWorks({ ev, spots, priceLabel: special ? dmPrice : price, started: new Date() >= new Date(startIso), sendDay: preorderDay(ev, city),
    names: [...cards, ...more].map((c) => c.name).filter((x, k, a) => a.indexOf(x) === k).slice(0, 3) });
  // Link preview picture for the buy page (Will, Dec 19: Instagram showed a bad thumbnail because the page had none;
  // he wants branding like the website, not an ad): the homepage's "Admit one" ticket with the city name.
  // img/og/<slug>-<city>.jpg, 1200x1200. Follower, free and story links use it too (Dec 21: they had no picture).
  const pageOgSlugs = ['wings', 'lunch-and-later', 'espresso-yourself'];
  const pageOgImg = `${WWW}/img/og/pass-${ev.slug}-${city.id}.jpg`; // new file names Dec 21 so Instagram drops its saved "Coupon Book" picture
  const pageOg = pageOgSlugs.includes(ev.slug)
    ? `<meta property="og:image" content="${pageOgImg}">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="1200">
<meta property="og:image:alt" content="${esc(`BiteBook ${ev.name}, ${city.name}`)}">
<meta property="og:type" content="website"><meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${pageOgImg}">` : '';
  return shell({
    title: free ? `Free coupon book · ${ev.name} · BiteBook` : dmOff ? `Followers only · ${ev.name} · BiteBook` : stOff ? `${spct}% off · ${ev.name} · BiteBook` : `${ev.name} · ${city.region || city.name} · BiteBook`,
    // The follower link's preview card in Instagram shows this line, so it says what the DM says
    desc: free ? `A free ${ev.name} coupon book, on us. Deals at ${spots} local restaurants.` : dmOff ? `Followers only: ${pct}% off the ${ev.name} coupon book. ${spots} local restaurants put in ${ev.food} deals ONLY for BiteBook.`
      : stOff ? `Local special: ${spct}% off the ${ev.name} coupon book. ${ev.food[0].toUpperCase() + ev.food.slice(1)} deals at ${spots} local restaurants.`
      : `Eat more. Spend less. ${ev.food[0].toUpperCase() + ev.food.slice(1)} deals at local bars and grills near you, ${ev.datesLabel}. One coupon book, ${price}.`,
    ev, head: head + dmHead + pageOg, url: special ? '' : `${WWW}/${ev.slug}/${city.id}`, navCta: free ? 'Get my free book' : dmOff ? `Get my ${pct}% off` : stOff ? `Get my ${spct}% off` : 'Start saving',
    bodyClass: hero ? 'lp' : '', pixel: !special, clarity: !!dm, locations: false, // no "Locations" menu on the buy pages (Will, Dec 8)
    body: `${visitScript}<div class="lp-top">${mapFirst ? `<div class="lp-hero lp-maphero"><div id="map" aria-label="Map of the restaurants in the book"></div><div class="mh-chip">${spots} spots · ${esc(city.name)}<span class="mh-a"> area</span></div><div class="mh-tip">Tap a pin to see the deal</div><div class="mh-card" id="mhCard" hidden></div>${stamp}</div>` : hero ? `<div class="lp-hero"><img src="${esc(hero.img)}" alt="${esc(hero.alt)}" fetchpriority="high"${hero.pos ? ` style="object-position:${esc(hero.pos)}"` : ''}>${stamp}</div>` : ''}
<header class="lp-head"><div class="wrap narrow">
  ${intro}
</div></header></div>
<main><div class="wrap narrow">
  <section id="buy" class="lp-buy">
    <div class="buy2">${todayIn(city.tz) < ev.startDate ? '<span class="preorder">Pre-order</span>' : ''}
      <div class="co-row"><div><div class="co-item">${esc(ev.name)} Coupon Book</div><div class="co-sub">${spots ? `${spots} spots · ` : ''}${esc(String(ev.datesLabel).replace(/,\s*\d{4}/g, ''))}</div><div class="co-left" data-end="${ev.endDate}" data-start="${ev.startDate}" data-tz="${city.tz}">${daysLeftText(ev, city)}</div></div><div class="co-price">${showWas ? `<s class="was"${special ? '' : ' hidden'}>${full}</s>` : ''}${listPrice}<span class="pp">${special ? dmPrice : price}</span></div></div>
      ${free ? `<span class="dm-stamp2">Free coupon book · on us</span><br>` : dmOff ? `<span class="dm-stamp2">Secret follower price · ${pct}% off</span><br>` : stOff ? `<span class="dm-stamp2">Local special · ${spct}% off</span><br>` : ''}
      ${value ? `<span class="co-value">${esc(value)} in deals</span>` : ''}
      ${pk ? `<div id="payOpenBox" hidden><a class="btn btn-big pay-open ticket-btn" id="payOpen" href="#buy"><span class="tb-label">Get Your Book</span><span class="go" aria-hidden="true">→</span></a></div>` : ''}
      <div class="paywrap" id="paywrap">
      ${pk && mapFirst ? '<p class="pick-line" id="pickLine" role="status" hidden></p>' : ''}
      ${buy}
      ${mapFirst ? '' : `<p class="buy-sub">${gift ? esc(gift) : 'Buying for friends? Check out once for each pass.'}</p>
      <p class="secure2">🔒 Secure checkout by Stripe · Sent to your email</p>
      <p class="secure2 terms2">By paying, you agree to the <a href="/terms">terms</a>.</p>`}
      </div>
    </div>
  </section>

  ${mapGrid}
  ${mapFirst ? `<section class="lp-about">${about}</section>` : ''}
  ${popCards.length ? `<dialog class="cp" id="cardPop" aria-labelledby="cpName">
    <button type="button" class="cp-x" id="cpX" aria-label="Close">×</button>
    <div class="cp-ph"><img id="cpImg" alt=""><img class="cp-lg" id="cpLogo" alt="" hidden></div>
    <div class="cp-body">
      <h3 id="cpName"></h3>
      <p class="cp-area" id="cpArea"></p>
      <p class="cp-deal" id="cpDeal"></p>
      <ul class="cp-terms" id="cpTerms"></ul>
      <p class="cp-rv" id="cpRv" hidden></p>
      ${pk ? `<a class="btn btn-big pay-open ticket-btn cp-buy" href="#buy"><span class="tb-label">Get Your Book</span><span class="go" aria-hidden="true">→</span></a>
      <p class="cp-note">One book gets you a deal at all ${spots} spots.</p>` : ''}
    </div>
  </dialog>
  <script>(function(){var D=${JSON.stringify(popData).replace(/</g, '\\u003c')};var dlg=document.getElementById('cardPop');if(!dlg||!dlg.showModal)return;
  function $(i){return document.getElementById(i)}
  function open(k){var c=D[k];if(!c)return false;$('cpImg').src=c.i;$('cpImg').alt='Wings at '+c.n;$('cpImg').style.objectPosition=c.p||'';
    var lg=$('cpLogo');if(c.l){lg.src=c.l;lg.hidden=false}else lg.hidden=true;
    $('cpName').textContent=c.n;$('cpArea').textContent=c.ad||c.a;$('cpDeal').textContent=c.d;
    var t=$('cpTerms');t.innerHTML='';(c.t||[]).forEach(function(x){var li=document.createElement('li');li.textContent=x;t.appendChild(li)});t.hidden=!(c.t&&c.t.length);
    var rv=$('cpRv');if(c.r>0){rv.textContent='★ '+Number(c.r).toLocaleString('en-US')+' Google reviews';rv.hidden=false}else rv.hidden=true;
    dlg.showModal();document.documentElement.classList.add('cp-on');return true}
  document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('.lp-card[data-pop] a.lp-cardlink');if(!a)return;var li=a.closest('.lp-card');if(open(+li.getAttribute('data-pop'))){e.preventDefault();e.stopPropagation()}},true);
  function close(){dlg.close()}
  dlg.addEventListener('close',function(){document.documentElement.classList.remove('cp-on')});
  $('cpX').addEventListener('click',close);
  dlg.addEventListener('click',function(e){if(e.target===dlg)close();if(e.target.closest&&e.target.closest('.cp-buy'))close()});
  })();</script>` : ''}
  <section id="lineup"${mapFirst ? ' class="mg"' : ''}>
    <h2>${mapFirst ? 'Is your mouth watering yet?' : 'Here’s what’s in the book'}</h2>
    ${cards.length ? `<ul class="lp-cards">${cards.map(card).join('')}</ul>` : ''}
    ${early ? `<div class="lp-load"><b>Lineup loading...</b><span class="lp-bar" aria-hidden="true"><i></i></span></div>
    <p class="sub">We’re still adding spots. Each new one shows up on your pass automatically.</p>` : ''}
    <button type="button"${early && !more.length ? ' style="display:none"' : ''} class="more-btn" id="moreBtn" aria-expanded="false" aria-controls="moreDeals"><span id="moreLbl">See More Deals</span> <span class="more-arrow" aria-hidden="true">▾</span></button>
    <div id="moreDeals" hidden>
      ${more.length ? `<ul class="lp-cards more-cards">${more.map(card).join('')}</ul>` : ''}
      ${pk ? `<div class="more-cta"><p>Ready to start saving?</p><a class="btn btn-big pay-open ticket-btn" href="#buy"><span class="tb-label">Get Your Book</span><span class="go" aria-hidden="true">→</span></a></div>` : ''}
    </div>
    ${mapFirst || !lineup || (early && !shown.length) ? '' : `<div class="lp-map" id="all"><h3>Every spot on the map</h3>${lineup}</div>`}
  </section>

  ${mapFirst ? '' : `<section class="lp-about">
  ${about}
  </section>`}

  ${mapFirst ? '' : `<section class="lp-benefits">
    <ul>
      <li>${icon('<path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>')}Save every time you go out</li>
      <li>${icon('<path d="M12 22s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/>')}Always know a good spot nearby</li>
      <li>${icon('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>')}Not for you? Full refund.</li>
    </ul>
  </section>`}

  <section class="lp-faq">
    <h2>Maybe you have a few questions</h2>
    ${faqItems(ev, city)}
  </section>

  <section class="foot2">${notify}</section>
</div></main>
<div class="sticky" id="sticky"><a href="#buy"><span>${free ? 'Get my free book' : dmOff ? `Get my ${pct}% off` : stOff ? `Get my ${spct}% off` : 'Get Your Book'}</span> <span aria-hidden="true">→</span></a></div>`,
    scripts,
  });
}

// Days left in the event, next to the price (Will, Dec 27). Counted in the city's own time zone, so it drops by one at
// midnight there. The page is cached, so the visitor's browser counts it again (DAYS_LEFT_JS). Empty before the event
// starts and after it ends.
export function daysLeftText(ev, city, now = new Date()) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: city.tz }).format(now);
  if (today < ev.startDate || today > ev.endDate) return '';
  const n = Math.round((Date.parse(ev.endDate) - Date.parse(today)) / 86400000);
  return n === 0 ? 'Last day' : n === 1 ? '1 day left' : `${n} days left`;
}
const DAYS_LEFT_JS = `<script>(function(){function go(){Array.prototype.forEach.call(document.querySelectorAll('.co-left'),function(n){var d=n.dataset,t;try{t=new Intl.DateTimeFormat('en-CA',{timeZone:d.tz,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())}catch(e){return}if(!/^\\d{4}-\\d\\d-\\d\\d$/.test(t))return;var k=Math.round((Date.parse(d.end)-Date.parse(t))/864e5);n.textContent=t<d.start||k<0?'':k===0?'Last day':k===1?'1 day left':k+' days left'})}go();setInterval(go,6e4)})();</script>`;

// Deals page (Will, Dec 7): getbitebook.com/<event>/<city>/deals. Where a tap on a wing photo goes.
// Every restaurant with a deal and its own real photo, big, one per row on phones, with the price box and
// "Buy now" at the top and bottom and the "Buy now" bar always on screen. Buying happens on the buy page:
// the buttons open its payment form straight away (/<event>/<city>#buy), keeping the ad's tracking tags.
// Restaurants without their own photo are listed by name below the photos (no shared placeholder photos).
function dealsPage(ev, city, live, photos) {
  const price = money(ev.priceCents);
  const boxWas = Math.max(Number(ev.listPriceCents) || 0, Number(ev.boxWasCents) || 0); // checkout box's crossed-out price (Will, Dec 16: $19.99)
  const listPrice = boxWas > ev.priceCents ? `<s class="list">${money(boxWas)}</s>` : '';
  // Spin mode (?sc=1, Will, Dec 8): the spin page's "You could win" cards open this page. The script then shows the
  // spin price (struck-through regular price), a "Spin for a free deal first" button back to the wheel, and the
  // Buy now links carry sc=1 so the buy page checks out at the spin price.
  const spinPrice = money(spinPriceCents(ev));
  const spinUrl = `/spin/${ev.slug}/${city.id}`;
  const est = Math.floor((live?.stats.value || (ev.id === 'wings' ? estimatedValue(city.id) : 0)) / 10) * 10;
  const value = ev.valueByCity?.[city.id] || (est >= 50 ? `$${est}+` : '');
  const shown = (live ? live.locations : (ev.id === 'wings' ? signupsFor(city.id) : []));
  const spots = shown.length;
  const groups = live ? live.groups : shown;
  const withPhotos = rankedCards(city.id, groups, photos);
  const pictured = new Set(withPhotos.map((c) => nameKey(c.name)));
  const textOnly = (groups || []).filter((g) => g.deal && !pictured.has(nameKey(g.name))).sort(byDealValue);
  const buyUrl = `/${ev.slug}/${city.id}#buy`;
  const rv = (n) => (n > 0 ? `<i class="rv">★ ${Number(n).toLocaleString('en-US')} Google reviews</i>` : '');
  // Photo + caption open the payment form (Will, Dec 8: visitors tap them expecting to buy)
  const card = (c) => `<li class="dl-card" id="r-${slugify(c.name)}"><a class="dl-cardlink" href="${buyUrl}" data-buy><div class="lp-ph"><img src="${esc(c.img)}" alt="Wings at ${esc(c.name)}" loading="lazy" width="700" height="525"${c.pos ? ` style="object-position:${esc(c.pos)}"` : ''}>${c.logo ? `<img class="lg2" src="${esc(c.logo)}" alt="" loading="lazy">` : ''}${rv(c.reviews)}</div>
      <b>${esc(c.deal)}</b><span>${esc(c.name)}${c.area ? ` · ${esc(c.area)}` : ''}</span><em class="dl-get">Get Your Book →</em></a></li>`;
  const buyBox = (id, small) => `<div class="buy2 dl-buy${small ? ' dl-small' : ''}"${id ? ` id="${id}"` : ''}>${small || todayIn(city.tz) >= ev.startDate ? '' : '<span class="preorder">Pre-order</span>'}
      <div class="co-row"><div><div class="co-item">${esc(ev.name)} Coupon Book</div><div class="co-sub">${spots ? `${spots} spots · ` : ''}${esc(String(ev.datesLabel).replace(/,\s*\d{4}/g, ''))}</div><div class="co-left" data-end="${ev.endDate}" data-start="${ev.startDate}" data-tz="${city.tz}">${daysLeftText(ev, city)}</div></div><div class="co-price">${spinPriceCents(ev) < fullPriceCents(ev) ? `<s class="dl-was" hidden>${money(fullPriceCents(ev))}</s>` : ''}${listPrice}<span class="dl-pp">${price}</span></div></div>
      ${value ? `<span class="co-value">${esc(value)} in deals</span>` : ''}
      <a class="btn btn-big pay-open ticket-btn" href="${buyUrl}" data-buy><span class="tb-label">Get Your Book</span><span class="go" aria-hidden="true">→</span></a>
      <a class="dl-spin" href="${spinUrl}" data-spinback hidden>Spin for a free deal first</a>
    </div>`;
  const css = `<style>
  .dl-head{padding:16px 0 2px}
  .dl-head h1{font-size:clamp(2.1rem,8vw,3.4rem);line-height:1.02}
  .dl-back{display:inline-block;margin-bottom:6px;font-weight:600;color:var(--ink-soft)}
  .dl-buy{margin:14px 0 26px}
  .dl-buy .pay-open{margin-top:14px}
  .dl-small{padding:14px 16px}
  .dl-small .co-price{font-size:1.6rem}
  .dl-small .co-value{margin-top:6px}
  .dl-small .pay-open{margin-top:12px;padding:15px 20px}
  .dl-cards{list-style:none;display:grid;grid-template-columns:1fr;gap:26px}
  @media(min-width:700px){.dl-cards{grid-template-columns:repeat(2,minmax(0,1fr))}}
  @media(min-width:1000px){.dl-cards{grid-template-columns:repeat(3,minmax(0,1fr))}}
  .dl-card{scroll-margin-top:16px}
  .dl-card img{width:100%;aspect-ratio:4/3;height:auto;object-fit:cover;display:block;border-radius:12px;border:2px solid var(--ink)}
  .dl-card .lg2{max-height:58px}
  .dl-card b{display:block;font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.3rem;line-height:1.2;margin-top:10px}
  .dl-card span{display:block;font-size:.95rem;color:var(--ink-soft);margin-top:3px}
  .dl-card.hit img{outline:4px solid #f26a0a;outline-offset:3px}
  .dl-cardlink{display:block;color:inherit;text-decoration:none;-webkit-tap-highlight-color:transparent}
  .dl-cardlink:active img{transform:scale(.98)}
  .dl-card img{transition:transform .12s ease}
  .dl-get{display:inline-block;margin-top:6px;font-style:normal;font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1rem;color:#e35d04}
  .dl-more{margin-top:34px}
  .dl-more h2{font-size:1.4rem;margin-bottom:10px}
  .dl-more ul{list-style:none;display:grid;gap:10px}
  .dl-more li{border-top:1.5px solid var(--line);padding-top:10px}
  .dl-more li b{display:block;font-weight:700}
  .dl-more li span{font-size:.92rem;color:var(--ink-soft)}
  .dl-end{margin:34px 0 40px}
  .dl-end p{font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.4rem;margin-bottom:4px}
  .co-price .dl-was{font-size:.6em;font-weight:600;color:var(--ink-soft);margin-right:8px}
  .dl-spin{display:block;text-align:center;margin-top:12px;padding:13px 16px;border:2.5px solid var(--ink);border-radius:6px;background:#fff;color:var(--ink);font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.05rem;text-decoration:none}
  .dl-spin:active{transform:translateY(2px)}
  .dl-spin[hidden],.co-price .dl-was[hidden]{display:none}
  .sticky.dl-on{display:block}
  @media(min-width:701px){.sticky.dl-on{display:none}}
</style>`;
  const scripts = `<script>
(function () {
  // Meta "ViewContent" (Will, Dec 7): people browsing every deal are high-intent, so tell Meta they viewed the
  // book, same product id and price as the buy page, so it can use them for ad delivery and retargeting
  var item = { content_type: 'product', content_ids: [${JSON.stringify(`${ev.id}-${city.id}`)}], content_name: ${JSON.stringify(`${ev.name} Book · ${city.name}`)}, value: ${(ev.priceCents || 0) / 100}, currency: 'USD' };
  if (window.bbTrack) bbTrack('ViewContent', item);
  var q = new URLSearchParams(location.search);
  // Spin mode (from a spin-page card): spin price, "Spin for a free deal first", and "← Back" returns to the wheel
  if (q.get('sc') === '1') {
    Array.prototype.forEach.call(document.querySelectorAll('.dl-pp'), function (n) { n.textContent = ${JSON.stringify(spinPrice)}; });
    Array.prototype.forEach.call(document.querySelectorAll('.dl-was'), function (n) { n.hidden = false; });
    var back = ${JSON.stringify(spinUrl)} + (q.get('src') ? '?src=' + encodeURIComponent(String(q.get('src')).replace(/^spin-card-?/, '')) : '');
    Array.prototype.forEach.call(document.querySelectorAll('a[data-spinback]'), function (a) { a.hidden = false; a.href = back; });
    var bk = document.querySelector('.dl-back'); if (bk) { bk.removeAttribute('data-keep'); bk.href = back; }
  }
  // Keep the ad's tracking tags (utm_*) on the "Buy now" links so a sale still traces to the ad
  if (location.search) Array.prototype.forEach.call(document.querySelectorAll('a[data-buy],a[data-keep]'), function (a) { a.href = a.pathname + location.search + a.hash; });
  // Highlight the restaurant whose photo was tapped
  var id = decodeURIComponent((location.hash || '').slice(1)), el = id && document.getElementById(id);
  if (el && el.classList.contains('dl-card')) { el.classList.add('hit'); setTimeout(function () { el.scrollIntoView({ block: 'start' }); }, 60); }
  document.body.classList.add('has-sticky');
})();
</script>`;
  return shell({
    title: `Every deal · ${ev.name} · ${city.region || city.name} · BiteBook`,
    desc: `Every ${ev.food} deal in the ${ev.name} coupon book: ${spots} local spots, ${ev.datesLabel}.`,
    ev, head: css, url: `${WWW}/${ev.slug}/${city.id}/deals`, navCta: 'Get Your Book', bodyClass: '', pixel: true, locations: false,
    body: `${visitScript}<header class="dl-head"><div class="wrap narrow">
  <a class="dl-back" href="/${ev.slug}/${city.id}" data-keep>← Back</a>
  <h1>Every deal in the book</h1>
</div></header>
<main><div class="wrap narrow">
  ${buyBox('buy', true)}
  ${withPhotos.length ? `<ul class="dl-cards">${withPhotos.map(card).join('')}</ul>` : ''}
  ${textOnly.length ? `<section class="dl-more"><h2>More spots</h2><ul>${textOnly.map((g) => `<li id="r-${slugify(g.name)}"><b>${esc(g.deal)}</b><span>${esc(g.name)}${g.area ? ` · ${esc(g.area)}` : ''}</span></li>`).join('')}</ul></section>` : ''}
  <section class="dl-end"><p>Ready to start saving?</p>${buyBox('')}</section>
</div></main>
<div class="sticky dl-on" id="sticky"><a href="${buyUrl}" data-buy><span>Get Your Book</span> <span aria-hidden="true">→</span></a></div>`,
    scripts,
  });
}

function thanksPage(ev, s) {
  const paid = s && s.status === 'complete';
  // Follower (DM link) sales: no Meta pixel on the thank-you page either
  const pixel = !parseDmCode(s?.metadata?.dm) && !s?.metadata?.story;
  const clarity = !!parseDmCode(s?.metadata?.dm); // Clarity still records follower sales' pages (Will, Dec 8)
  if (!paid) {
    const city = s?.metadata?.city && CITIES[s.metadata.city];
    return shell({
      title: `Payment not finished · BiteBook`, desc: '', ev, pixel, clarity,
      body: `<main style="padding-top:48px"><div class="wrap narrow"><h2>Your payment didn't go through</h2>
  <div class="card">No charge was made. <a href="/${ev.slug}${city ? '/' + city.id : ''}">Try again</a>, or email ${esc(SUPPORT_EMAIL)} and we'll help.</div></div></main>`,
    });
  }
  const city = CITIES[s.metadata?.city] || null;
  const qty = Number(s._quantity || 0) || 1;
  const email = s.customer_details?.email || '';
  const pageUrl = city ? `${WWW}/${ev.slug}/${city.id}?src=share` : `${WWW}/${ev.slug}?src=share`;
  const shareText = `I just got my BiteBook ${ev.name} pass${city ? ` for ${city.name}` : ''}: VIP perks at local spots, ${ev.datesLabel}. Want to come?`;
  return shell({
    title: `You're in! · ${ev.name}`, desc: '', ev, pixel, clarity,
    body: `<header class="hero"><div class="wrap narrow">
  <div class="eyebrow">Order confirmed</div>
  <h1>You're in,<br><span class="swap">${esc(firstName(s.customer_details?.name))}!</span></h1>
  <div class="dates">${esc(ev.name)}${city ? ' · ' + esc(city.name) : ''} · ${esc(ev.datesLabel)}</div>
</div></header>
<main><div class="wrap narrow">
  <section><div class="card">
    <p style="margin-top:0"><b>Thanks for supporting local restaurants.</b> We sent a confirmation${email ? ` to <b>${esc(email)}</b>` : ''}.</p>
    <p>Your ${qty > 1 ? `${qty} passes` : 'pass'} will arrive at that address when ${esc(ev.name)} kicks off on <b>${esc(ev.startLabel)}</b>, with every restaurant and its perk. Perks work ${esc(ev.datesLabel)}.</p>
    <p style="margin-bottom:0">Questions? Email <a href="mailto:${esc(SUPPORT_EMAIL)}">${esc(SUPPORT_EMAIL)}</a>.</p>
  </div></section>
  <section>
    <h2>Bring a friend</h2>
    <p class="note">${esc(ev.name)} is better with company. Send them the link:</p>
    <div class="share">
      <button class="main" type="button" id="shareBtn">Share</button>
      <a href="sms:?&body=${encodeURIComponent(`${shareText} ${pageUrl}`)}">Text a friend</a>
      <a href="https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(pageUrl)}" target="_blank" rel="noopener">Facebook</a>
      <button type="button" id="copyBtn">Copy link</button>
    </div>
  </section>
  ${city?.instagram ? `<section><div class="card">📸 <b>Follow <a href="https://www.instagram.com/${esc(city.instagram)}/" target="_blank" rel="noopener">@${esc(city.instagram)}</a></b> for restaurant reveals before ${esc(ev.name)} kicks off.</div></section>` : ''}
</div></main>`,
    scripts: `<script>
(function () {
  // Meta Pixel purchase. Same event ID as the server's Conversions API purchase, so Meta counts it once.
  if (window.bbTrack) bbTrack('Purchase', ${JSON.stringify({
    value: Number(s.amount_total || 0) / 100, currency: String(s.currency || 'usd').toUpperCase(), num_items: qty,
    content_type: 'product', content_ids: [city ? `${ev.id}-${city.id}` : ev.id],
  })}, ${JSON.stringify(s.id)});
  var url = ${JSON.stringify(pageUrl)}, text = ${JSON.stringify(shareText)};
  var sb = document.getElementById('shareBtn'), cb = document.getElementById('copyBtn');
  sb.onclick = function () {
    if (navigator.share) navigator.share({ title: 'BiteBook', text: text, url: url }).catch(function () {});
    else cb.click();
  };
  cb.onclick = function () {
    (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(function () { cb.textContent = 'Link copied!'; }, function () { prompt('Copy this link:', url); });
  };
})();
</script>`,
  });
}

function termsPage() {
  const ev = EVENTS.wings;
  const items = [
    ['What you’re buying', 'A BiteBook pass (first sold as a “coupon book”) is a digital pass for one event in one city. It includes one perk (also called a coupon) at each participating restaurant, and each perk can be used once during the event dates shown on the pass.'],
    ['Delivery', 'Passes are delivered by email to the address entered at checkout, by the time the event starts. Keep that email; it is your pass.'],
    ['Using your perks', 'Show the perk’s QR code to restaurant staff, who scan and redeem it. Perks are valid only at the listed restaurant location, only during the event dates, and only for the perk as described, including any conditions the restaurant set (for example, dine-in only, specific days or hours, limits per group, or a required purchase). Add-ons, upgrades, tax and gratuity are not included. Perks have no cash value and can’t be combined with other offers unless the restaurant allows it.'],
    ['Lineup changes', 'We add restaurants throughout the event, and they appear on your pass automatically. Occasionally a restaurant may change its perk or leave the event; if that happens, contact us and we’ll make it right.'],
    ['Sharing', 'You can share your pass with friends and family, but each perk on it can be used only one time. Buying several? Each pass has its own set of perks and can be forwarded to a friend. Passes may not be resold.'],
    ['Refunds', `Not happy for any reason? Email ${SUPPORT_EMAIL} and we’ll refund your purchase in full. Refunded passes are cancelled and their perks stop working.`],
    ['If a restaurant won’t honor a perk', `Please don’t argue with the staff. Email ${SUPPORT_EMAIL} with the restaurant and what happened, and we’ll sort it out.`],
    ['Misuse', 'We may cancel passes or perks that are copied, resold, or used in ways that break these terms.'],
    ['Your information', 'We use your name, email and phone number to deliver your pass and support you. We may also text and email you deals and news about BiteBook events (texts about 2 a month; msg & data rates may apply). Reply STOP to any text or use the unsubscribe link in any email to opt out anytime.'],
    ['Contact', `BiteBook · ${SUPPORT_EMAIL} · getbitebook.com`],
  ];
  return shell({
    title: 'Terms · BiteBook', desc: 'Terms for BiteBook passes.', ev, url: `${WWW}/terms`,
    body: `<main style="padding-top:48px"><div class="wrap narrow"><h2>Terms</h2>
  <p class="note">The short version: share it if you like, each perk works one time, perks as listed by each restaurant, and a full refund if you're not happy.</p>
  ${items.map(([h, t]) => `<details open><summary>${esc(h)}</summary><p>${esc(t)}</p></details>`).join('')}
</div></main>`,
  });
}

// Pass wording (Will, Dec 21: "the Chilean sea bass moment"). Events with passWords: true (config.js) are sold as a
// BiteBook pass with a VIP perk at every spot, not a coupon book. Every event since Dec 21, 9:36 PM (Will), Wing Month too.
// Applied to the finished buy page and deals page, so the shared page code stays the same for every event.
function passify(ev, html) {
  if (!ev.passWords) return html;
  const R = [
    // Free, follower and story links
    ['Free coupon book', 'Free pass'], [`A free ${ev.name} coupon book, on us. Deals at`, `A free ${ev.name} pass, on us. VIP perks at`],
    [`the ${ev.name} coupon book. `, `the ${ev.name} pass. `], [`put in ${ev.food} deals ONLY for BiteBook.`, 'have a VIP perk ONLY for pass holders.'],
    [`${ev.food[0].toUpperCase() + ev.food.slice(1)} deals at `, 'VIP perks at '],
    [`Every ${ev.food} deal in the ${ev.name} coupon book: `, `Every VIP perk on the ${ev.name} pass: `],
    ['One book gets you a deal at all', 'One pass gets you a perk at all'], ['Map of the restaurants in the book', 'Map of the restaurants on the pass'],
    ['Tap a pin to see the deal', 'Tap a pin to see the perk'], [/(\$\d+\+?) in deals/g, '$1 in perks'],
    // Wing Month says "wing deals" so people coming from an ad know what they get (Will, Dec 21)
    [/(\d+)\+ local spots in 1 coupon book/g, ev.id === 'wings' ? 'Wing deals at $1+ local spots. One pass.' : '$1+ spots. VIP perks at every one.'],
    ['Local restaurant deals. 1 coupon book.', `Your pass to ${ev.name}.`],
    [/(content="[^"]*?)Eat more\. Spend less\. [^"]*?One coupon book, ([^"]*?)\./g, `$1Your pass to ${ev.name}. A VIP perk at every spot, ${ev.datesLabel}. BiteBook Pass, $2.`],
    [`${ev.name} Coupon Book`, `${ev.name} Pass`],
    [`${ev.name.replace(/&/g, '&amp;')} Coupon Book`, `${ev.name.replace(/&/g, '&amp;')} Pass`],
    ['Get Your Book', 'Get your pass'], ['Start saving', 'Get your pass'], ['Get my free book', 'Get my free pass'],
    ['Here’s what’s in the book', 'Here’s who’s in'], ['See More Deals', 'See more spots'],
    ['Ready to start saving?', 'Ready for the VIP treatment?'],
    ['Every spot that joins shows up in your book automatically.', 'Every spot that joins shows up on your pass automatically.'],
    ['Final deals and fine print are in your book.', 'Final perks and fine print are on your pass.'],
    ['Every deal in the book', 'Every spot and perk'], ['It pays for itself in 1 to 2 uses.', 'A VIP perk at every spot.'],
    ['>The deal</th>', '>The perk</th>'], ['>DEAL:</b>', '>PERK:</b>'], ['aria-label="Restaurants in the book"', 'aria-label="Restaurants on the pass"'],
    ['Buy the BiteBook', 'Get your pass'], ['We’ll send you the book.', 'We’ll send you your pass.'],
    [/in your book\./g, 'on your pass.'],
    ['Each coupon is redeemable once during the event dates', 'Each perk works once during the event dates'],
    ['And the savings that come with it.', 'And your VIP perk.'],
    ['Save again next month', 'A new event every month'],
    ['Save every time you go out', 'VIP perks every time you go out'],
    ['the day before the event starts. These coupons are for', 'the day before the event starts. These perks are for'],
    ['We email you a link to your book as soon as you buy. These coupons are for', 'We email you your pass as soon as you buy. These perks are for'],
    ['with new coupons.', 'with new perks.'],
    ['Each coupon has its own QR code and works once, no matter who uses it. Share the book with family and friends.', 'Each perk has its own QR code and works once, no matter who uses it. Share your pass with family and friends.'],
    ['BiteBook buyers also get exclusive discounts.', 'Pass holders also get exclusive offers.'],
    ['<details><summary>When do I get it?</summary>', `<details><summary>What’s a BiteBook pass?</summary><p>Your ticket to ${ev.name}. It lives on your phone. At each spot, show your pass and get your VIP perk.</p></details>\n    <details><summary>When do I get it?</summary>`],
    ['Get Your Book →', 'Get your pass →'], ['Books go on sale very soon.', 'Passes go on sale very soon.'], ['<title>Every deal · ', '<title>Every spot · '],
    ...(ev.id === 'wings' ? [] : [[`${ev.name} Book · `, `${ev.name} Pass · `]]), // Wing Month keeps its Meta tracking name
    ['Always know a good spot nearby</li>', 'Always know a good spot nearby</li>\n      <li><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8a2 2 0 0 0 2-2h14a2 2 0 0 0 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 0-2 2H5a2 2 0 0 0-2-2v-2a2 2 0 0 0 0-4z"/><path d="M13 6v12" stroke-dasharray="2 2"/></svg>Limited passes each month</li>'],
  ];
  // Espresso Yourself is coffee shops, not restaurants
  if (ev.id === 'coffee') R.push(['Visit a restaurant', 'Visit a coffee shop'], ['Any restaurant on your pass.', 'Any shop on your pass.'], ['Enjoy your meal', 'Enjoy your coffee'],
    ['Your server scans it', 'The barista scans it'], ['We’ll follow up after your meal.', 'We’ll follow up after your visit.'], ['when new restaurants join', 'when new shops join'],
    [/\blocal restaurants\b/g, 'local coffee shops'], ['Search restaurants or towns', 'Search shops or towns']);
  // Event names with an "&" also show up escaped in the page ("Lunch &amp; Later")
  if (ev.name.includes('&')) for (const [a, b] of [...R]) if (typeof a === 'string' && a.includes(ev.name)) R.push([a.split(ev.name).join(ev.name.replace(/&/g, '&amp;')), b.split(ev.name).join(ev.name.replace(/&/g, '&amp;'))]);
  for (const [a, b] of R) html = typeof a === 'string' ? html.split(a).join(b) : html.replace(a, b);
  return html;
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (req.query.page === 'terms') {
    res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300');
    return res.status(200).send(termsPage());
  }
  const ev = Object.values(EVENTS).find((e) => e.slug && e.slug === String(req.query.event || ''));
  if (!ev || !ev.onSale) return res.status(404).send('Not found');
  // Follower DM link: /f/<code> -> that city's page in follower mode (lib/dmlinks.js). A code we can't read goes to the city picker.
  const dm = req.query.via === 'dm' && req.query.city !== 'thanks' ? parseDmCode(req.query.code) : null;
  if (req.query.via === 'dm' && req.query.city !== 'thanks' && (!dm || !ev.cities.includes(dm.cityId))) {
    res.setHeader('Cache-Control', 'no-store');
    return res.redirect(302, `/${ev.slug}`);
  }
  const cityId = dm ? dm.cityId : String(req.query.city || '').toLowerCase();
  // Story link: /s/<city>/<restaurant> -> that city's page in story mode (lib/storylinks.js)
  const story = !dm && req.query.via === 'story' && cityId !== 'thanks' ? storyTag(req.query.tag) : null;

  if (cityId === 'thanks') {
    res.setHeader('Cache-Control', 'no-store');
    let s = null;
    try {
      if (req.query.session_id) {
        s = await getCheckoutSession(String(req.query.session_id));
        const items = await getSessionLineItems(s.id);
        s._quantity = (items.data || []).reduce((n, li) => n + Number(li.quantity || 0), 0);
      }
    } catch { s = s || null; }
    return res.status(200).send(thanksPage(ev, s));
  }
  res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=60, stale-while-revalidate=86400');
  if (!cityId) return res.status(200).send(pickerPage(ev));
  if (!ev.cities.includes(cityId)) return res.status(404).send(pickerPage(ev));
  const [live, photos] = await Promise.all([
    liveLineup({ cityName: CITIES[cityId].name, eventName: ev.name }),
    sheetPhotos({ cityName: CITIES[cityId].name, eventName: ev.name }).catch(() => null),
  ]);
  if (req.query.view === 'deals' && !dm && !story) return res.status(200).send(passify(ev, dealsPage(ev, CITIES[cityId], live, photos)));
  // Map-first page is the page (Will, Dec 9). The previous page (wing photo on top) is kept at ?layout=classic.
  return res.status(200).send(passify(ev, cityPage(ev, CITIES[cityId], live, photos, dm, story, req.query.layout === 'classic' ? '' : 'map')));
}
