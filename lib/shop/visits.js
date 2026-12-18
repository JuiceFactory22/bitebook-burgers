// Visit measurement for the buy page (/wings/<city>) and spin page (/spin/wings/<city>), Nov 29, 2026.
// The spin area page (/spin/wings/<city>/area, Dec 9) is recorded as page 'spin-area', so the two pages compare.
// The pick-a-deal page (/pick/wings/<city>, Dec 10) is recorded as page 'pick'.
// Measures real visitors on their own phones, without relying on Meta's pixel:
//   arrived   -> the page reached their phone (sent as soon as the page starts, before it finishes loading)
//   timings   -> time to first byte, first content, main content (LCP), full load, on their device
//   behavior  -> deepest scroll, "Get my passport" taps, payment form on screen, first tap inside the payment
//                form (Dec 2), spin (on the pick page: tapped a deal), claim, time on page
//   checkout  -> when the Stripe form started loading, how long until it was ready, how long the phone was
//                frozen (long tasks; Android only), and whether Stripe loaded its hCaptcha bot check
// No personal data: a random visit id, the page, city, ad source, browser type and the numbers above.
// The browser script is tiny and only uses sendBeacon (low priority, never blocks the page).
import { query } from '../db.js';

// Pick page layout test (Will, Dec 16): each pick-page visitor gets the map only ('b') or the map plus the list of
// deals ('a'), 50/50, remembered on the phone; ?layout=map / ?layout=list forces one (not remembered); coupon swap
// links always get the list. Saved in page_visits.form_arm for page = 'pick'.
// Claim-form split test ended Dec 15 (Sam): everyone gets version A (first name, mobile, email required).
// Results Dec 7-15: A 131 claims, B (no email box) 149, no sales from either yet. ?form=b no longer switches it.
// Inline script for the page. Put it at the very top of <body>: it must not wait for anything else.
export const visitScript = `<script>(function(){try{
var P=location.pathname.split('/'),spin=P[1]==='spin',pk=P[1]==='pick',dm=P[1]==='f',st=P[1]==='s',page=spin?(P[4]==='area'||document.documentElement.getAttribute('data-bbpage')==='spin-area'?'spin-area':'spin'):pk?'pick':dm?'dm':st?'story':P[3]==='deals'?'deals':'buy',city=(dm?({d:'denver',n:'nashville',p:'phoenix'})[(P[2]||'').charAt(0)]:spin||pk?P[3]:P[2])||'';
var id=Math.random().toString(36).slice(2)+Date.now().toString(36),q=new URLSearchParams(location.search),ua=navigator.userAgent;
var arm='';if(spin){arm='a';window.bbFormArm=arm}
if(pk){var lo=q.get('layout');window.bbPickLayout='list';if(lo==='map'){window.bbPickLayout='map';arm='b';document.documentElement.classList.add('pk-map')}else{var nt=q.get('note'),K='bb_pick_note';if(q.get('swap'))nt='on';if(nt!=='on'&&nt!=='off'){try{nt=localStorage.getItem(K)}catch(e){}}if(nt!=='on'&&nt!=='off')nt=Math.random()<.5?'on':'off';try{if(!q.get('note')&&!q.get('swap')&&!q.get('layout'))localStorage.setItem(K,nt)}catch(e){}window.bbPickNote=nt;arm=nt==='on'?'c':'d';if(nt==='off')document.documentElement.classList.add('pk-nonote')}}
var v={id:id,page:page,city:city,src:(dm?'dm:'+(P[2]||''):st?'st:'+(P[3]||''):(q.get('utm_source')||q.get('src')||'')).slice(0,20),ad:(q.get('utm_content')||'').slice(0,30),fbclid:q.has('fbclid')?1:0,
app:/Instagram/.test(ua)?'ig':/FBAN|FBAV|FB_IAB/.test(ua)?'fb':'',os:/iPhone|iPad/.test(ua)?'ios':/Android/.test(ua)?'android':'other',
conn:(navigator.connection&&navigator.connection.effectiveType)||'',scroll:0,buy:0,form:0,touch:0,spun:0,claimed:0};
var t0=performance.now();
function send(kind){v.kind=kind;v.ms=Math.round(performance.now());try{v.captcha=performance.getEntriesByType('resource').some(function(r){return r.name.indexOf('hcaptcha')>-1})?1:0}catch(e){}try{navigator.sendBeacon('/api/shop?op=visit',JSON.stringify(v))}catch(e){}}
v.arm=arm;send('arrive');
try{new PerformanceObserver(function(l){l.getEntries().forEach(function(e){if(e.name==='first-contentful-paint')v.fcp=Math.round(e.startTime)})}).observe({type:'paint',buffered:true});
new PerformanceObserver(function(l){var e=l.getEntries();if(e.length)v.lcp=Math.round(e[e.length-1].startTime)}).observe({type:'largest-contentful-paint',buffered:true})}catch(e){}
addEventListener('scroll',function(){var h=document.documentElement.scrollHeight-innerHeight;if(h>0){var s=Math.round(100*scrollY/h);if(s>v.scroll)v.scroll=Math.min(100,s)}},{passive:true});
addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a[href="#buy"],a[data-buy],#go,button.pc,button.pcb');if(!a)return;if(a.id==='go'||a.classList.contains('pc')||a.classList.contains('pcb'))v.spun=1;else v.buy=1},true);
addEventListener('submit',function(e){if(e.target&&e.target.id==='claim')v.claimed=1},true);
addEventListener('blur',function(){setTimeout(function(){var a=document.activeElement,c=document.getElementById('checkout');if(!v.touch&&a&&a.tagName==='IFRAME'&&c&&c.contains(a)){v.touch=1;send('touch')}},0)});
v.block=0;v.blockForm=0;try{new PerformanceObserver(function(l){l.getEntries().forEach(function(e){var b=Math.max(0,e.duration-50);v.block+=Math.round(b);if(v.formStart&&e.startTime>=v.formStart)v.blockForm+=Math.round(b)})}).observe({type:'longtask',buffered:true})}catch(e){}
addEventListener('DOMContentLoaded',function(){var b=document.getElementById('checkout');if(!b)return;if('IntersectionObserver' in window){var o=new IntersectionObserver(function(x){if(x[0].isIntersecting){v.form=1;o.disconnect()}},{threshold:0.3});o.observe(b)}
var mo=new MutationObserver(function(){var f=b.querySelector('iframe');if(f&&!v.formStart){v.formStart=Math.round(performance.now());mo.disconnect();f.addEventListener('load',function(){v.formReady=Math.round(performance.now())-v.formStart;send('form')})}});mo.observe(b,{childList:true,subtree:true})});
addEventListener('load',function(){setTimeout(function(){var n=performance.getEntriesByType('navigation')[0];if(n){v.ttfb=Math.round(n.responseStart);v.load=Math.round(n.loadEventStart)}send('load')},0)});
var sent=0;function bye(){if(sent&&performance.now()-sent<1000)return;sent=performance.now();send('leave')}
addEventListener('visibilitychange',function(){if(document.visibilityState==='hidden')bye()});addEventListener('pagehide',bye);
}catch(e){}})();</script>`;

