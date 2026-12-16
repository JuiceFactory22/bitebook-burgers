// Pictures for the spin-winner texts (picture texts / MMS, Dec 2, 2026). Copy and timing: project doc
// messaging/MESSAGING-CADENCES.md (WING-NUR-*).
//
// Text 2's picture: the city's four best-known spots (each restaurant's Main photo from the photo sheet) in a 2x2
// grid, with "<N>+ deals" and "$25 $20" across the middle on a soft dark glow. Built on request at
// /img/offer/<city>?e=<event> (api/shop.js op=offerpic) and cached on the CDN for 10 minutes, so the count and
// prices always match the sheet.
//
// The server has no system fonts, so the words are drawn as shapes from the Inter font files in lib/fonts/.
import opentype from 'opentype.js';
import { readFileSync } from 'node:fs';

const INK = '#1c140f';
const CREAM = '#fffaf0';
const GOLD = '#f2ac1d';

let fonts = null;
function loadFonts() {
  if (fonts) return fonts;
  const load = (f) => {
    const buf = readFileSync(new URL(`./fonts/${f}`, import.meta.url));
    return opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  };
  fonts = { regular: load('inter-latin-400-normal.woff'), black: load('inter-latin-900-normal.woff') };
  return fonts;
}

// SVG path for a line of text; anchor 'start' | 'middle' | 'end'. Returns { svg, width }.
function textPath(str, { font, size, x, y, anchor = 'start', fill }) {
  const width = font.getAdvanceWidth(str, size);
  const left = anchor === 'middle' ? x - width / 2 : anchor === 'end' ? x - width : x;
  const d = font.getPath(str, left, y, size).toPathData(2);
  return { svg: `<path d="${d}" fill="${fill}"/>`, width, left };
}

// tiles: up to 4 image buffers (any size; cropped square here). count: number of deals. full/price: "$25" / "$20".
export async function offerPicture({ tiles, count, food, full, price }) {
  const sharp = (await import('sharp')).default;
  const { regular, black } = loadFonts();
  const G = 8, S = 396, W = 2 * S + 3 * G, H = W;
  const squares = await Promise.all(tiles.slice(0, 4).map((b) =>
    sharp(b).rotate().resize({ width: S, height: S, fit: 'cover', position: sharp.strategy.attention }).toBuffer()));
  const spots = [[G, G], [2 * G + S, G], [G, 2 * G + S], [2 * G + S, 2 * G + S]];
  const layers = squares.map((input, i) => ({ input, left: spots[i][0], top: spots[i][1] }));

  // "31+ deals" over the middle, then "$25" (struck) and a bigger "$20". No food word (Sam, Dec 7: "31 wing deals"
  // felt like a lot of wings), and a "+" because restaurants keep joining
  const headline = textPath(`${count}+ deals`, { font: black, size: 68, x: W / 2, y: H / 2 - 10, anchor: 'middle', fill: CREAM });
  // No "was" price (Will, Dec 16: one $9.99 price, nothing crossed out): just the price, centered
  const hasWas = !!full && full !== price;
  const was = hasWas ? textPath(full, { font: regular, size: 54, x: W / 2 - 14, y: H / 2 + 74, anchor: 'end', fill: '#d8cbbd' }) : { svg: '' };
  const now = textPath(price, hasWas ? { font: black, size: 78, x: W / 2 + 10, y: H / 2 + 78, anchor: 'start', fill: GOLD } : { font: black, size: 84, x: W / 2, y: H / 2 + 80, anchor: 'middle', fill: GOLD });
  const strike = hasWas ? `<rect x="${was.left - 3}" y="${H / 2 + 74 - 21}" width="${was.width + 6}" height="5" fill="#d8cbbd"/>` : '';
  const overlay = Buffer.from(`<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
    <defs><radialGradient id="g" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="${INK}" stop-opacity="0.95"/>
      <stop offset="0.62" stop-color="${INK}" stop-opacity="0.8"/><stop offset="1" stop-color="${INK}" stop-opacity="0"/></radialGradient></defs>
    <ellipse cx="${W / 2}" cy="${H / 2 + 14}" rx="${W * 0.5}" ry="${H * 0.23}" fill="url(#g)"/>
    ${headline.svg}${was.svg}${strike}${now.svg}</svg>`);
  return sharp({ create: { width: W, height: H, channels: 3, background: INK } })
    .composite([...layers, { input: overlay, left: 0, top: 0 }])
    .jpeg({ quality: 82, mozjpeg: true })
    .toBuffer();
}
