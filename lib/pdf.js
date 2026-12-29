import { PDFDocument, StandardFonts, rgb, degrees, PDFName, PDFString, LineCapStyle } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { qrMatrix } from './qr.js';
import { CITIES, eventOf, SITE_URL, SUPPORT_EMAIL } from './config.js';
import { restaurantById, UNIVERSAL_TERMS } from './restaurants.js';
import { passportLabel } from './passports.js';
import { logoSrc } from './logos.js';
import { readFileSync } from 'node:fs';

// The coupon book (PDF). Redesigned Dec 10 (Will): website fonts and colors, a tappable restaurant list that jumps to
// each coupon, Instagram / website / directions links per restaurant, a review link, and "tag us, save on your next book".

// BiteBook logo (book + fork). Its lines are black, so on dark backgrounds it sits on a white badge.
let LOGO_BYTES = null;
try { LOGO_BYTES = readFileSync(new URL('../brand/icon-512.png', import.meta.url)); } catch { /* draw without it */ }
// The full BiteBook wordmark (dark, for light pages) for the inside-page headers (Dec 14)
let WORDMARK_BYTES = null;
try { WORDMARK_BYTES = readFileSync(new URL('../brand/bitebook-logo-dark.png', import.meta.url)); } catch { /* text instead */ }
// Website fonts (brand/fonts): Bricolage Grotesque for headlines, Inter for text, Space Mono for labels
const FONT_FILES = {};
for (const [k, u] of [
  ['display', new URL('../brand/fonts/Bricolage-ExtraBold.ttf', import.meta.url)],
  ['reg', new URL('../brand/fonts/Inter-Regular.ttf', import.meta.url)],
  ['semi', new URL('../brand/fonts/Inter-SemiBold.ttf', import.meta.url)],
  ['bold', new URL('../brand/fonts/Inter-Bold.ttf', import.meta.url)],
  ['mono', new URL('../brand/fonts/SpaceMono-Regular.ttf', import.meta.url)],
  ['monoBold', new URL('../brand/fonts/SpaceMono-Bold.ttf', import.meta.url)],
  // Fredoka: the font on our Instagram posts, used on the cover so the book matches them (Will, Dec 13)
  ['fred', new URL('../brand/fonts/Fredoka-Bold.ttf', import.meta.url)],
  ['fredSemi', new URL('../brand/fonts/Fredoka-SemiBold.ttf', import.meta.url)],
]) { try { FONT_FILES[k] = readFileSync(u); } catch { /* falls back below */ } }

// Cover collage: three wing photos from the city's partner spots (brand/cover/<city>-1..3.jpg)
const COVER = {};
for (const c of ['denver', 'nashville', 'phoenix']) {
  COVER[c] = [];
  for (const i of [1, 2, 3]) { try { COVER[c].push(readFileSync(new URL(`../brand/cover/${c}-${i}.jpg`, import.meta.url))); } catch { /* skip */ } }
}
// Wing Month cover art, styled like our Instagram posts (photo, BiteBook badge, tilted "Your Exclusive Pass" stickers).
// Rendered from an HTML template on Dec 13; the photo is a partner's wings for each city.
const WING_COVER = {};
for (const c of ['denver', 'nashville', 'phoenix']) { try { WING_COVER[c] = readFileSync(new URL(`../brand/cover/${c}-wings.jpg`, import.meta.url)); } catch { /* old cover */ } }

// Phone-shaped pages so each page fills a phone screen
const W = 360;
const H = 640;
const M = 22; // side margin

const hex = (h) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
// Same colors as getbitebook.com
const C = {
  ink: hex('#1c140f'),
  paper: hex('#f8efdd'),
  paper2: hex('#f1e4c9'),
  white: rgb(1, 1, 1),
  stub: hex('#fffaf0'),
  gold: hex('#f2ac1d'),
  tomato: hex('#e0442a'),
  red: hex('#c23a20'),
  orange: hex('#f26a0a'),
  orangeDark: hex('#a94300'),
  muted: hex('#5e4c3d'),
  line: hex('#e3d5b8'),
  teal: hex('#127e73'),
};

// Keep to characters the embedded (Latin) fonts have
function safe(s) {
  return String(s ?? '')
    .replace(/[^\x20-\x7E -ÿ‘’“”–—…•→←★✓·]/g, '');
}