async function ensureTable() {
  await query(`CREATE TABLE IF NOT EXISTS page_visits (
    id text PRIMARY KEY, page text, city text, src text, ad text, fbclid int, app text, os text, conn text,
    first_at timestamptz NOT NULL DEFAULT now(), last_at timestamptz NOT NULL DEFAULT now(),
    loaded int DEFAULT 0, ttfb int, fcp int, lcp int, load_ms int,
    max_scroll int DEFAULT 0, tapped_buy int DEFAULT 0, saw_form int DEFAULT 0, spun int DEFAULT 0, claimed int DEFAULT 0,
    time_on_page_ms int, beacons int DEFAULT 1)`);
  // Added Nov 29 (evening): payment form timing and how long the phone was frozen
  await query(`ALTER TABLE page_visits ADD COLUMN IF NOT EXISTS form_start_ms int, ADD COLUMN IF NOT EXISTS form_ready_ms int,
    ADD COLUMN IF NOT EXISTS blocked_ms int, ADD COLUMN IF NOT EXISTS blocked_after_form_ms int, ADD COLUMN IF NOT EXISTS captcha int DEFAULT 0`);
  // Added Dec 2: first tap inside the payment form (typing, Apple Pay, card fields)
  await query(`ALTER TABLE page_visits ADD COLUMN IF NOT EXISTS touched_form int DEFAULT 0`);
  // Added Dec 7: which claim-form version a spin-page visitor saw (a = name + phone + email, b = name + phone)
  await query(`ALTER TABLE page_visits ADD COLUMN IF NOT EXISTS form_arm text`);
}

