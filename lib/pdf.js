import { PDFDocument, StandardFonts, rgb, degrees, PDFName, PDFString } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { qrMatrix } from './qr.js';
import { CITIES, eventOf, SITE_URL, SUPPORT_EMAIL } from './config.js';
import { restaurantById, UNIVERSAL_TERMS } from './restaurants.js';
import { passportLabel } from './passports.js';
import { readFileSync } from 'node:fs';

// The coupon book (PDF). Redesigned Dec 10 (Will): website fonts and colors, a tappable restaurant list that jumps to
// each coupon, Instagram / website / directions links per restaurant, a review link, and "tag us, save on your next book".

// BiteBook logo (book + fork). Its lines are black, so on dark backgrounds it sits on a white badge.
let LOGO_BYTES = null;
try { LOGO_BYTES = readFileSync(new URL('../brand/icon-512.png', import.meta.url)); } catch { /* draw without it */ }
// Website fonts (brand/fonts): Bricolage Grotesque for headlines, Inter for text, Space Mono for labels
const FONT_FILES = {};
for (const [k, u] of [
  ['display', new URL('../brand/fonts/Bricolage-ExtraBold.ttf', import.meta.url)],
  ['reg', new URL('../brand/fonts/Inter-Regular.ttf', import.meta.url)],
  ['semi', new URL('../brand/fonts/Inter-SemiBold.ttf', import.meta.url)],
  ['bold', new URL('../brand/fonts/Inter-Bold.ttf', import.meta.url)],
  ['mono', new URL('../brand/fonts/SpaceMono-Regular.ttf', import.meta.url)],
  ['monoBold', new URL('../brand/fonts/SpaceMono-Bold.ttf', import.meta.url)],
]) { try { FONT_FILES[k] = readFileSync(u); } catch { /* falls back below */ } }

// Cover collage: three wing photos from the city's partner spots (brand/cover/<city>-1..3.jpg)
const COVER = {};
for (const c of ['denver', 'nashville', 'phoenix']) {
  COVER[c] = [];
  for (const i of [1, 2, 3]) { try { COVER[c].push(readFileSync(new URL(`../brand/cover/${c}-${i}.jpg`, import.meta.url))); } catch { /* skip */ } }
}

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
const mapsUrl = (r) => r?.mapsUrl || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${r?.name || ''} ${r?.address || ''}`.trim())}`;

