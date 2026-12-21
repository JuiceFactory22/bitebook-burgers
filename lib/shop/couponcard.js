// The claimed-coupon card on the spin and pick pages (Dec 21, Sam approved the teal mockup).
// One main action: Add to Google Wallet (Android only for now; Apple Wallet comes later).
// The book offer sits small underneath. No "Open my full coupon" link: the coupon is in their texts/email,
// and this card already shows the deal, restaurant and QR code.

export const CARD_CSS = `
.prize.tk,.mine.tk{background:none;border:0;box-shadow:none;padding:0}
.cpnpage{box-sizing:border-box;width:min(100%,440px);margin:0 auto;padding:22px 22px 40px 16px}
.cpn{border:2.5px solid var(--ink,#1c140f);box-shadow:5px 5px 0 var(--ink,#1c140f);border-radius:16px;overflow:hidden;background:#fffaf0;text-align:left;color:var(--ink,#1c140f)}
.cpn .cb{background:#127e73;color:#fff;padding:16px 16px 14px}
.cpn .ok{display:inline-block;font-family:'Space Mono',monospace;font-size:.72rem;font-weight:700;letter-spacing:.1em;text-transform:uppercase;background:rgba(255,255,255,.18);border-radius:20px;padding:4px 10px}
.cpn .cd{font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.45rem;line-height:1.15;margin-top:10px}
.cpn .cr{font-weight:600;font-size:1rem;margin-top:4px}
.cpn .cq{display:block;width:168px;height:168px;box-sizing:border-box;margin:14px auto 4px;background:#fff;border-radius:12px;padding:8px}
.cpn .cc{text-align:center;font-size:.8rem}
.cpn .cbody{padding:14px 16px 16px}
.cpn a.gwb{display:flex;align-items:center;justify-content:center;gap:10px;width:auto;margin:0;background:#1c140f;color:#fff;border:0;border-radius:999px;padding:14px;font-family:Roboto,Arial,sans-serif;font-weight:700;font-size:1.05rem;text-decoration:none}
.cpn a.gwb i{display:inline-block;width:22px;height:16px;border-radius:3px;background:linear-gradient(#4285f4 0 33%,#34a853 0 50%,#fbbc04 0 66%,#ea4335 0)}
.cpn .why{text-align:center;font-size:.82rem;margin:8px 0 0;opacity:.85}
.cpn .hr{height:1px;background:rgba(28,20,15,.14);margin:16px 0 12px}
.cpn .up{display:flex;align-items:center;justify-content:space-between;gap:10px}
.cpn .up b{font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1rem;margin:0;display:inline}
.cpn button.mini{flex:none;width:auto;margin:0;background:#e0442a;color:#fffaf0;border:2px solid #1c140f;border-radius:10px;padding:9px 12px;font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:.9rem;cursor:pointer;animation:none;box-shadow:none}
`;

// After a claim, both pages turn into the same coupon page (Sam, Dec 21): just the top bar and this card.
// No headline (the card already says "Your free coupon"), no wheel, no restaurant list or photos below.
// Client function (plain ES5, no template expressions inside): couponCard(box, coupon, spotCount, onBuy)
export const CARD_JS = `
  function couponCard(box, c, count, onBuy) {
    function mk(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
    box.innerHTML = ''; box.classList.add('tk');
    var main = document.querySelector('main') || document.body, host = document.getElementById('cpnPage');
    if (!host) { host = mk('div', 'cpnpage'); host.id = 'cpnPage'; main.insertBefore(host, main.firstChild); }
    Array.prototype.forEach.call(main.children, function (ch) { if (ch !== host) ch.style.display = 'none'; });
    var ft = document.querySelector('body > footer'); if (ft) ft.style.display = 'none'; // same page from spin or pick
    host.innerHTML = '';
    var card = mk('div', 'cpn'), band = mk('div', 'cb'), body = mk('div', 'cbody');
    band.appendChild(mk('span', 'ok', '\\u2713 Your free coupon'));
    band.appendChild(mk('div', 'cd', c.deal));
    band.appendChild(mk('div', 'cr', c.restaurant));
    var cid = c.id || String(c.link || '').split('/book/')[1] || '';
    if (cid) {
      var qi = mk('img', 'cq'); qi.src = '/qr/' + cid; qi.alt = 'Your coupon QR code'; qi.width = 168; qi.height = 168;
      band.appendChild(qi);
      band.appendChild(mk('div', 'cc', 'Show this at the counter'));
    }
    card.appendChild(band);
    var gw = cid && /Android/i.test(navigator.userAgent);
    if (gw) {
      var a = mk('a', 'gwb'); a.href = '/wallet/google/' + cid;
      a.appendChild(mk('i')); a.appendChild(document.createTextNode('Add to Google Wallet'));
      body.appendChild(a);
      body.appendChild(mk('p', 'why', 'Keeps it on your phone, plus a reminder before it runs out.'));
    }
    if (onBuy) {
      if (gw) body.appendChild(mk('div', 'hr'));
      var up = mk('div', 'up');
      up.appendChild(mk('b', null, count > 1 ? 'Want all ' + count + ' spots?' : 'Want every spot?'));
      var btn = mk('button', 'mini', 'Get every deal \\u2192'); btn.type = 'button'; btn.onclick = onBuy;
      up.appendChild(btn); body.appendChild(up);
    }
    if (body.childNodes.length) card.appendChild(body);
    host.appendChild(card);
    try { window.scrollTo(0, 0); } catch (_) {}
  }
`;