const int = (x) => (Number.isFinite(Number(x)) ? Math.max(0, Math.min(2000000, Math.round(Number(x)))) : null);
const str = (x, n) => String(x || '').replace(/[^\w.|:-]/g, '').slice(0, n);
const flag = (x) => (Number(x) ? 1 : 0);

let ready = null;
export async function recordVisit(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).end();
  try {
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const id = str(b.id, 40);
    if (!id || !['buy', 'spin', 'spin-area', 'pick', 'dm', 'story', 'deals'].includes(b.page)) return res.status(204).end();
    ready ||= ensureTable();
    await ready;
    const leave = b.kind === 'leave';
    await query(
      `INSERT INTO page_visits (id, page, city, src, ad, fbclid, app, os, conn, loaded, ttfb, fcp, lcp, load_ms,
         max_scroll, tapped_buy, saw_form, spun, claimed, time_on_page_ms,
         form_start_ms, form_ready_ms, blocked_ms, blocked_after_form_ms, captcha, touched_form, form_arm)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27)
       ON CONFLICT (id) DO UPDATE SET last_at = now(), beacons = page_visits.beacons + 1,
         loaded = GREATEST(page_visits.loaded, EXCLUDED.loaded),
         ttfb = COALESCE(EXCLUDED.ttfb, page_visits.ttfb), fcp = COALESCE(EXCLUDED.fcp, page_visits.fcp),
         lcp = COALESCE(EXCLUDED.lcp, page_visits.lcp), load_ms = COALESCE(EXCLUDED.load_ms, page_visits.load_ms),
         max_scroll = GREATEST(page_visits.max_scroll, EXCLUDED.max_scroll),
         tapped_buy = GREATEST(page_visits.tapped_buy, EXCLUDED.tapped_buy), saw_form = GREATEST(page_visits.saw_form, EXCLUDED.saw_form),
         spun = GREATEST(page_visits.spun, EXCLUDED.spun), claimed = GREATEST(page_visits.claimed, EXCLUDED.claimed),
         time_on_page_ms = GREATEST(COALESCE(page_visits.time_on_page_ms, 0), COALESCE(EXCLUDED.time_on_page_ms, 0)),
         form_start_ms = COALESCE(page_visits.form_start_ms, EXCLUDED.form_start_ms),
         form_ready_ms = COALESCE(page_visits.form_ready_ms, EXCLUDED.form_ready_ms),
         blocked_ms = GREATEST(COALESCE(page_visits.blocked_ms, 0), COALESCE(EXCLUDED.blocked_ms, 0)),
         blocked_after_form_ms = GREATEST(COALESCE(page_visits.blocked_after_form_ms, 0), COALESCE(EXCLUDED.blocked_after_form_ms, 0)),
         captcha = GREATEST(page_visits.captcha, EXCLUDED.captcha),
         touched_form = GREATEST(COALESCE(page_visits.touched_form, 0), EXCLUDED.touched_form),
         form_arm = COALESCE(page_visits.form_arm, EXCLUDED.form_arm)`,
      [id, b.page, str(b.city, 20), str(b.src, 20), str(b.ad, 30), flag(b.fbclid), str(b.app, 4), str(b.os, 8), str(b.conn, 8),
        b.kind === 'arrive' ? 0 : (b.load != null || b.kind === 'load' ? 1 : 0),
        int(b.ttfb), int(b.fcp), int(b.lcp), int(b.load),
        Math.min(100, int(b.scroll) || 0), flag(b.buy), flag(b.form), flag(b.spun), flag(b.claimed),
        leave ? int(b.ms) : null,
        int(b.formStart), int(b.formReady), int(b.block), int(b.blockForm), flag(b.captcha), flag(b.touch),
        b.arm === 'a' || b.arm === 'b' ? b.arm : null],
    );
  } catch { /* measurement must never break anything */ }
  return res.status(204).end();
}
