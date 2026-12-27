// One-page printable front-of-house guide for a restaurant (US Letter)
import { PDFDocument, StandardFonts, rgb, PDFName, PDFString } from 'pdf-lib';
import { qrMatrix } from './qr.js';
import { eventOf, SITE_URL, SUPPORT_EMAIL, CITIES } from './config.js';
import { UNIVERSAL_TERMS } from './restaurants.js';
import { readFileSync } from 'node:fs';
// The BiteBook logo (book + fork, orange/cream wordmark) for the guide's dark header (Will, Dec 14)
let LOGO = null;
try { LOGO = readFileSync(new URL('../img/bitebook-logo-email.png', import.meta.url)); } catch { /* text only */ }

const W = 612, H = 792, M = 40;
const C = {
  ink: rgb(0x1f / 255, 0x1a / 255, 0x15 / 255),
  paper: rgb(0xfb / 255, 0xf4 / 255, 0xe4 / 255),
  white: rgb(1, 1, 1),
  stub: rgb(0xff / 255, 0xfd / 255, 0xf7 / 255),
  mustard: rgb(0xf2 / 255, 0xb3 / 255, 0x3d / 255),
  red: rgb(0xc8 / 255, 0x37 / 255, 0x1d / 255),
  green: rgb(0x1f / 255, 0x6b / 255, 0x3a / 255),
  muted: rgb(0x5e / 255, 0x52 / 255, 0x46 / 255),
};
const safe = (s) => String(s ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
  .replace(/–|—/g, '-').replace(/[^\x20-\x7E -ÿ•]/g, '');
function wrap(text, font, size, maxW) {
  const out = []; let line = '';
  for (const w of safe(text).split(/\s+/).filter(Boolean)) {
    const t = line ? line + ' ' + w : w;
    if (font.widthOfTextAtSize(t, size) <= maxW) line = t; else { if (line) out.push(line); line = w; }
  }
  if (line) out.push(line);
  return out;
}

export async function buildStaffSheet(r, { contact = '' } = {}) {
  const EVENT = eventOf(r); // this restaurant's event (was always Burger Blastoff)
  const doc = await PDFDocument.create();
  doc.setTitle(`BiteBook staff guide - ${r.name}`);
  const F = {
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    reg: await doc.embedFont(StandardFonts.Helvetica),
    mono: await doc.embedFont(StandardFonts.CourierBold),
  };
  const p = doc.addPage([W, H]);
  const txt = (s, x, y, f, sz, c = C.ink) => p.drawText(safe(s), { x, y, font: f, size: sz, color: c });
  const para = (s, x, y, f, sz, maxW, c = C.ink, lh = 1.3) => {
    for (const ln of wrap(s, f, sz, maxW)) { p.drawText(ln, { x, y: y - sz, font: f, size: sz, color: c }); y -= sz * lh; }
    return y;
  };

  p.drawRectangle({ x: 0, y: 0, width: W, height: H, color: C.paper });
  // Header
  // Header: plainly a staff guide for BiteBook's Wing Month (Will, Dec 14)
  p.drawRectangle({ x: 0, y: H - 92, width: W, height: 92, color: C.ink });
  const logo = LOGO ? await doc.embedPng(LOGO).catch(() => null) : null;
  if (logo) {
    const lh = 30, lw = lh * logo.width / logo.height;
    p.drawImage(logo, { x: W - M - lw, y: H - 46 - lh / 2, width: lw, height: lh });
  }
  txt(`BITEBOOK ${EVENT.name.toUpperCase()}`, M, H - 30, F.mono, 11, C.mustard);
  txt('STAFF GUIDE', M, H - 62, F.bold, 30, C.paper);
  txt('How to take a BiteBook pass at your restaurant', M, H - 80, F.reg, 10.5, C.paper);

  let y = H - 106;
  y = para(r.name, M, y, F.bold, 26, W - 2 * M, C.ink, 1.1);
  y = para(r.address, M, y - 2, F.reg, 10, W - 2 * M, C.muted);
  y -= 10;

  // Offer box
  const terms = [...r.terms];
  const dealLines = wrap(r.deal, F.bold, 20, W - 2 * M - 30);
  const condLines = wrap(r.condition, F.reg, 11.5, W - 2 * M - 30);
  const termLine = terms.length ? terms.join('  ·  ') : '';
  const boxH = 26 + dealLines.length * 22 + condLines.length * 15 + (termLine ? 20 : 0) + 12;
  p.drawRectangle({ x: M, y: y - boxH, width: W - 2 * M, height: boxH, color: C.mustard, borderColor: C.ink, borderWidth: 1.6 });
  let by = y - 18;
  txt('YOUR BITEBOOK OFFER', M + 15, by, F.mono, 9);
  by -= 4;
  for (const l of dealLines) { by -= 22; txt(l, M + 15, by, F.bold, 20); }
  by -= 4;
  for (const l of condLines) { by -= 15; txt(l, M + 15, by, F.reg, 11.5); }
  if (termLine) { by -= 18; txt(termLine, M + 15, by, F.bold, 10); }
  y -= boxH + 10;

  // Valid dates, in their own box so nobody misses them
  const vh = 40;
  p.drawRectangle({ x: M, y: y - vh, width: W - 2 * M, height: vh, color: C.white, borderColor: C.ink, borderWidth: 1.6 });
  txt('VALID ONLY', M + 15, y - 17, F.mono, 9, C.red);
  txt(EVENT.datesLabel, M + 15, y - 33, F.bold, 15);
  const vn = `Not valid before ${EVENT.startShort || EVENT.startLabel} or after ${EVENT.endLabel}.`;
  const vnw = W - 2 * M - 15 - F.bold.widthOfTextAtSize(EVENT.datesLabel, 15) - 40;
  para(vn, W - M - 15 - Math.min(vnw, 190), y - 12, F.reg, 10, Math.min(vnw, 190), C.muted, 1.3);
  y -= vh + 12;

  // Steps (left) + practice QR (right)
  const colW = 330;
  txt('TWO WAYS TO REDEEM  (EITHER ONE WORKS)', M, y - 10, F.mono, 10, C.red);
  let sy = y - 26;
  // What the bar looks like on the phone screen, so a printed guide shows it too
  const slideBar = () => {
    const h = 24, w = colW - 60, x = M + 32;
    p.drawRectangle({ x, y: sy - h, width: w, height: h, color: C.red, borderColor: C.ink, borderWidth: 1.3 });
    p.drawRectangle({ x: x + 3, y: sy - h + 3, width: 28, height: h - 6, color: C.paper, borderColor: C.ink, borderWidth: 1 });
    txt('>>', x + 10, sy - h / 2 - 4, F.bold, 11);
    const t = 'SLIDE TO REDEEM';
    txt(t, x + (w + 28 - F.bold.widthOfTextAtSize(t, 11)) / 2, sy - h / 2 - 4, F.bold, 11, C.white);
    sy -= h + 8;
  };
  const steps = [
    ['On the guest\'s phone', 'The guest taps the QR code and slides the bar to redeem while you watch. They can keep their phone.'],
    ['On your phone', 'Scan the guest\'s QR code with your camera and slide the bar to redeem.'],
    ['Check the screen, then slide', `It should say ${r.name} and "VALID."`],
    ['When it turns green, give them the deal', 'Ring it up like any other discount.'],
  ];
  steps.forEach(([t, b], i) => {
    if (i === 2) { txt('EITHER WAY', M, sy - 8, F.mono, 10, C.red); sy -= 20; }
    if (i < 2) { // two ways to redeem; the lines after apply to both
      p.drawCircle({ x: M + 12, y: sy - 8, size: 11.5, color: C.mustard, borderColor: C.ink, borderWidth: 1.2 });
      txt(String(i + 1), M + 8.6, sy - 12.5, F.bold, 12);
    }
    txt(t, M + 32, sy - 10, F.bold, 11.5);
    sy -= 15;
    for (const ln of [].concat(b)) sy = para(ln, M + 32, sy, F.reg, 10, colW - 32, C.muted, 1.3) - 2;
    if (i === 2) { sy -= 3; slideBar(); } else sy -= 7;
  });

  // Practice both ways (Will, Dec 27): tap a button (guide open on a phone) or scan the QR code
  const demoUrl = `${SITE_URL}/r/demo-${r.id}`;
  const link = (url, x, ly, w, h) => {
    const ref = doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [x, ly, x + w, ly + h], Border: [0, 0, 0], A: { Type: 'Action', S: 'URI', URI: PDFString.of(url) } }));
    const list = p.node.Annots();
    if (list) list.push(ref); else p.node.set(PDFName.of('Annots'), doc.context.obj([ref]));
  };
  const qx = M + colW + 26, qw = W - M - qx;
  const qTop = y - 4, px = qx + 14, pw = qw - 28;
  txt('PRACTICE BOTH WAYS', px, qTop - 18, F.mono, 9.5, C.green);
  let py = para('Nothing gets used up.', px, qTop - 23, F.reg, 9, pw, C.muted, 1.3) - 8;
  txt('1. Tap and slide', px, py - 9, F.bold, 10.5); py -= 16;
  const bh = 28;
  p.drawRectangle({ x: px, y: py - bh, width: pw, height: bh, color: C.red, borderColor: C.ink, borderWidth: 1.2 });
  const bt = 'TAP HERE TO PRACTICE';
  txt(bt, px + (pw - F.bold.widthOfTextAtSize(bt, 10)) / 2, py - bh / 2 - 3.5, F.bold, 10, C.white);
  link(demoUrl, px, py - bh, pw, bh); py -= bh + 3;
  py = para('Open this guide on a phone to tap.', px, py, F.reg, 8, pw, C.muted, 1.3) - 8;
  txt('2. Scan and slide', px, py - 9, F.bold, 10.5); py -= 16;
  const qrBox = 98, qy = py - qrBox, qrx = qx + (qw - qrBox) / 2;
  const boxBottom = Math.min(sy + 4, qy - 10);
  p.drawRectangle({ x: qx, y: boxBottom, width: qw, height: qTop - boxBottom, borderColor: C.ink, borderWidth: 1.2 });
  const m = qrMatrix(demoUrl);
  const n = m.length, quiet = 2, cell = qrBox / (n + quiet * 2);
  p.drawRectangle({ x: qrx, y: qy, width: qrBox, height: qrBox, color: C.white });
  for (let rr = 0; rr < n; rr++) for (let cc = 0; cc < n; cc++) {
    if (!m[rr][cc]) continue;
    let run = 1; while (cc + run < n && m[rr][cc + run]) run++;
    p.drawRectangle({ x: qrx + (quiet + cc) * cell, y: qy + qrBox - (quiet + rr + 1) * cell, width: run * cell + 0.05, height: cell + 0.05, color: C.ink });
    cc += run - 1;
  }
  link(demoUrl, qrx, qy, qrBox, qrBox);
  sy = Math.min(sy, boxBottom - 4);
  y = sy - 10;

  // Do / Don't (Sam, Dec 8: keep the bottom half short)
  const half = (W - 2 * M - 14) / 2;
  const dos = ['Charge normally for add-ons and tax', "Page won't load? If the pass looks right, honor it and tell us"];
  const donts = ['Honor a red "Already redeemed" screen', 'Take passes outside the valid dates', 'Argue with a guest. Just tell us'];
  const list = (title, items, x, color) => {
    let ly = y;
    txt(title, x, ly - 14, F.bold, 15, color);
    ly -= 26;
    for (const it of items) { txt('•', x, ly - 12, F.bold, 13, color); ly = para(it, x + 14, ly, F.reg, 11.5, half - 16, C.ink, 1.28) - 5; }
    return ly;
  };
  const l1 = list('DO', dos, M, C.green);
  const l2 = list("DON'T", donts, M + half + 14, C.red);
  y = Math.min(l1, l2) - 12;

  // One box: we've got your back
  const back = "Problem or unhappy guest? Let us know. We'll refund them and cover their meal.";
  const backLines = wrap(back, F.bold, 12, W - 2 * M - 30);
  const backH = 34 + backLines.length * 16;
  p.drawRectangle({ x: M, y: y - backH, width: W - 2 * M, height: backH, color: C.ink });
  txt("WE'VE GOT YOUR BACK", M + 15, y - 18, F.mono, 9.5, C.mustard);
  para(back, M + 15, y - 24, F.bold, 12, W - 2 * M - 30, C.paper, 1.33);

  // Footer
  p.drawRectangle({ x: 0, y: 0, width: W, height: 40, color: C.ink });
  const help = `Questions? ${contact ? contact + '  ·  ' : ''}${SUPPORT_EMAIL}`;
  txt(help, M, 15, F.mono, 10, C.paper);
  txt('getbitebook.com', W - M - F.mono.widthOfTextAtSize('getbitebook.com', 10), 15, F.mono, 10, C.mustard);
  return doc.save();
}