function wrap(text, font, size, maxWidth) {
  const words = safe(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? line + ' ' + w : w;
    if (font.widthOfTextAtSize(test, size) <= maxWidth) line = test;
    else {
      if (line) lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  return lines;
}

const igHandle = (v) => {
  const s = String(v || '').trim();
  if (!s) return '';
  const m = s.match(/instagram\.com\/([A-Za-z0-9._]+)/i);
  return (m ? m[1] : s.replace(/^@/, '')).replace(/\/$/, '');
};
const reviewUrl = (r) => (r?.placeId
  ? `https://search.google.com/local/writereview?placeid=${encodeURIComponent(r.placeId)}`
  : `https://www.google.com/search?q=${encodeURIComponent(`${r?.name || ''} ${r?.address || ''} reviews`.trim())}`);
// A deal good at more than one location (Peckish: "either location", Sexy Pizza: "all 4 locations"): how many
const multiLoc = (r) => {
  const t = [...(r?.terms || []), r?.condition || ''].join(' ');
  const m = t.match(/all (\d+) locations/i);
  if (m) return +m[1];
  if (/(either|both) locations?/i.test(t)) return 2;
  if (/(any|all) (of (their|our) )?locations/i.test(t)) return -1;
  return 0;
};
// Directions: for a multi-location deal, a map search that shows every location; otherwise the one spot
// Each city's customer text line (same numbers as lib/ghl.js CUSTOMER_LINES); texts and calls
const CUSTOMER_PHONE = { denver: '+19832772002', nashville: '+16292768078', phoenix: '+16233236259' };
const fmtPhone = (e164) => { const d = String(e164).replace(/\D/g, '').slice(-10); return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`; };
const mapsUrl = (r, cityName = '') => multiLoc(r) ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${r?.name || ''} ${cityName}`.trim())}` : r?.mapsUrl || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${r?.name || ''} ${r?.address || ''}`.trim())}`;

export async function buildPassportPdf({ passport, coupons, siteUrl = SITE_URL, perPage = 3 }) {
  // Coupons per page: 1 (one per page) or 2, 3, 4 stacked on a page to save paper when printed (Will, Dec 14)
  const PER = [1, 2, 3, 4].includes(Number(perPage)) ? Number(perPage) : 3; // 3 per page by default (Will, Dec 14)
  const city = CITIES[passport.city];
  const EVENT = eventOf(passport); // this passport's event (Burger Blastoff, Wing Month, ...)
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const isFree = passport.source === 'free';
  doc.setTitle(`BiteBook ${EVENT.name} ${isFree ? 'Free Coupon' : 'Coupon Book'}`);
  doc.setAuthor('BiteBook');

  const F = {};
  // Website fonts; if a font file is missing from the server bundle, fall back to the standard PDF fonts
  const STD = { display: StandardFonts.HelveticaBold, reg: StandardFonts.Helvetica, semi: StandardFonts.HelveticaBold, bold: StandardFonts.HelveticaBold, mono: StandardFonts.Courier, monoBold: StandardFonts.CourierBold, fred: StandardFonts.HelveticaBold, fredSemi: StandardFonts.HelveticaBold };
  for (const k of Object.keys(STD)) {
    try { F[k] = FONT_FILES[k] ? await doc.embedFont(FONT_FILES[k], { subset: true }) : null; } catch (e) { console.error('pdf font', k, e.message); F[k] = null; }
    if (!F[k]) F[k] = await doc.embedFont(STD[k]);
  }

  const ourIg = city?.instagram || 'bitebook';
  const ourIgUrl = `https://www.instagram.com/${ourIg}/`;

  const logo = LOGO_BYTES ? await doc.embedPng(LOGO_BYTES).catch(() => null) : null;
  const wordmark = WORDMARK_BYTES ? await doc.embedPng(WORDMARK_BYTES).catch(() => null) : null;
  const badge = (page, x, y, size, border = C.gold) => {
    if (!logo) return;
    page.drawRectangle({ x, y, width: size, height: size, color: C.white, borderColor: border, borderWidth: size > 30 ? 1.5 : 0.8 });
    const pad = size * 0.06;
    page.drawImage(logo, { x: x + pad, y: y + pad, width: size - 2 * pad, height: size - 2 * pad });
  };
  const text = (page, str, x, y, font, size, color = C.ink) => page.drawText(safe(str), { x, y, font, size, color });
  const width = (str, font, size) => font.widthOfTextAtSize(safe(str), size);
  const textRight = (page, str, xRight, y, font, size, color = C.ink) => text(page, str, xRight - width(str, font, size), y, font, size, color);
  const textCenter = (page, str, y, font, size, color = C.ink, cx = W / 2) => text(page, str, cx - width(str, font, size) / 2, y, font, size, color);
  const para = (page, str, x, y, font, size, maxW, color = C.ink, lh = 1.3) => {
    for (const ln of wrap(str, font, size, maxW)) { page.drawText(ln, { x, y: y - size, font, size, color }); y -= size * lh; }
    return y;
  };
  // Tappable web link
  const link = (page, url, x, y, w, h) => {
    page.node.addAnnot(doc.context.register(doc.context.obj({
      Type: 'Annot', Subtype: 'Link', Rect: [x, y, x + w, y + h], Border: [0, 0, 0],
      A: { Type: 'Action', S: 'URI', URI: PDFString.of(url) },
    })));
  };
  // Tappable jump to another page of the book (added after every page exists)
  const jumps = [];
  const jump = (page, target, x, y, w, h) => jumps.push({ page, target, rect: [x, y, x + w, y + h] });
  // Chunky button like the site's (shadow offset), returns its bottom y
  const button = (page, label, x, yTop, w, h, { fill = C.orange, color = C.white, font = F.display, size = 13, shadow = C.ink, url, border = C.ink, icon } = {}) => {
    page.drawRectangle({ x: x + 2.5, y: yTop - h - 2.5, width: w, height: h, color: shadow });
    page.drawRectangle({ x, y: yTop - h, width: w, height: h, color: fill, borderColor: border, borderWidth: 1.4 });
    const iw = icon ? size + 5 : 0;
    let s = size; while (s > 8 && width(label, font, s) + iw > w - 14) s -= 0.5;
    const tw = width(label, font, s) + iw, tx = x + (w - tw) / 2, ty = yTop - h / 2 - s * 0.36;
    if (icon === 'star') star(page, tx + s * 0.45, ty + s * 0.36, s * 0.55);
    text(page, label, tx + (icon === 'star' ? iw : 0), ty, font, s, color);
    if (icon === 'arrow') chevron(page, tx + width(label, font, s) + 6, ty - 1, s * 0.85, color);
    if (url) link(page, url, x, yTop - h - 3, w + 3, h + 3);
    return yTop - h - 3;
  };
  // Shapes for symbols the website fonts don't have
  const chevron = (page, x, y, size, color = C.ink, dir = 1) => page.drawSvgPath(dir > 0 ? `M0 0 L${size * 0.55} ${size / 2} L0 ${size}` : `M${size * 0.55} 0 L0 ${size / 2} L${size * 0.55} ${size}`,
    { x, y: y + size, borderColor: color, borderWidth: Math.max(1.2, size / 6) });
  const star = (page, cx, cy, r, color = C.gold) => {
    const pts = []; for (let k = 0; k < 10; k++) { const a = -Math.PI / 2 + k * Math.PI / 5, rr = k % 2 ? r * 0.45 : r; pts.push(`${(cx + rr * Math.cos(a)).toFixed(2)} ${(rr * Math.sin(a)).toFixed(2)}`); }
    page.drawSvgPath(`M${pts.join(' L')} Z`.replace(/(-?[\d.]+) (-?[\d.]+)/g, (m, a, b) => `${a} ${b}`), { x: 0, y: cy, color, borderColor: C.ink, borderWidth: 0.6 });
  };
  // Big spender bonus: its own colored block under the deal, reward first, so it reads as an extra and not a rule.
  // Returns the block's height; draws only when a page is given.
  const STYLE = process.env.BONUS_STYLE || 'gold';
  const bonusBlock = (page, b, x, yTop, w, size) => {
    const look = { gold: [C.gold, C.ink, C.ink], teal: [C.teal, C.white, C.gold], plus: [C.ink, C.paper, C.gold] }[STYLE];
    const inX = STYLE === 'plus' ? 26 : 9, lab = Math.max(5.6, size * 0.6);
    let sz = size, ls = wrap(b.text, F.display, sz, w - inX - 9);
    while (ls.length > 2 && sz > 7) { sz -= 0.25; ls = wrap(b.text, F.display, sz, w - inX - 9); }
    const h = 6 + lab + 3 + ls.length * (sz + 2) + 4;
    if (!page) return h;
    rrect(page, x, yTop - h, w, h, 8, { color: look[0] });
    if (STYLE === 'plus') { page.drawCircle({ x: x + 14, y: yTop - h / 2, size: 7.5, color: C.gold }); textCenter(page, '+', yTop - h / 2 - 4, F.display, 12, C.ink, x + 14); }
    let yy = yTop - 6 - lab;
    if (STYLE === 'plus') text(page, `BONUS WHEN YOU SPEND $${b.min}+`, x + inX, yy, F.monoBold, lab, look[2]);
    else { star(page, x + inX + 3, yy + lab / 2 - 0.6, lab * 0.55, look[2]); text(page, `BIG SPENDER BONUS · SPEND $${b.min}+`, x + inX + 9, yy, F.monoBold, lab, look[2]); }
    yy -= 3;
    for (const ln of ls) { yy -= sz; text(page, ln, x + inX, yy, F.display, sz, look[1]); yy -= 2; }
    return h;
  };
  // Small pill link (Instagram / Website / Directions)
  const pill = (page, label, x, yTop, url) => {
    const s = 8.5, w = width(label, F.monoBold, s) + 18, h = 19;
    page.drawRectangle({ x, y: yTop - h, width: w, height: h, color: C.stub, borderColor: C.ink, borderWidth: 1 });
    text(page, label, x + 9, yTop - h / 2 - 3, F.monoBold, s, C.ink);
    link(page, url, x, yTop - h, w, h);
    return x + w + 6;
  };

  // Rounded rectangle (x, y = bottom-left)
  const rrect = (page, x, y, w, h, r, opts) => page.drawSvgPath(
    `M${r} 0 H${w - r} Q${w} 0 ${w} ${r} V${h - r} Q${w} ${h} ${w - r} ${h} H${r} Q0 ${h} 0 ${h - r} V${r} Q0 0 ${r} 0 Z`, { x, y: y + h, ...opts });
  // Regional skyline, drawn across the page with its base at y: Denver mountains, Phoenix desert, Nashville skyline
  const scene = (page, y, h, { far = C.paper2, near = C.line, accent = C.gold, opacity = 1 } = {}) => {
    const cityId = passport.city;
    const poly = (pts, color) => page.drawSvgPath(`M0 ${h} ` + pts.map(([px, py]) => `L${(px * W).toFixed(1)} ${(h - py * h).toFixed(1)}`).join(' ') + ` L${W} ${h} Z`, { x: 0, y: y + h, color, opacity });
    if (cityId === 'denver') {
      poly([[0, .35], [.08, .62], [.16, .45], [.27, .95], [.36, .55], [.45, .78], [.55, .5], [.66, .9], [.76, .52], [.86, .72], [.95, .48], [1, .58]], far);
      // snow caps on the tall peaks
      for (const [px, py] of [[.27, .95], [.66, .9]]) page.drawSvgPath(`M${px * W - 9} ${h - (py - .2) * h} L${px * W} ${h - py * h} L${px * W + 9} ${h - (py - .2) * h} L${px * W + 4} ${h - (py - .15) * h} L${px * W} ${h - (py - .2) * h} L${px * W - 4} ${h - (py - .15) * h} Z`, { x: 0, y: y + h, color: C.white, opacity });
      poly([[0, .2], [.12, .42], [.22, .28], [.34, .5], [.46, .25], [.58, .45], [.7, .24], [.83, .4], [.93, .26], [1, .34]], near);
    } else if (cityId === 'phoenix') {
      page.drawCircle({ x: W * .78, y: y + h * .62, size: h * .2, color: accent, opacity: opacity * 0.7 });
      poly([[0, .3], [.1, .3], [.14, .55], [.3, .55], [.34, .3], [.55, .3], [.6, .45], [.72, .45], [.76, .3], [1, .3]], far);
      poly([[0, .14], [.3, .18], [.6, .12], [1, .17]], near);
      const cactus = (cx, ch) => {
        const base = y + h * .14, lw = Math.max(3, ch * .14);
        const ln = (x1, y1, x2, y2) => page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: lw, color: near, opacity, lineCap: LineCapStyle.Round });
        ln(cx, base, cx, base + ch);
        ln(cx - ch * .3, base + ch * .45, cx - ch * .3, base + ch * .75); ln(cx - ch * .3, base + ch * .45, cx, base + ch * .45);
        ln(cx + ch * .3, base + ch * .55, cx + ch * .3, base + ch * .85); ln(cx + ch * .3, base + ch * .55, cx, base + ch * .55);
      };
      cactus(W * .12, h * .62); cactus(W * .9, h * .5); cactus(W * .47, h * .4);
    } else {
      // Nashville: rolling hills and a skyline with the twin-spired tower
      poly([[0, .25], [.15, .38], [.35, .26], [.55, .36], [.75, .24], [1, .34]], far);
      const bx = [[.22, .5, .07], [.30, .7, .06], [.37, .58, .06], [.44, .82, .08], [.53, .62, .06], [.6, .48, .07], [.68, .66, .05]];
      for (const [px, ph, pw] of bx) page.drawRectangle({ x: px * W, y: y + h * .15, width: pw * W, height: ph * h - h * .15, color: near, opacity });
      // twin spires on the tallest building
      const tx = .44 * W, tw = .08 * W, top = y + h * .82;
      page.drawLine({ start: { x: tx + tw * .15, y: top }, end: { x: tx + tw * .15, y: top + h * .14 }, thickness: 2, color: near, opacity });
      page.drawLine({ start: { x: tx + tw * .85, y: top }, end: { x: tx + tw * .85, y: top + h * .14 }, thickness: 2, color: near, opacity });
      poly([[0, .15], [.2, .2], [.5, .13], [.8, .19], [1, .14]], far);
    }
  };

  // Restaurant logos (our cached copy of each logo, on white). Fetched once per book; skipped if slow or missing.
  const logoCache = new Map();
  async function restaurantLogo(r) {
    const src = logoSrc(passport.city, [r.sheetName, r.name], r.logo);
    if (!src) return null;
    if (logoCache.has(src)) return logoCache.get(src);
    let img = null;
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 4000);
      const res = await fetch(src.startsWith('http') ? src : `${SITE_URL}${src}`, { signal: ctl.signal });
      clearTimeout(t);
      if (res.ok) {
        let b = new Uint8Array(await res.arrayBuffer());
        // Logos show as small circles: shrink to 160px on white and save as JPEG (about 6 KB instead of 100-180 KB),
        // so the book downloads fast on a phone (Will, Dec 15: "they take awhile to load")
        try {
          const sharp = (await import('sharp')).default;
          b = new Uint8Array(await sharp(Buffer.from(b)).resize(160, 160, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 85 }).toBuffer());
        } catch { /* keep the original */ }
        img = b[0] === 0x89 ? await doc.embedPng(b) : (b[0] === 0xff ? await doc.embedJpg(b) : null);
      }
    } catch { img = null; }
    logoCache.set(src, img);
    return img;
  }

  const items = coupons
    .map((c) => ({ coupon: c, r: restaurantById(c.restaurant_id) }))
    .filter((x) => x.r && x.r.active)
    .sort((a, b) => a.r.name.localeCompare(b.r.name));

  const holder = passport.name ? safe(passport.name).trim() : '';
  const label = passportLabel(passport.id);
  // The buyer's own referral link (lib/next-deal.js): refer-3 program (Will, Dec 15). Friends buy this book at the
  // regular price through it; refCount = paid books bought through it so far. Sample books show a made-up link.
  let refUrl = null, refCount = null;
  if (!isFree) {
    if (/^bbSAMPLE/.test(passport.id)) { refUrl = 'getbitebook.com/ref/SAMPLEABC'; refCount = 1; }
    else {
      try {
        const nd = await import('./next-deal.js'); refUrl = await nd.referralLink(passport);
        const code = String(refUrl || '').split('/ref/')[1];
        const { query } = await import('./db.js');
        if (code) refCount = (await query(`SELECT COALESCE(SUM(quantity), 0)::int AS n FROM checkouts WHERE source = $1 AND status = 'paid' AND event = $2`, [`ref-${code}`, EVENT.id]))[0]?.n ?? null;
      } catch { refUrl = refUrl || null; }
    }
    // On the test site, the link points at the test site too
    if (refUrl && siteUrl !== SITE_URL) refUrl = refUrl.replace(/^(https?:\/\/)?(www\.)?getbitebook\.com/, siteUrl.replace(/^https?:\/\//, ''));
  }
  // Lineup pages: compact rows (Will, Dec 13: smaller, more per page). 16 on the first page, 17 after.
  const FIRST_LIST = 16, PER_LIST_PAGE = 17;
  const listPages = isFree ? 0 : 1 + Math.max(0, Math.ceil((items.length - FIRST_LIST) / PER_LIST_PAGE));
  const listStart = (pi) => (pi === 0 ? 0 : FIRST_LIST + (pi - 1) * PER_LIST_PAGE);
  const pages = {}; // page objects by role, for jumps

  function header(p, title) {
    if (wordmark) { const wh = 15; p.drawImage(wordmark, { x: M, y: H - 33, width: wh * wordmark.width / wordmark.height, height: wh }); }
    else { badge(p, M, H - 34, 18, C.ink); text(p, 'BiteBook', M + 24, H - 28.5, F.display, 12, C.ink); }
    textRight(p, safe(title), W - M, H - 27, F.mono, 7, C.muted);
    p.drawLine({ start: { x: M, y: H - 42 }, end: { x: W - M, y: H - 42 }, thickness: 0.6, color: C.line });
  }
  function footer(p) {
    text(p, `@${ourIg}`, M, 12, F.monoBold, 7, C.red);
    link(p, ourIgUrl, M - 4, 4, width(`@${ourIg}`, F.monoBold, 7) + 8, 18);
    textRight(p, 'getbitebook.com', W - M, 12, F.mono, 7, C.muted);
    link(p, siteUrl, W - M - 80, 4, 80, 18);
  }
  const bg = (p, color = C.paper) => p.drawRectangle({ x: 0, y: 0, width: W, height: H, color });

  // ---------- Cover: an event pass with the city's skyline ----------
  async function coverPage() {
    if (EVENT.id === 'wings') return wingCover();
    const p = doc.addPage([W, H]);
    bg(p);
    // Top: BiteBook presents
    const word = 'BiteBook', ws = 15, bs = 22, gap = 7;
    const lw = (logo ? bs + gap : 0) + width(word, F.display, ws);
    const lx = (W - lw) / 2;
    badge(p, lx, H - 50, bs, C.ink);
    text(p, word, lx + (logo ? bs + gap : 0), H - 44, F.display, ws, C.ink);
    textCenter(p, 'PRESENTS', H - 64, F.monoBold, 7.5, C.red);
    // Three snapshots from the city's spots
    const photos = [];
    for (const b of COVER[passport.city] || []) { try { photos.push(await doc.embedJpg(b)); } catch { /* skip */ } }
    const snaps = [{ x: 40, y: 420, rot: 7, s: 112 }, { x: 206, y: 426, rot: -6, s: 112 }, { x: 118, y: 402, rot: -2, s: 124 }];
    photos.forEach((img, k) => {
      const { x, y, rot, s } = snaps[k];
      const fw = s + 10, fh = s + 22;
      p.drawRectangle({ x: x + 2, y: y - 2, width: fw, height: fh, color: C.ink, opacity: 0.18, rotate: degrees(rot) });
      p.drawRectangle({ x, y, width: fw, height: fh, color: C.white, rotate: degrees(rot) });
      const r = (rot * Math.PI) / 180, ox = 5, oy = 17;
      p.drawImage(img, { x: x + ox * Math.cos(r) - oy * Math.sin(r), y: y + ox * Math.sin(r) + oy * Math.cos(r), width: s, height: s, rotate: degrees(rot) });
    });
    // Title
    let y = 360;
    textCenter(p, 'YOUR EXCLUSIVE PASS TO', y, F.monoBold, 8.5, C.red);
    y -= 36;
    textCenter(p, EVENT.name, y, F.display, 36, C.ink);
    y -= 22;
    const sub = isFree ? `One free ${EVENT.food} deal at ${items[0] ? items[0].r.name : 'a local spot'}` : `${items.length} local ${EVENT.food} spots · one deal at each`;
    textCenter(p, sub, y, F.reg, 11, C.muted);
    y -= 18;
    textCenter(p, EVENT.datesLabel, y, F.semi, 11, C.ink);
    y -= 28;
    if (!isFree) {
      const bw = 150, bh = 30;
      rrect(p, (W - bw) / 2, y - bh, bw, bh, 15, { color: C.orange });
      const t = 'Start here', ts = 12.5;
      text(p, t, (W - width(t, F.display, ts) - 10) / 2, y - bh / 2 - 4.5, F.display, ts, C.white);
      chevron(p, (W + width(t, F.display, ts) - 10) / 2 + 6, y - bh / 2 - 5, 10, C.white);
      jump(p, 'list', (W - bw) / 2, y - bh, bw, bh);
    }
    // The city's skyline above the pass stub
    const sh = 84;
    scene(p, sh, 120, { far: hex('#f0dcb4'), near: hex('#e7c58a'), accent: C.gold });
    p.drawRectangle({ x: 0, y: 0, width: W, height: sh, color: C.ink });
    text(p, isFree ? 'FREE DEAL' : 'PASS HOLDER', M, sh - 22, F.monoBold, 7, C.gold);
    text(p, holder || 'BiteBooker', M, sh - 40, F.display, 15, C.paper);
    text(p, `NO. ${label}`, M, sh - 55, F.mono, 7.5, C.paper2);
    textRight(p, 'ADMIT ONE', W - M, sh - 40, F.monoBold, 9, C.gold);
    const igl = `@${ourIg}`;
    text(p, igl, M, 12, F.monoBold, 7.5, C.gold);
    link(p, ourIgUrl, M - 4, 4, width(igl, F.monoBold, 7.5) + 8, 18);
    textRight(p, 'getbitebook.com', W - M, 12, F.mono, 7.5, C.paper2);
    pages.cover = p;
  }

  // ---------- Wing Month cover, matching our Instagram posts (Will, Dec 13) ----------
  // The art (photo, BiteBook badge, tilted pass stickers) is one image; the words below it and the pass stub are drawn here.
  // Cover scene for each city: simple single-line drawings in orange (Will, Dec 14: "less realistic, single line").
  // Kept mostly on the right so the "See the lineup" button stays clear.
  function coverScene(p, y0, orange) {
    const h = 130, lw = 1.8, cream = hex('#FFF8EE'), HZ = h - 14; // horizon (SVG coords, y down)
    const stroke = (d) => p.drawSvgPath(d, { x: 0, y: y0 + h, borderColor: orange, borderWidth: lw, borderLineCap: LineCapStyle.Round });
    const Y = (sy) => y0 + h - sy; // SVG y -> page y
    // Outlined fat stroke: orange line, then a thinner cream line on top, so joined pieces read as one outline
    const fat = (segs, t) => {
      for (const [x1, y1, x2, y2] of segs) p.drawLine({ start: { x: x1, y: Y(y1) }, end: { x: x2, y: Y(y2) }, thickness: t, color: orange, lineCap: LineCapStyle.Round });
      for (const [x1, y1, x2, y2] of segs) p.drawLine({ start: { x: x1, y: Y(y1) }, end: { x: x2, y: Y(y2) }, thickness: t - 2 * lw, color: cream, lineCap: LineCapStyle.Round });
    };
    const cityId = passport.city;
    if (cityId === 'denver') {
      stroke(`M0 ${HZ} L170 ${HZ} L205 74 L222 90 L258 34 L282 66 L298 52 L336 ${HZ - 10} L346 ${HZ} L${W} ${HZ}`);
      stroke('M246 52 L252 57 L258 50 L264 57 L270 52');
      stroke('M289 61 L294 65 L298 60 L302 65 L306 61');
      p.drawCircle({ x: 196, y: Y(40), size: 9, borderColor: orange, borderWidth: lw });
    } else if (cityId === 'phoenix') {
      stroke(`M0 ${HZ} L206 ${HZ} L214 94 L250 94 L256 ${HZ} L${W} ${HZ}`);
      stroke(`M262 ${HZ} A17 17 0 0 1 296 ${HZ}`);
      // saguaro
      fat([[322, HZ, 322, 44], [322, 84, 308, 84], [308, 84, 308, 64], [322, 74, 336, 74], [336, 74, 336, 56]], 11);
      p.drawLine({ start: { x: 300, y: Y(HZ) }, end: { x: 344, y: Y(HZ) }, thickness: lw, color: orange, lineCap: LineCapStyle.Round });
    } else {
      // Nashville: skyline with the twin-spired tower, then a guitar
      stroke(`M0 ${HZ} L222 ${HZ} L222 84 L236 84 L236 ${HZ} L240 ${HZ} L240 46 L240 32 L245 32 L245 46 L251 40 L257 46 L257 32 L262 32 L262 ${HZ} L266 ${HZ} L266 70 L280 70 L280 ${HZ} L${W} ${HZ}`);
      // guitar: two round bulbs and a neck, drawn as one outline
      const gx = 320, cy1 = HZ - 22, cy2 = HZ - 48;
      p.drawLine({ start: { x: gx, y: Y(cy2) }, end: { x: gx, y: Y(18) }, thickness: 8, color: orange, lineCap: LineCapStyle.Round });
      p.drawCircle({ x: gx, y: Y(cy1), size: 20 + lw / 2, color: orange });
      p.drawCircle({ x: gx, y: Y(cy2), size: 14 + lw / 2, color: orange });
      p.drawLine({ start: { x: gx, y: Y(cy2) }, end: { x: gx, y: Y(18) }, thickness: 8 - 2 * lw, color: cream, lineCap: LineCapStyle.Round });
      p.drawCircle({ x: gx, y: Y(cy1), size: 20 - lw / 2, color: cream });
      p.drawCircle({ x: gx, y: Y(cy2), size: 14 - lw / 2, color: cream });
      p.drawCircle({ x: gx, y: Y(cy2 + 10), size: 5, borderColor: orange, borderWidth: lw });
      stroke(`M${gx - 7} ${cy1 + 6} L${gx + 7} ${cy1 + 6}`);
      // a music note
      stroke('M292 50 L292 26 L302 22 L302 44');
      p.drawEllipse({ x: 289, y: Y(50), xScale: 4, yScale: 3, color: orange });
      p.drawEllipse({ x: 299, y: Y(44), xScale: 4, yScale: 3, color: orange });
    }
  }

  async function wingCover() {
    // Clean, fresh cover with no big photo (Will, Dec 14): wordmark, big title, the dates,
    // the partner logos inside, one orange button, and the pass holder strip.
    const p = doc.addPage([W, H]);
    const L = 22, orange = hex('#F26A0A'), cream = hex('#FFF8EE'), ink = C.ink;
    p.drawRectangle({ x: 0, y: 0, width: W, height: H, color: cream });
    // soft circles for a little life
    p.drawCircle({ x: W + 10, y: H - 150, size: 70, color: hex('#FFE3C7') });
    if (wordmark) { const wh = 20; p.drawImage(wordmark, { x: L, y: H - 46, width: wh * wordmark.width / wordmark.height, height: wh }); }
    else text(p, 'BiteBook', L, H - 42, F.display, 20, ink);
    const cityName = (city?.name || '').toUpperCase();
    if (cityName) {
      const cs = 9.5, cw = width(cityName, F.semi, cs) + 22;
      rrect(p, W - L - cw, H - 48, cw, 22, 11, { borderColor: ink, borderWidth: 1.2 });
      text(p, cityName, W - L - cw + 11, H - 40.5, F.semi, cs, ink);
    }
    // Layout (Will, Dec 14: no logos): big stacked title, the line under it, the date ticket, the button, then the city drawing.
    text(p, isFree ? 'YOUR FREE DEAL FOR' : 'YOUR EXCLUSIVE PASS TO', L, H - 108, F.monoBold, 8, orange);
    const words = EVENT.name.split(' ');
    const lines = words.length === 2 ? words : [EVENT.name];
    let ts = 70; while (ts > 30 && lines.some((ln) => width(ln, F.display, ts) > W - 2 * L)) ts -= 2;
    lines.forEach((ln, i) => text(p, ln, L - 2, H - 108 - ts * 0.95 * (i + 1), F.display, ts, ink));
    const titleBottom = H - 108 - ts * 0.95 * lines.length;
    const sub = isFree ? (items[0] ? items[0].r.name : `One free ${EVENT.food} deal`) : `${items.length} local ${EVENT.food} spots. One deal at each.`;
    let ss = 14; while (ss > 9 && width(sub, F.semi, ss) > W - 2 * L) ss -= 0.5;
    text(p, sub, L, titleBottom - 26, F.semi, ss, C.muted);
    // Dates: a plain line, no ticket (Sam, Dec 15: the ticket looked cheesy)
    const dl = EVENT.startShort && EVENT.endLabel ? `${EVENT.startShort} – ${EVENT.endLabel.replace(/, \d{4}$/, '')}` : EVENT.datesLabel;
    const ty = titleBottom - 86;
    p.drawLine({ start: { x: L, y: ty + 30 }, end: { x: W - L, y: ty + 30 }, thickness: 0.8, color: hex('#E3D3BA') });
    text(p, 'VALID', L, ty + 12, F.monoBold, 7.5, orange);
    let ds = 22; while (ds > 14 && width(dl, F.display, ds) > W - 2 * L - 60) ds -= 1;
    text(p, dl, L + 46, ty + 8, F.display, ds, ink);
    p.drawLine({ start: { x: L, y: ty - 6 }, end: { x: W - L, y: ty - 6 }, thickness: 0.8, color: hex('#E3D3BA') });
    const btnY = ty - 34 - 40;
    // City scene along the bottom: Denver mountains, Phoenix desert and cactus, Nashville skyline
    coverScene(p, 95, orange);
    if (!isFree) {
      const bt = 'See the lineup', bs = 14, bw = width(bt, F.display, bs) + 52, bh = 40, by = btnY;
      rrect(p, L, by, bw, bh, 20, { color: orange });
      text(p, bt, L + 18, by + 14, F.display, bs, C.white);
      chevron(p, L + bw - 22, by + 19, 8, C.white);
      jump(p, 'list', L, by, bw, bh);
    }
    // Pass strip
    p.drawLine({ start: { x: L, y: 94 }, end: { x: W - L, y: 94 }, thickness: 0.8, color: hex('#E3D3BA') });
    text(p, isFree ? 'FREE DEAL FOR' : 'PASS HOLDER', L, 74, F.monoBold, 6.5, orange);
    let hs = 17; const hn = holder || 'BiteBooker'; while (hs > 10 && width(hn, F.display, hs) > W - 2 * L - 110) hs -= 0.5;
    text(p, hn, L, 54, F.display, hs, ink);
    textRight(p, 'NO.', W - L, 74, F.monoBold, 6.5, orange);
    textRight(p, label, W - L, 55, F.monoBold, 11, ink);
    const igl = `@${ourIg}`;
    text(p, igl, L, 18, F.semi, 8, C.muted);
    link(p, ourIgUrl, L - 4, 10, width(igl, F.semi, 8) + 8, 18);
    textRight(p, 'getbitebook.com', W - L, 18, F.semi, 8, C.muted);
    link(p, siteUrl, W - L - 80, 10, 80, 18);
    pages.cover = p;
  }

  // ---------- Restaurant list (tap a name to jump to its coupon) ----------
  function listPagesBuild() {
    for (let pi = 0; pi < listPages; pi++) {
      const p = doc.addPage([W, H]);
      if (pi === 0) pages.list = p;
      bg(p);
      header(p, EVENT.name.toUpperCase());
      let y = H - 66;
      if (pi === 0) {
        text(p, 'Every spot on your pass', M, y - 19, F.display, 19);
        y -= 28;
        text(p, 'Tap a restaurant to jump to its perk.', M, y - 10, F.reg, 9.5, C.muted);
        y -= 20;
      } else {
        text(p, `The lineup (${pi + 1}/${listPages})`, M, y - 15, F.display, 15);
        y -= 24;
      }
      const slice = items.slice(listStart(pi), listStart(pi) + (pi === 0 ? FIRST_LIST : PER_LIST_PAGE));
      const rowH = 29;
      slice.forEach(({ r }, k) => {
        const idx = listStart(pi) + k;
        let ns = 10.5; while (ns > 8 && width(r.name, F.display, ns) > W - 2 * M - 30) ns -= 0.5;
        text(p, r.name, M, y - 12, F.display, ns);
        const area = r.area || '';
        const sub = wrap(`${r.short || r.deal}${area ? ` · ${area}` : ''}`, F.reg, 7.8, W - 2 * M - 30)[0] || '';
        text(p, sub, M, y - 23, F.reg, 7.8, C.muted);
        chevron(p, W - M - 7, y - 19, 8, C.red);
        p.drawLine({ start: { x: M, y: y - rowH + 4 }, end: { x: W - M, y: y - rowH + 4 }, thickness: 0.6, color: C.line });
        jump(p, `coupon-${idx}`, M, y - rowH + 5, W - 2 * M, rowH - 6);
        y -= rowH;
      });
      if (pi === listPages - 1) {
        y -= 6;
        y = para(p, 'More restaurants may join during the event. Your pass link always has the latest list.', M, y, F.reg, 8.8, W - 2 * M, C.muted, 1.35);
      }
      footer(p);
    }
  }

  // ---------- Coupon pages (clean: logo, name, deal, short terms, two small actions, the server's stub) ----------
  async function couponPages() {
    const logos = await Promise.all(items.map(({ r }) => restaurantLogo(r)));
    if (PER > 1) return stackedCoupons(logos);
    items.forEach(({ coupon, r }, i) => {
      const p = doc.addPage([W, H]);
      pages[`coupon-${i}`] = p;
      bg(p);
      // Slim top bar
      text(p, `${String(i + 1).padStart(2, '0')} / ${String(items.length).padStart(2, '0')}`, M, H - 26, F.mono, 7.5, C.muted);
      if (pages.list) {
        const t = 'All spots', tw = width(t, F.semi, 9);
        chevron(p, W - M - tw - 10, H - 27, 7, C.red, -1);
        text(p, t, W - M - tw, H - 26, F.semi, 9, C.red);
        jump(p, pages.list, W - M - tw - 16, H - 36, tw + 20, 22);
      }
      p.drawLine({ start: { x: M, y: H - 38 }, end: { x: W - M, y: H - 38 }, thickness: 0.6, color: C.line });

      // Logo + name
      let y = H - 56;
      const lg = logos[i], ls = 54;
      let tx = M;
      if (lg) {
        p.drawCircle({ x: M + ls / 2, y: y - ls / 2, size: ls / 2, color: C.white, borderColor: C.line, borderWidth: 1 });
        const d = lg.scaleToFit(ls * 0.72, ls * 0.72);
        p.drawImage(lg, { x: M + (ls - d.width) / 2, y: y - ls / 2 - d.height / 2, width: d.width, height: d.height });
        tx = M + ls + 12;
      }
      const nw = W - M - tx;
      let ns = 20; while (ns > 14 && wrap(r.name, F.display, ns, nw).length > 2) ns -= 1;
      const nameLines = wrap(r.name, F.display, ns, nw);
      let ny = y - (lg ? Math.max(0, (ls - nameLines.length * ns * 1.1 - 12) / 2) : 0);
      for (const ln of nameLines) { ny -= ns; text(p, ln, tx, ny, F.display, ns); ny -= ns * 0.12; }
      ny -= 4;
      text(p, wrap(r.address, F.reg, 8.5, nw)[0] || '', tx, ny - 8, F.reg, 8.5, C.muted);
      y = Math.min(ny - 16, y - (lg ? ls : 0)) - 8;
      // Their links, as plain text links
      const ig = igHandle(r.instagram);
      const lks = [];
      if (ig) lks.push(['Instagram', `https://www.instagram.com/${ig}/`]);
      if (r.website) lks.push(['Website', /^https?:/i.test(r.website) ? r.website : `https://${r.website}`]);
      lks.push(['Get Directions', mapsUrl(r, city?.name)]);
      let lx2 = M;
      lks.forEach(([t, u], k) => {
        if (k) { text(p, '·', lx2, y - 9, F.semi, 9.5, C.muted); lx2 += 9; }
        text(p, t, lx2, y - 9, F.semi, 9.5, C.red);
        link(p, u, lx2 - 2, y - 14, width(t, F.semi, 9.5) + 4, 16);
        lx2 += width(t, F.semi, 9.5) + 6;
      });
      y -= 30;

      // The deal: a soft card
      const dealLines = wrap(r.short || r.deal, F.display, 17, W - 2 * M - 32);
      const dh = 30 + dealLines.length * 20 + 6;
      rrect(p, M, y - dh, W - 2 * M, dh, 10, { color: C.stub, borderColor: C.gold, borderWidth: 1.4 });
      text(p, 'YOUR DEAL', M + 16, y - 17, F.monoBold, 7, C.red);
      let dy = y - 22;
      for (const ln of dealLines) { dy -= 18; text(p, ln, M + 16, dy, F.display, 17); dy -= 2; }
      y -= dh + (r.bonus ? 5 : 12);
      if (r.bonus) y -= bonusBlock(p, r.bonus, M, y, W - 2 * M, 14) + 12;

      // Terms: the restaurant's own, then one short line for the rest
      const own = (r.terms || []).join(' · ');
      if (own) y = para(p, own, M, y, F.semi, 9, W - 2 * M, C.ink, 1.4);
      y = para(p, `Valid ${EVENT.datesLabel}. One-time use. Tax, tip and extras not included.`, M, y - 2, F.reg, 8.5, W - 2 * M, C.muted, 1.4);
      y -= 16;

      // Two small actions
      const pw = (W - 2 * M - 10) / 2, ph = 26;
      rrect(p, M, y - ph, pw, ph, 13, { borderColor: C.ink, borderWidth: 1 });
      star(p, M + 18, y - ph / 2 - 0.5, 5.5);
      text(p, 'Rate your visit', M + 28, y - ph / 2 - 3.2, F.semi, 9.5);
      link(p, `${siteUrl}/rate/${coupon.token}`, M, y - ph, pw, ph);
      rrect(p, M + pw + 10, y - ph, pw, ph, 13, { color: C.ink });
      const tg = `Tag @${ourIg}`;
      let tgs = 9.5; while (tgs > 7 && width(tg, F.semi, tgs) > pw - 20) tgs -= 0.25;
      textCenter(p, tg, y - ph / 2 - 3.2, F.semi, tgs, C.paper, M + pw + 10 + pw / 2);
      link(p, ourIgUrl, M + pw + 10, y - ph, pw, ph);
      y -= ph + 6;
      textCenter(p, 'Tag us in your pics while you\'re out to get 50% off our next event.', y - 8, F.reg, 7.8, C.muted);

      // Skyline, then the server's stub
      const stubTop = 170;
      scene(p, stubTop, 44, { far: hex('#efe0c2'), near: hex('#e6cf9f'), accent: hex('#f3d68c') });
      p.drawRectangle({ x: 0, y: 0, width: W, height: stubTop, color: C.stub });
      p.drawLine({ start: { x: 0, y: stubTop }, end: { x: W, y: stubTop }, thickness: 1, color: C.muted, dashArray: [4, 3] });
      const qrSize = 116;
      const qx = W - M - qrSize, qy = 28;
      const url = `${siteUrl}/r/${coupon.token}`;
      drawQr(p, url, qx, qy, qrSize);
      link(p, `${url}?via=tap`, qx, qy, qrSize, qrSize);
      const colW = qx - M - 14;
      let sy = stubTop - 24;
      text(p, 'FOR YOUR SERVER', M, sy, F.monoBold, 7, C.red);
      sy -= 4;
      sy = para(p, 'Scan or tap the QR code, then slide to redeem.', M, sy, F.semi, 10.5, colW, C.ink, 1.3);
      sy -= 10;
      const bh = 26;
      rrect(p, M, sy - bh, colW, bh, 13, { color: C.orange });
      textCenter(p, 'No scanner? Tap here', sy - bh / 2 - 3.5, F.semi, 10, C.white, M + colW / 2);
      link(p, `${url}?via=tap`, M, sy - bh, colW, bh);
      sy -= bh + 8;
      text(p, `${holder ? holder.toUpperCase() + ' · ' : ''}NO. ${label}`, M, sy - 6, F.mono, 6.8, C.muted);
    });
  }

  // ---------- Stacked coupons: 2, 3 or 4 on a page (fewer pages to print) ----------
  // Each coupon is a card: logo + name, address, links, the deal, short terms, and a QR the server scans
  // (or the guest taps). Review and tag-us live once at the bottom of the page instead of on every card.
  function fit1(s, font, size, w) {
    s = safe(s); if (width(s, font, size) <= w) return s;
    while (s.length > 1 && width(s + '…', font, size) > w) s = s.slice(0, -1);
    return s.trimEnd() + '…';
  }
  function stackedCoupons(logos) {
    const top = H - 46, bottom = 46, ch = (top - bottom) / PER;
    const Z = { 2: { logo: 44, name: 19, deal: 16, q: 124, gap: 12 }, 3: { logo: 30, name: 14, deal: 12.5, q: 100, gap: 5 }, 4: { logo: 26, name: 12.5, deal: 11.5, q: 84, gap: 4 } }[PER];
    for (let start = 0; start < items.length; start += PER) {
      const p = doc.addPage([W, H]);
      bg(p);
      const end = Math.min(start + PER, items.length);
      const vd = EVENT.startShort && EVENT.endLabel ? `${EVENT.startShort} – ${EVENT.endLabel.replace(/, \d{4}$/, '')}` : EVENT.datesLabel;
      text(p, `VALID ${vd.toUpperCase()}`, M, H - 26, F.monoBold, 7.5, C.red);
      text(p, `PERKS ${start + 1}${end > start + 1 ? `–${end}` : ''} OF ${items.length}`, M, H - 37, F.mono, 6.5, C.muted);
      if (pages.list) {
        const t = 'All spots', tw = width(t, F.semi, 9);
        chevron(p, W - M - tw - 10, H - 27, 7, C.red, -1);
        text(p, t, W - M - tw, H - 26, F.semi, 9, C.red);
        jump(p, pages.list, W - M - tw - 16, H - 36, tw + 20, 22);
      }
      for (let i = start; i < end; i++) {
        const { coupon, r } = items[i];
        pages[`coupon-${i}`] = p;
        const k = i - start;
        const cy = top - k * ch; // top of this card's slot
        const cx = M - 8, cw = W - 2 * M + 16, chh = ch - 10;
        rrect(p, cx, cy - 5 - chh, cw, chh, 12, { color: C.stub, borderColor: C.line, borderWidth: 1 });
        if (k > 0) p.drawLine({ start: { x: 8, y: cy }, end: { x: W - 8, y: cy }, thickness: 0.6, color: C.muted, dashArray: [3, 3] });
        const pad = 12, innerTop = cy - 5 - pad;
        // Right: QR (scan or tap), number
        const q = Math.min(Z.q, chh - 2 * pad - 16);
        const qx = cx + cw - pad - q, qy = innerTop - 12 - q;
        text(p, `${String(i + 1).padStart(2, '0')} / ${String(items.length).padStart(2, '0')}`, qx, innerTop - 6, F.mono, 6.5, C.muted);
        const url = `${siteUrl}/r/${coupon.token}`;
        drawQr(p, url, qx, qy, q);
        link(p, `${url}?via=tap`, qx, qy, q, q);
        textCenter(p, 'SCAN OR TAP TO REDEEM', qy - 9, F.monoBold, PER === 4 ? 5.6 : 6, C.red, qx + q / 2);
        // Left column
        const lx = cx + pad, lw = qx - 12 - lx;
        let y = innerTop;
        const lg = logos[i], ls = Z.logo;
        let tx = lx;
        if (lg) {
          p.drawCircle({ x: lx + ls / 2, y: y - ls / 2, size: ls / 2, color: C.white, borderColor: C.line, borderWidth: 1 });
          const d = lg.scaleToFit(ls * 0.72, ls * 0.72);
          p.drawImage(lg, { x: lx + (ls - d.width) / 2, y: y - ls / 2 - d.height / 2, width: d.width, height: d.height });
          tx = lx + ls + 8;
        }
        const nw = lx + lw - tx;
        let ns = Z.name; while (ns > 9 && width(r.name, F.display, ns) > nw) ns -= 0.5;
        const nameLn = fit1(r.name, F.display, ns, nw);
        const nLoc = multiLoc(r);
        const addr = fit1(nLoc ? `${nLoc === 2 ? 'Both' : nLoc > 2 ? `All ${nLoc}` : 'All'} locations · tap Directions for the closest` : (r.address || r.area || ''), F.reg, 7.3, nw);
        const blockH = ns + 3 + 8;
        let ny = y - Math.max(0, ((lg ? ls : blockH) - blockH) / 2) - ns + 1;
        text(p, nameLn, tx, ny, F.display, ns);
        if (addr) text(p, addr, tx, ny - 11, F.reg, 7.3, C.muted);
        y -= Math.max(lg ? ls : 0, blockH + 2) + Z.gap + 2;
        // Links: Instagram · Website · Directions · Review
        const ig = igHandle(r.instagram);
        const lks = [];
        if (ig) lks.push(['Instagram', `https://www.instagram.com/${ig}/`]);
        if (r.website) lks.push(['Website', /^https?:/i.test(r.website) ? r.website : `https://${r.website}`]);
        lks.push(['Directions', mapsUrl(r, city?.name)]);
        lks.push(['Rate it', `${siteUrl}/rate/${coupon.token}`]); // our survey first, then Google (Will, Dec 14)
        let lxx = lx; const ls2 = PER === 4 ? 7.6 : PER === 2 ? 9 : 8.2;
        lks.forEach(([t, u], j) => {
          if (j) { text(p, '·', lxx, y - 7, F.semi, ls2, C.muted); lxx += 7; }
          text(p, t, lxx, y - 7, F.semi, ls2, C.red);
          link(p, u, lxx - 2, y - 11, width(t, F.semi, ls2) + 4, 14);
          lxx += width(t, F.semi, ls2) + 5;
        });
        y -= 12 + Z.gap;
        // The deal
        const maxDealLines = PER === 2 ? 3 : 2;
        let dsz = Z.deal, dl = wrap(r.short || r.deal, F.display, dsz, lw - 18);
        // If it almost fits on one line, shrink a little to keep it to one line
        if (dl.length === 2 && width(safe(r.short || r.deal), F.display, dsz * 0.88) <= lw - 18) { dsz *= 0.88; dl = wrap(r.short || r.deal, F.display, dsz, lw - 18); }
        while (dl.length > maxDealLines && dsz > 9) { dsz -= 0.5; dl = wrap(r.short || r.deal, F.display, dsz, lw - 18); }
        if (dl.length > maxDealLines) { dl = dl.slice(0, maxDealLines); dl[maxDealLines - 1] = fit1(dl[maxDealLines - 1] + '…', F.display, dsz, lw - 18); }
        // Big spender bonus under the deal. Its text, then the deal's, shrinks until the restaurant's own rules still fit.
        let bsz = PER === 2 ? 12 : 10, bh2 = r.bonus ? bonusBlock(null, r.bonus, 0, 0, lw, bsz) : 0;
        if (bh2) {
          const space = y - (cy - 5 - chh + pad + (PER < 4 ? 10 : -5));
          const need = () => dl.length * (dsz + 2) + 12 + 3 + bh2 + Z.gap + 1 + 9;
          while (need() > space && dsz > 10) { dsz -= 0.25; dl = wrap(r.short || r.deal, F.display, dsz, lw - 18); }
          while (need() > space && bsz > 7) { bsz -= 0.25; bh2 = bonusBlock(null, r.bonus, 0, 0, lw, bsz); }
        }
        const dh = dl.length * (dsz + 2) + 12;
        rrect(p, lx, y - dh, lw, dh, 8, { color: hex('#fdf1d6'), borderColor: C.gold, borderWidth: 1.2 });
        let dy = y - 6;
        for (const ln of dl) { dy -= dsz; text(p, ln, lx + 9, dy, F.display, dsz); dy -= 2; }
        y -= dh + (bh2 ? 3 : Z.gap + 1);
        if (bh2) { bonusBlock(p, r.bonus, lx, y, lw, bsz); y -= bh2 + Z.gap + 1; }
        // Terms (short): theirs, then the basics
        const own = (r.terms || []).join(' · ');
        // Dates are on the cover ticket and every page header, so the coupon keeps the restaurant's own rules first (Will, Dec 15)
        const terms = `${own ? own + ' · ' : ''}One-time use · Tax and tip not included`;
        const tLines = wrap(terms, F.reg, 7, lw);
        // Bottom of the card: who it belongs to, and (when there's room) a line for the server
        const cardBottom = cy - 5 - chh + pad - (bh2 && PER === 4 ? 5 : 0);
        let reserved = 0;
        if (PER < 4) { text(p, `${holder ? holder.toUpperCase() + ' · ' : ''}NO. ${label}`, lx, cardBottom, F.mono, 6.2, C.muted); reserved = 10; }
        // With a big spender bonus the card can fill up: the restaurant's own rules matter more than the server line
        // (the QR code is already labeled "scan or tap to redeem")
        const serverRow = PER < 4 && (!bh2 || y - (cardBottom + 21) >= 9 * Math.min(2, tLines.length));
        if (serverRow) {
          // One line for the server, so the deal's terms get the room (Will, Dec 15)
          const fy = 'FOR YOUR SERVER  ', fyw = width(fy, F.monoBold, 6);
          text(p, fy, lx, cardBottom + 11, F.monoBold, 6, C.red);
          text(p, 'Scan or tap the QR code, then slide to redeem.', lx + fyw, cardBottom + 11, F.semi, 6.8, C.ink);
          reserved = 21;
        }
        const room = Math.max(0, Math.floor((y - (cardBottom + reserved)) / 9));
        const show = tLines.slice(0, Math.min(PER === 4 ? 1 : 3, room));
        if (show.length && tLines.length > show.length) show[show.length - 1] = fit1(show[show.length - 1] + '…', F.reg, 7, lw);
        for (const ln of show) { y -= 7; text(p, ln, lx, y, F.reg, 7, C.muted); y -= 2; }
      }
      // Once per page: review + tag us
      const tg = `Tag @${ourIg} in your pics to get 50% off our next event.`;
      textCenter(p, tg, 32, F.semi, 7.8, C.ink);
      link(p, ourIgUrl, M, 26, W - 2 * M, 14);
      footer(p);
    }
  }

  // ---------- Tag us, 50% off the next event (Will, Dec 15) ----------
  function tagPage() {
    const p = doc.addPage([W, H]);
    bg(p);
    header(p, 'TAG US · 50% OFF');
    let y = H - 74;
    y = para(p, 'Tag us. Get 50% off our next event.', M, y, F.display, 24, W - 2 * M, C.ink, 1.08);
    y -= 14;
    y = para(p, `Snap a pic when you use a perk and post it to your story or feed. Tag @${ourIg} and the restaurant.`, M, y, F.reg, 11, W - 2 * M, C.ink, 1.42);
    y -= 6;
    y = para(p, 'We\'ll send you 50% off the pass for our next event.', M, y, F.bold, 11.5, W - 2 * M, C.red, 1.4);
    y -= 16;
    const steps = [
      ['1', 'Take a pic of your meal', 'Wings, your crew, the menu, whatever you like.'],
      ['2', `Tag @${ourIg} + the restaurant`, 'In your story or a post, while you\'re out.'],
      ['3', 'Get 50% off', 'We\'ll DM you a 50% off code for our next event.'],
    ];
    for (const [n, t, b] of steps) {
      p.drawCircle({ x: M + 13, y: y - 12, size: 12, color: C.tomato });
      textCenter(p, n, y - 17, F.display, 13, C.white, M + 13);
      text(p, t, M + 36, y - 11, F.display, 13, C.ink);
      y = para(p, b, M + 36, y - 16, F.reg, 9.5, W - 2 * M - 36, C.muted, 1.35);
      y -= 12;
    }
    y -= 4;
    rrect(p, M + 40, y - 34, W - 2 * M - 80, 34, 17, { color: C.ink });
    textCenter(p, `Open @${ourIg}`, y - 21.5, F.display, 12.5, C.paper);
    link(p, ourIgUrl, M + 40, y - 34, W - 2 * M - 80, 34);
    y -= 54;
    y = para(p, 'Tap "Rate it" on a perk after your visit. 5 quick taps that help us pick the best spots for the next event.', M, y, F.reg, 9.5, W - 2 * M, C.muted, 1.4);
    y -= 8;
    para(p, 'By tagging us, you\'re OK with us sharing your post on our website and Instagram, with credit to you.', M, y, F.reg, 8, W - 2 * M, C.muted, 1.35);
    footer(p);
  }

  // ---------- Refer friends, $5 each (referral) ----------
  function friendPage() {
    // Referrals (Will, Dec 16): $5 for every friend who buys through your link (was: 3 friends = free book)
    if (!refUrl) return;
    const p = doc.addPage([W, H]);
    bg(p);
    header(p, 'REFER FRIENDS · GET $5');
    const full = `https://${refUrl.replace(/^https?:\/\//, '')}`;
    let y = H - 74;
    y = para(p, 'Get $5 for every friend who buys.', M, y, F.display, 24, W - 2 * M, C.ink, 1.08);
    y -= 16;
    y = para(p, `Send friends your link. Every time one of them buys a ${EVENT.name} pass with it, we pay you $5.`, M, y, F.reg, 11, W - 2 * M, C.ink, 1.42);
    y -= 14;
    // The link itself, big enough to read out or copy
    rrect(p, M, y - 44, W - 2 * M, 44, 12, { color: C.white, borderColor: C.line, borderWidth: 1 });
    text(p, 'YOUR LINK', M + 14, y - 15, F.monoBold, 6.5, C.red);
    let ls = 12.5; const shown = refUrl.replace(/^https?:\/\//, ''); while (ls > 8 && width(shown, F.bold, ls) > W - 2 * M - 28) ls -= 0.5;
    text(p, shown, M + 14, y - 32, F.bold, ls, C.ink);
    link(p, full, M, y - 44, W - 2 * M, 44);
    y -= 60;
    // One tap to text it to a friend
    const sms = `sms:?&body=${encodeURIComponent(`I got the BiteBook ${EVENT.name} pass: a VIP perk at ${items.length} local spots. Get yours here: ${full}`)}`;
    rrect(p, M + 30, y - 38, W - 2 * M - 60, 38, 19, { color: hex('#F26A0A') });
    textCenter(p, 'Text it to a friend', y - 24, F.display, 13.5, C.white);
    link(p, sms, M + 30, y - 38, W - 2 * M - 60, 38);
    y -= 58;
    // How many friends so far (the book is a live link, so this updates)
    if (refCount != null) {
      const msg = refCount === 0 ? 'Friends who bought so far: 0'
        : `Friends who bought so far: ${refCount}. That's $${refCount * 5} for you!`;
      y = para(p, msg, M, y, F.semi, 10.5, W - 2 * M, C.muted, 1.4);
    }
    footer(p);
  }

  // ---------- How it works ----------
  function howPage() {
    const p = doc.addPage([W, H]);
    bg(p);
    header(p, `HOW IT WORKS · ${EVENT.name.toUpperCase()}`);
    let y = H - 70;
    y = para(p, 'How it works', M, y, F.display, 26, W - 2 * M);
    y -= 2;
    y = para(p, isFree
      ? `This is your free ${EVENT.food} deal. It's good one time, ${EVENT.datesLabel}.`
      : `Your pass gets you one VIP perk at every restaurant inside. Each perk works once, ${EVENT.datesLabel}.`, M, y, F.reg, 10.5, W - 2 * M, C.muted, 1.4);
    y -= 12;
    const steps = [
      ['Visit a restaurant', isFree ? 'The one on your deal.' : 'Any spot on your pass. Tap a name in the list to find its perk.'],
      ['Tell your server', 'Let them know you\'re using BiteBook, before you order.'],
      ['Show the QR code', 'Your server scans it, or you tap it and slide to redeem while they watch.'],
      ['Enjoy your meal', isFree ? 'It\'s on us.' : 'And your VIP perk.'],
      ['Be a good BiteBooker', 'Tip fairly on the full price of the meal. Be respectful and appreciate the service you receive.'],
      ['How was it?', 'Tap "Rate it" on the page and tell us. Tag us in your pics to get 50% off our next event.'],
    ];
    steps.forEach(([t, b], i) => {
      p.drawCircle({ x: M + 13, y: y - 12, size: 12, color: C.gold });
      textCenter(p, String(i + 1), y - 17, F.display, 13, C.ink, M + 13);
      text(p, t, M + 36, y - 11, F.display, 13.5);
      y = para(p, b, M + 36, y - 16, F.reg, 9.5, W - 2 * M - 36, C.muted, 1.35);
      y -= 11;
    });
    y -= 2;
    const tip = 'Server not sure what to do? Show them the "For your server" box at the bottom of the page. Only slide when your server is with you.';
    const tl = wrap(tip, F.reg, 9.3, W - 2 * M - 28);
    const th = 28 + tl.length * 12.5 + 6;
    rrect(p, M, y - th, W - 2 * M, th, 10, { color: C.stub, borderColor: C.gold, borderWidth: 1.2 });
    text(p, 'HELP YOUR SERVER HELP YOU', M + 14, y - 17, F.monoBold, 8.5);
    para(p, tip, M + 14, y - 23, F.reg, 9.3, W - 2 * M - 28, C.ink, 1.35);
    footer(p);
  }

  // ---------- House rules ----------
  function rulesPage() {
    const p = doc.addPage([W, H]);
    bg(p);
    header(p, 'HOUSE RULES');
    let y = H - 70;
    y = para(p, 'Be a good BiteBooker', M, y, F.display, 25, W - 2 * M);
    y -= 2;
    y = para(p, 'BiteBook only works because local restaurants are generous enough to take part. Treat them well and we\'ll keep bringing more deals and more restaurants to your area, month after month.', M, y, F.reg, 10.2, W - 2 * M, C.muted, 1.4);
    y -= 12;
    const rules = [
      ['Be kind, patient and courteous.', 'Your server is helping make this happen.'],
      ['Tip fairly.', 'Tip on the full price of the meal, including the deal.'],
      ['Extras cost extra.', 'Add-ons, toppings, upgrades and substitutions are charged as usual. Tax still applies.'],
      ['Read the perk first.', 'Each perk lists what you need to buy, and some are dine-in only or have set hours.'],
      ['One perk, one time.', 'Each perk works once.'],
      ['Something wrong? Contact us.', 'Please don\'t argue with staff. Email, text or call us and we\'ll make it right.'],
    ];
    // Same spacing above and below the rules inside the box (Sam, Dec 15)
    const rulesH = 12 + rules.reduce((s, [, b]) => s + 16 + wrap(b, F.reg, 9.2, W - 2 * M - 40).length * 9.2 * 1.35 + 7, 0) + 4;
    rrect(p, M, y - rulesH, W - 2 * M, rulesH, 10, { color: C.stub, borderColor: C.line, borderWidth: 1 });
    let ry = y - 12;
    for (const [title, body] of rules) {
      text(p, '•', M + 14, ry - 12, F.bold, 11, C.tomato);
      text(p, title, M + 26, ry - 12, F.bold, 10.5);
      ry = para(p, body, M + 26, ry - 16, F.reg, 9.2, W - 2 * M - 40, C.muted, 1.35);
      ry -= 7;
    }
    y -= rulesH + 16;
    y = para(p, 'Restaurants can decline perks that don\'t follow these rules. Good BiteBookers keep the perks coming for everyone. Thanks for being one.', M, y, F.semi, 9.8, W - 2 * M, C.ink, 1.4);
    // How to reach us (Will, Dec 15): email, text or call, with this city's customer line
    y -= 12;
    const ph = CUSTOMER_PHONE[passport.city];
    const opts = [['Email', SUPPORT_EMAIL, `mailto:${SUPPORT_EMAIL}`]];
    if (ph) opts.push(['Text', fmtPhone(ph), `sms:${ph}`], ['Call', fmtPhone(ph), `tel:${ph}`]);
    text(p, 'NEED HELP? REACH US', M, y - 8, F.monoBold, 7, C.red);
    y -= 16;
    const gap = 6, bw = (W - 2 * M - gap * (opts.length - 1)) / opts.length, bh = 40;
    opts.forEach(([label, val, href], i) => {
      const bx = M + i * (bw + gap);
      rrect(p, bx, y - bh, bw, bh, 10, { color: C.white, borderColor: C.line, borderWidth: 1 });
      textCenter(p, label, y - 16, F.display, 11.5, C.ink, bx + bw / 2);
      let vs = 7.6; while (vs > 5.5 && width(val, F.reg, vs) > bw - 8) vs -= 0.2;
      textCenter(p, val, y - 30, F.reg, vs, C.muted, bx + bw / 2);
      link(p, href, bx, y - bh, bw, bh);
    });
    footer(p);
  }

  // ---------- A note from the founder (last page) ----------
  function notePage() {
    const p = doc.addPage([W, H]);
    bg(p);
    header(p, 'A NOTE FROM WILL');
    let y = H - 66;
    y = para(p, 'Hey BiteBookers,', M, y, F.display, 23, W - 2 * M);
    y -= 6;
    const note = [
      "We're growing an army of people who love to go out, support local restaurants, eat good food, have a good time, and be with our friends. People who are good members of their community. That's who we want to attract, and that's what we want the nation of BiteBookers to be.",
      "If that's not for you, no problem. And if you buy a pass and don't like what you see, or you disagree with how things are going, that's no problem either. Reach out to me and I'll make sure you're made whole. It won't cost you anything, and I'm sorry for any time spent or trouble along the way.",
      'Above all, we appreciate our local restaurants: the owners, the general managers, and everyone who works there, front of house and back. First and foremost, we serve those restaurants.',
      "This is all about finding your new favorite place. There are a lot of great places out there, and we want to highlight them one at a time. It just so happens a whole bunch of them are right in your backyard.",
    ];
    for (const n of note) { y = para(p, n, M, y, F.reg, 10, W - 2 * M, C.ink, 1.45); y -= 8; }
    y -= 2;
    text(p, '- Will', M, y - 18, F.display, 18);
    text(p, 'Founder, BiteBook', M, y - 33, F.reg, 9.5, C.muted);
    text(p, SUPPORT_EMAIL, M, y - 47, F.mono, 9, C.red);
    link(p, `mailto:${SUPPORT_EMAIL}`, M, y - 52, 160, 14);
    footer(p);
  }

  // Order (Will, Dec 15): cover, how it works, house rules + how to reach us, then the lineup and coupons
  await coverPage();
  howPage();
  rulesPage();
  if (!isFree) listPagesBuild();
  await couponPages();
  tagPage();
  friendPage();
  notePage();

  // Page jumps (the list → each coupon, each coupon → the list, the cover → the list)
  for (const { page, target, rect } of jumps) {
    const t = typeof target === 'string' ? pages[target] : target;
    if (!t) continue;
    page.node.addAnnot(doc.context.register(doc.context.obj({
      Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0],
      Dest: [t.ref, PDFName.of('XYZ'), null, null, null],
    })));
  }
  return doc.save();

  function drawQr(p, url, x, y, size) {
    const m = qrMatrix(url);
    const n = m.length;
    const quiet = 3;
    const cell = size / (n + quiet * 2);
    p.drawRectangle({ x, y, width: size, height: size, color: C.white, borderColor: C.ink, borderWidth: 1.2 });
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!m[r][c]) continue;
        let run = 1;
        while (c + run < n && m[r][c + run]) run++;
        p.drawRectangle({ x: x + (quiet + c) * cell, y: y + size - (quiet + r + 1) * cell, width: run * cell + 0.05, height: cell + 0.05, color: C.ink });
        c += run - 1;
      }
    }
  }
}
