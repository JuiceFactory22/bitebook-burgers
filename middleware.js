// Vercel Routing Middleware: lets the CDN serve the ad landing pages from its cache.
// Ad clicks add a unique ?fbclid=... (plus utm_ tags) to every link, and the CDN treats every different link as
// a different page, so nothing would ever be served from cache. Here the page is fetched without the query string
// (the visitor's address bar keeps it, and the page's own script still reads src/utm_source/reset from there).
// Runs only for the spin page and the passport sales pages; everything else is untouched.
// Pick-a-deal page (/pick/<event>/<city>, Dec 10): the visitor's likely area is picked here from Vercel's rough-location
// headers (free, already on the request) and passed as ?near=<area>, so each area's page is cached on its own.
// ?area=<id> forces one (for checking).
import { nearestArea, isArea } from './lib/spin-areas.js';

export const config = { matcher: ['/spin/:event/:city', '/pick/:event/:city', '/wings/:city'] };

export default function middleware(request) {
  const url = new URL(request.url);
  const p = url.pathname.split('/'); // ['', 'pick', event, city]
  if (p[1] === 'pick') {
    const city = p[3];
    const asked = (url.searchParams.get('area') || '').toLowerCase();
    const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : NaN; };
    const near = isArea(city, asked) ? asked
      : nearestArea(city, num(request.headers.get('x-vercel-ip-latitude')), num(request.headers.get('x-vercel-ip-longitude')));
    url.search = `?near=${near}`;
    return new Response(null, { headers: { 'x-middleware-rewrite': url.toString() } });
  }
  if (!url.search || url.pathname === '/wings/thanks') return; // thank-you page needs its session_id
  const layout = url.searchParams.get('layout'); // page version (Will, Dec 9: ?layout=map), so each version caches on its own
  url.search = layout === 'map' || layout === 'classic' ? `?layout=${layout}` : ''; // classic = the saved previous page
  return new Response(null, { headers: { 'x-middleware-rewrite': url.toString() } });
}