export async function buildPassportPdf({ passport, coupons, siteUrl = SITE_URL }) {
  const city = CITIES[passport.city];
  const EVENT = eventOf(passport); // this passport's event (Burger Blastoff, Wing Month, ...)
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const isFree = passport.source === 'free';
  doc.setTitle(`BiteBook ${EVENT.name} ${isFree ? 'Free Coupon' : 'Coupon Book'}`);
  doc.setAuthor('BiteBook');

  const F = {};
  // Website fonts; if a font file is missing from the server bundle, fall back to the standard PDF fonts
  const STD = { display: StandardFonts.HelveticaBold, reg: StandardFonts.Helvetica, semi: StandardFonts.HelveticaBold, bold: StandardFonts.HelveticaBold, mono: StandardFonts.Courier, monoBold: StandardFonts.CourierBold };
  for (const k of Object.keys(STD)) {
    try { F[k] = FONT_FILES[k] ? await doc.embedFont(FONT_FILES[k], { subset: true }) : null; } catch (e) { console.error('pdf font', k, e.message); F[k] = null; }
    if (!F[k]) F[k] = await doc.embedFont(STD[k]);
  }

  const ourIg = city?.instagram || 'bitebook';
  const ourIgUrl = `https://www.instagram.com/${ourIg}/`;

  const logo = LOGO_BYTES ? await doc.embedPng(LOGO_BYTES).catch(() => null) : null;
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
  // Small pill link (Instagram / Website / Directions)
  const pill = (page, label, x, yTop, url) => {
    const s = 8.5, w = width(label, F.monoBold, s) + 18, h = 19;
    page.drawRectangle({ x, y: yTop - h, width: w, height: h, color: C.stub, borderColor: C.ink, borderWidth: 1 });
    text(page, label, x + 9, yTop - h / 2 - 3, F.monoBold, s, C.ink);
    link(page, url, x, yTop - h, w, h);
    return x + w + 6;
  };

  const items = coupons
    .map((c) => ({ coupon: c, r: restaurantById(c.restaurant_id) }))
    .filter((x) => x.r && x.r.active)
    .sort((a, b) => a.r.name.localeCompare(b.r.name));

  const holder = passport.name ? safe(passport.name).trim() : '';
  const label = passportLabel(passport.id);
  const PER_LIST_PAGE = 10;
  const listPages = isFree ? 0 : Math.max(1, Math.ceil(items.length / PER_LIST_PAGE));
  const pages = {}; // page objects by role, for jumps

  function header(p, title, { back = false } = {}) {
    p.drawRectangle({ x: 0, y: H - 36, width: W, height: 36, color: C.ink });
    badge(p, M, H - 30, 24);
    text(p, 'BiteBook', M + 31, H - 24, F.display, 15, C.paper);
    if (back && pages.list) {
      const t = 'ALL SPOTS';
      const tw = width(t, F.monoBold, 8) + 9;
      chevron(p, W - M - tw, H - 23, 7.5, C.gold, -1);
      text(p, t, W - M - tw + 9, H - 22.5, F.monoBold, 8, C.gold);
      jump(p, pages.list, W - M - tw - 6, H - 34, tw + 12, 30);
    } else textRight(p, safe(title), W - M, H - 22.5, F.mono, 7.5, C.gold);
  }
  function footer(p) {
    p.drawRectangle({ x: 0, y: 0, width: W, height: 22, color: C.ink });
    text(p, `@${ourIg}`, M, 8, F.monoBold, 7.5, C.gold);
    link(p, ourIgUrl, M, 0, width(`@${ourIg}`, F.monoBold, 7.5) + 4, 22);
    textRight(p, 'getbitebook.com', W - M, 8, F.mono, 7.5, C.paper);
    link(p, siteUrl, W - M - 80, 0, 80, 22);
  }
  const bg = (p, color = C.paper) => p.drawRectangle({ x: 0, y: 0, width: W, height: H, color });

  // ---------- Cover: an event pass ----------
  async function coverPage() {
    const p = doc.addPage([W, H]);
    bg(p);
    // Light gingham in the background, like a wing-basket liner
    const g = rgb(0.88, 0.27, 0.16);
    for (let x = -6; x < W; x += 26) p.drawRectangle({ x, y: 0, width: 12, height: H, color: g, opacity: 0.06 });
    for (let y = -6; y < H; y += 26) p.drawRectangle({ x: 0, y, width: W, height: 12, color: g, opacity: 0.06 });
    // Top: BiteBook presents
    const word = 'BiteBook', ws = 17, bs = 26, gap = 8;
    const lw = (logo ? bs + gap : 0) + width(word, F.display, ws);
    const lx = (W - lw) / 2;
    badge(p, lx, H - 52, bs, C.ink);
    text(p, word, lx + (logo ? bs + gap : 0), H - 45, F.display, ws, C.ink);
    textCenter(p, 'PRESENTS', H - 66, F.monoBold, 8, C.red);
    // Photo collage (polaroids)
    const photos = [];
    for (const b of COVER[passport.city] || []) { try { photos.push(await doc.embedJpg(b)); } catch { /* skip */ } }
    const snaps = [
      { x: 28, y: 360, rot: 8, s: 132 },
      { x: 194, y: 368, rot: -7, s: 132 },
      { x: 106, y: 336, rot: -2, s: 148 },
    ];
    photos.forEach((img, k) => {
      const { x, y, rot, s } = snaps[k];
      const fw = s + 12, fh = s + 26;
      p.drawRectangle({ x: x + 3, y: y - 3, width: fw, height: fh, color: C.ink, opacity: 0.25, rotate: degrees(rot) });
      p.drawRectangle({ x, y, width: fw, height: fh, color: C.white, borderColor: C.ink, borderWidth: 1, rotate: degrees(rot) });
      const r = (rot * Math.PI) / 180, ox = 6, oy = 20;
      p.drawImage(img, { x: x + ox * Math.cos(r) - oy * Math.sin(r), y: y + ox * Math.sin(r) + oy * Math.cos(r), width: s, height: s, rotate: degrees(rot) });
    });
    // Event title
    let y = 306;
    textCenter(p, `YOUR EXCLUSIVE PASS TO`, y, F.monoBold, 9.5, C.red);
    y -= 42;
    let ts = 42; while (ts > 24 && width(EVENT.name, F.display, ts) > W - 60) ts -= 1;
    textCenter(p, EVENT.name, y, F.display, ts, C.ink);
    y -= 22;
    const sub = isFree
      ? `One free ${EVENT.food} deal at ${items[0] ? items[0].r.name : 'a local spot'}`
      : `${items.length} local ${EVENT.food} spots. One deal at each.`;
    let ss = 12.5; while (ss > 9 && width(sub, F.semi, ss) > W - 50) ss -= 0.5;
    textCenter(p, sub, y, F.semi, ss, C.ink);
    y -= 26;
    const dates = EVENT.datesLabel.toUpperCase(), dw = width(dates, F.monoBold, 10) + 24;
    p.drawRectangle({ x: (W - dw) / 2, y: y - 7, width: dw, height: 22, color: C.tomato, borderColor: C.ink, borderWidth: 1.2 });
    textCenter(p, dates, y, F.monoBold, 10, C.white);
    y -= 26;
    if (!isFree) {
      const bw = 190;
      button(p, 'Start here', (W - bw) / 2, y, bw, 34, { size: 15, icon: 'arrow' });
      jump(p, 'list', (W - bw) / 2, y - 37, bw + 3, 37);
    }
    // Pass stub at the bottom
    const sh = 92;
    p.drawRectangle({ x: 0, y: 0, width: W, height: sh, color: C.ink });
    for (let x = 6; x < W; x += 14) p.drawCircle({ x, y: sh, size: 3.2, color: C.paper });
    text(p, isFree ? 'FREE COUPON' : 'PASS HOLDER', M, sh - 24, F.monoBold, 7.5, C.gold);
    text(p, holder || 'BiteBooker', M, sh - 44, F.display, 17, C.paper);
    text(p, `PASS NO. ${label}`, M, sh - 62, F.mono, 8, C.paper2);
    const adm = 'ADMIT ONE';
    p.drawRectangle({ x: W - M - 86, y: sh - 58, width: 86, height: 32, borderColor: C.gold, borderWidth: 1.4 });
    textCenter(p, adm, sh - 46, F.monoBold, 10, C.gold, W - M - 43);
    const igl = `Follow @${ourIg}`;
    text(p, igl, M, 12, F.monoBold, 8, C.gold);
    link(p, ourIgUrl, M - 4, 4, width(igl, F.monoBold, 8) + 8, 18);
    textRight(p, 'getbitebook.com', W - M, 12, F.mono, 8, C.paper);
    pages.cover = p;
  }

  // ---------- Restaurant list (tap a name to jump to its coupon) ----------
  function listPagesBuild() {
    for (let pi = 0; pi < listPages; pi++) {
      const p = doc.addPage([W, H]);
      if (pi === 0) pages.list = p;
      bg(p);
      header(p, `THE LINEUP · ${EVENT.name.toUpperCase()}`);
      let y = H - 66;
      if (pi === 0) {
        text(p, 'Every spot in your book', M, y - 22, F.display, 23);
        y -= 34;
        text(p, 'Tap a restaurant to jump to its coupon.', M, y - 11, F.reg, 10.5, C.muted);
        y -= 24;
      } else {
        text(p, `The lineup (${pi + 1}/${listPages})`, M, y - 18, F.display, 18);
        y -= 32;
      }
      const slice = items.slice(pi * PER_LIST_PAGE, (pi + 1) * PER_LIST_PAGE);
      const rowH = 45;
      slice.forEach(({ r }, k) => {
        const idx = pi * PER_LIST_PAGE + k;
        p.drawRectangle({ x: M, y: y - rowH + 5, width: W - 2 * M, height: rowH - 6, color: C.stub, borderColor: C.ink, borderWidth: 1 });
        let ns = 12.5; while (ns > 9 && width(r.name, F.display, ns) > W - 2 * M - 48) ns -= 0.5;
        text(p, r.name, M + 10, y - 18, F.display, ns);
        const area = r.area || '';
        const sub = wrap(`${r.short || r.deal}${area ? ` · ${area}` : ''}`, F.reg, 8.8, W - 2 * M - 48)[0] || '';
        text(p, sub, M + 10, y - 31, F.reg, 8.8, C.red);
        chevron(p, W - M - 20, y - 29, 13, C.tomato);
        jump(p, `coupon-${idx}`, M, y - rowH + 5, W - 2 * M, rowH - 6);
        y -= rowH;
      });
      if (pi === listPages - 1) {
        y -= 6;
        y = para(p, 'More restaurants may join during the event. Your book link always has the latest list.', M, y, F.reg, 8.8, W - 2 * M, C.muted, 1.35);
      }
      footer(p);
    }
  }

  // ---------- Coupon pages ----------
  function couponPages() {
    items.forEach(({ coupon, r }, i) => {
      const p = doc.addPage([W, H]);
      pages[`coupon-${i}`] = p;
      bg(p);
      header(p, '', { back: !isFree });
      text(p, `NO. ${String(i + 1).padStart(2, '0')}/${String(items.length).padStart(2, '0')} · ${EVENT.name.toUpperCase()}`, M, H - 52, F.monoBold, 7.5, C.red);

      let y = H - 58;
      let ns = 24; while (ns > 15 && wrap(r.name, F.display, ns, W - 2 * M).length > 2) ns -= 1;
      y = para(p, r.name, M, y, F.display, ns, W - 2 * M, C.ink, 1.08);
      y -= 1;
      y = para(p, r.address, M, y, F.mono, 8, W - 2 * M, C.muted, 1.35);
      y -= 5;
      // Their links
      let px = M;
      const ig = igHandle(r.instagram);
      if (ig) px = pill(p, 'INSTAGRAM', px, y, `https://www.instagram.com/${ig}/`);
      if (r.website) px = pill(p, 'WEBSITE', px, y, /^https?:/i.test(r.website) ? r.website : `https://${r.website}`);
      pill(p, 'GET DIRECTIONS', px, y, mapsUrl(r));
      y -= 27;

      // Deal box
      const dealLines = wrap(r.deal, F.display, 21, W - 2 * M - 28);
      const condLines = wrap(r.condition, F.reg, 10, W - 2 * M - 28);
      const boxH = 26 + dealLines.length * 23 + condLines.length * 13 + 10;
      p.drawRectangle({ x: M + 3, y: y - boxH - 3, width: W - 2 * M, height: boxH, color: C.ink });
      p.drawRectangle({ x: M, y: y - boxH, width: W - 2 * M, height: boxH, color: C.gold, borderColor: C.ink, borderWidth: 1.5 });
      let by = y - 16;
      text(p, 'YOUR DEAL', M + 14, by, F.monoBold, 8);
      by -= 4;
      for (const ln of dealLines) { by -= 22; text(p, ln, M + 14, by, F.display, 21); }
      by -= 4;
      for (const ln of condLines) { by -= 12; text(p, ln, M + 14, by, F.semi, 10); by -= 1; }
      y -= boxH + 12;

      // Terms
      const terms = [...r.terms, ...UNIVERSAL_TERMS];
      const tSize = terms.length > 6 ? 8 : 8.6;
      const termLines = terms.map((t) => wrap(t, F.reg, tSize, W - 2 * M - 36));
      const termsH = 34 + termLines.reduce((s, l) => s + l.length * (tSize + 2.6), 0);
      p.drawRectangle({ x: M, y: y - termsH, width: W - 2 * M, height: termsH, color: C.stub, borderColor: C.ink, borderWidth: 1 });
      let ty = y - 14;
      text(p, 'TERMS', M + 12, ty, F.monoBold, 7.5);
      textRight(p, `VALID ${EVENT.datesLabel.toUpperCase()}`, W - M - 12, ty, F.monoBold, 7.5, C.red);
      ty -= 7;
      p.drawLine({ start: { x: M + 12, y: ty }, end: { x: W - M - 12, y: ty }, thickness: 0.7, color: C.ink, dashArray: [3, 2] });
      ty -= 3;
      termLines.forEach((lines) => {
        text(p, '•', M + 12, ty - tSize - 1, F.bold, tSize, C.tomato);
        for (const ln of lines) { ty -= tSize + 2.6; text(p, ln, M + 22, ty + 1.5, F.reg, tSize); }
      });
      y -= termsH + 10;

      // After your meal: review the restaurant + tag us
      const stubTop = 190;
      const room = y - stubTop - 8;
      if (room >= 92) {
        text(p, 'AFTER YOUR MEAL', M, y - 9, F.monoBold, 7.5, C.muted);
        let by2 = button(p, 'Leave a 5-star review', M, y - 15, W - 2 * M, 32, { fill: C.stub, color: C.ink, size: 11.5, url: reviewUrl(r), icon: 'star' });
        button(p, `Post a pic, tag @${ourIg}, save on your next book`, M, by2 - 6, W - 2 * M, 32, { fill: C.tomato, color: C.white, size: 10.5, url: ourIgUrl });
      } else if (room >= 62) {
        text(p, 'AFTER YOUR MEAL', M, y - 9, F.monoBold, 7.5, C.muted);
        const bw = (W - 2 * M - 10) / 2, bh = 38;
        button(p, 'Leave a 5-star review', M, y - 15, bw, bh, { fill: C.stub, color: C.ink, size: 10, url: reviewUrl(r), icon: 'star' });
        button(p, 'Tag us, save next time', M + bw + 10, y - 15, bw, bh, { fill: C.tomato, color: C.white, size: 10, url: ourIgUrl });
      } else if (room >= 24) {
        const l1 = `Review ${r.name}`;
        text(p, wrap(l1, F.semi, 9, W / 2)[0], M, y - 14, F.semi, 9, C.ink);
        link(p, reviewUrl(r), M, y - 20, W / 2, 16);
        textRight(p, 'Tag us, save next time', W - M, y - 14, F.semi, 9, C.red);
        link(p, ourIgUrl, W / 2, y - 20, W / 2 - M, 16);
      }

      // Staff stub
      p.drawLine({ start: { x: 0, y: stubTop }, end: { x: W, y: stubTop }, thickness: 1.5, color: C.ink, dashArray: [6, 4] });
      p.drawRectangle({ x: 0, y: 22, width: W, height: stubTop - 23, color: C.stub });
      const qrSize = 128;
      const qx = W - M - qrSize;
      const qy = 38;
      const url = `${siteUrl}/r/${coupon.token}`;
      drawQr(p, url, qx, qy, qrSize);
      link(p, url, qx, qy, qrSize, qrSize);
      const colW = qx - M - 12;
      let sy = stubTop - 20;
      text(p, 'FOR YOUR SERVER', M, sy, F.monoBold, 8, C.red);
      sy -= 4;
      sy = para(p, 'Scan with your phone camera, then slide to redeem.', M, sy, F.display, 12, colW, C.ink, 1.15);
      sy -= 8;
      sy = button(p, 'No scanner? Tap here', M, sy, colW, 30, { size: 11.5, url });
      sy -= 3;
      sy = para(p, 'Then hand your phone to your server.', M, sy, F.reg, 8, colW, C.muted, 1.3);
      sy -= 3;
      if (holder) sy = para(p, `ISSUED TO ${holder.toUpperCase()}`, M, sy, F.mono, 7, colW, C.muted, 1.3);
      para(p, `BOOK ${label}`, M, sy, F.mono, 7, colW, C.muted, 1.3);
      footer(p);
    });
  }

  // ---------- Tag us, save on your next book ----------
  function tagPage() {
    const p = doc.addPage([W, H]);
    bg(p, C.ink);
    header(p, 'TAG US · SAVE');
    let y = H - 74;
    y = para(p, 'Tag us. Save on your next book.', M, y, F.display, 27, W - 2 * M, C.paper, 1.08);
    y -= 6;
    y = para(p, `Snap a pic when you use a coupon and post it to your story or feed. Tag @${ourIg} and the restaurant.`, M, y, F.reg, 11, W - 2 * M, C.paper, 1.42);
    y -= 6;
    y = para(p, 'We\'ll send you a discount on a future BiteBook.', M, y, F.bold, 11.5, W - 2 * M, C.gold, 1.4);
    y -= 16;
    const steps = [
      ['1', 'Take a pic of your meal', 'Wings, your crew, the coupon, whatever you like.'],
      ['2', `Tag @${ourIg} + the restaurant`, 'In your story or a post, while you\'re out.'],
      ['3', 'Get your discount', 'We\'ll DM you a discount for a future book.'],
    ];
    for (const [n, t, b] of steps) {
      p.drawCircle({ x: M + 13, y: y - 12, size: 13, color: C.tomato, borderColor: C.paper, borderWidth: 1.2 });
      textCenter(p, n, y - 17, F.display, 13, C.white, M + 13);
      text(p, t, M + 36, y - 11, F.display, 13, C.paper);
      y = para(p, b, M + 36, y - 16, F.reg, 9.5, W - 2 * M - 36, C.paper2, 1.35);
      y -= 12;
    }
    y -= 4;
    button(p, `Open @${ourIg}`, M, y, W - 2 * M, 42, { size: 15, url: ourIgUrl, shadow: C.gold, border: C.paper });
    y -= 62;
    y = para(p, 'Loved a spot? A 5-star Google review is the best thank-you a local restaurant can get. Each coupon page has a review button.', M, y, F.reg, 9.5, W - 2 * M, C.paper2, 1.4);
    y -= 8;
    para(p, 'By tagging us, you\'re OK with us sharing your post on our website and Instagram, with credit to you.', M, y, F.reg, 8, W - 2 * M, C.paper2, 1.35);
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
      ? `This is your free ${EVENT.food} coupon. It's good one time, ${EVENT.datesLabel}.`
      : `Your book has one ${EVENT.food} deal at every restaurant inside. Each coupon is redeemable once, ${EVENT.datesLabel}.`, M, y, F.reg, 10.5, W - 2 * M, C.muted, 1.4);
    y -= 12;
    const steps = [
      ['Visit a restaurant', isFree ? 'The one on your coupon.' : 'Any spot in your book. Tap a name in the list to find its coupon.'],
      ['Tell your server', 'Let them know you have a BiteBook coupon, before you order.'],
      ['Show the QR code', 'Your server scans it and slides to redeem. No scanner? Tap the orange button and hand them your phone.'],
      ['Enjoy your meal', 'And the savings that come with it.'],
      ['Be a good BiteBooker', 'Tip fairly on the full price of the meal. Be respectful and appreciate the service you receive.'],
      ['How was it?', 'Leave the restaurant a 5-star review, and tag us for a discount on a future book.'],
    ];
    steps.forEach(([t, b], i) => {
      p.drawCircle({ x: M + 13, y: y - 12, size: 13, color: C.gold, borderColor: C.ink, borderWidth: 1.2 });
      textCenter(p, String(i + 1), y - 17, F.display, 13, C.ink, M + 13);
      text(p, t, M + 36, y - 11, F.display, 13.5);
      y = para(p, b, M + 36, y - 16, F.reg, 9.5, W - 2 * M - 36, C.muted, 1.35);
      y -= 11;
    });
    y -= 2;
    const tip = 'Server not sure what to do? Show them the "For your server" box at the bottom of the coupon page. Please don\'t redeem a coupon yourself.';
    const tl = wrap(tip, F.reg, 9.3, W - 2 * M - 28);
    const th = 28 + tl.length * 12.5 + 6;
    p.drawRectangle({ x: M + 3, y: y - th - 3, width: W - 2 * M, height: th, color: C.ink });
    p.drawRectangle({ x: M, y: y - th, width: W - 2 * M, height: th, color: C.gold, borderColor: C.ink, borderWidth: 1.2 });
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
      ['Read the deal first.', 'Each coupon lists what you need to buy, and some are dine-in only or have set hours.'],
      ['One coupon, one time.', 'Each coupon is redeemable once.'],
      ['Something wrong? Email us.', `Please don't argue with staff. Write to ${SUPPORT_EMAIL} and we'll make it right.`],
    ];
    const rulesH = 18 + rules.reduce((s, [, b]) => s + 14 + wrap(b, F.reg, 9.2, W - 2 * M - 40).length * 12.4 + 7, 0);
    p.drawRectangle({ x: M + 3, y: y - rulesH - 3, width: W - 2 * M, height: rulesH, color: C.ink });
    p.drawRectangle({ x: M, y: y - rulesH, width: W - 2 * M, height: rulesH, color: C.stub, borderColor: C.ink, borderWidth: 1.2 });
    let ry = y - 12;
    for (const [title, body] of rules) {
      text(p, '•', M + 14, ry - 12, F.bold, 11, C.tomato);
      text(p, title, M + 26, ry - 12, F.bold, 10.5);
      ry = para(p, body, M + 26, ry - 16, F.reg, 9.2, W - 2 * M - 40, C.muted, 1.35);
      ry -= 7;
    }
    y -= rulesH + 16;
    para(p, 'Restaurants can decline coupons that don\'t follow these rules. Good BiteBookers keep the deals coming for everyone. Thanks for being one.', M, y, F.semi, 9.8, W - 2 * M, C.ink, 1.4);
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
      "If that's not for you, no problem. And if you buy a book and don't like what you see, or you disagree with how things are going, that's no problem either. Reach out to me and I'll make sure you're made whole. It won't cost you anything, and I'm sorry for any time spent or trouble along the way.",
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

  await coverPage();
  if (!isFree) listPagesBuild();
  couponPages();
  tagPage();
  howPage();
  rulesPage();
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
