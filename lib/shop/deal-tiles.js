// The deal builder on the February sign-up pages (/reserve/monthly and /reserve/coffee), Dec 29, 2026.
// Restaurants tap a ready-made deal (or write their own), set the limits, and can add a big spender bonus.
// The deal is required. Wing Month's page (/reserve) keeps the older builder in reserve-page.html.
//
// To change the suggested deals, edit TILES below. Each deal is [big text, small text, the wording guests see].
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const TILES = {
  monthly: {
    deals: [
      ['Half off food', 'up to $25 off', 'Half off your food, up to $25 off'],
      ['Buy 1, get 1 free', 'any entrée', 'Buy one entrée, get one free'],
      ['Free entrée', 'when you spend $40', 'Free entrée when you spend $40'],
      ['2 for $30', '2 entrées + an appetizer', '2 entrées + an appetizer for $30'],
      ['Half-price appetizers', 'as many as you want', 'Half-price appetizers, as many as you want'],
      ['Free appetizer', 'with any entrée', 'Free appetizer with any entrée'],
    ],
    ownHint: 'e.g. $10 off $25',
    limits: [['Dine-in only', 'Dine-in only.', true], ['Limit 1 per group', 'Limit 1 per group.', true]],
    spend: 100, // the big spender bonus starts here
    gift: { amounts: [15, 25, 50], start: 25 },
    bonuses: ['$25 off', 'Free dessert to go'],
  },
  coffee: {
    deals: [
      ['Free specialty drink', 'latte, cold brew, matcha', 'Free specialty drink'],
      ['Free coffee', 'any size, hot or iced', 'Free coffee, any size'],
      ['Half off your order', 'up to $20 off', 'Half off your order, up to $20 off'],
      ['Free drink', 'with any sandwich', 'Free drink with any sandwich'],
      ['Free pastry', 'with any drink', 'Free pastry with any drink'],
      ['Buy 1, get 1 free', 'any drink', 'Buy any drink, get one free'],
    ],
    ownHint: 'e.g. Free bag of beans when you spend $25',
    // Coffee is mostly to-go, so dine-in only starts off
    limits: [['Dine-in only', 'Dine-in only.', false], ['Limit 1 per group', 'Limit 1 per group.', true], ['Add-ons extra', 'Add-ons extra.', false]],
    spend: 50,
    gift: { amounts: [5, 10, 20], start: 10 },
    bonuses: ['$10 off', 'Free bag of beans'],
  },
};

export const TILE_CSS = `
  .ev-pick{display:grid;grid-template-columns:1fr 1fr;gap:12px}
  .t-box{border:2.5px solid var(--ink);background:#fff;color:var(--ink);text-align:left;cursor:pointer;font-family:'Inter',sans-serif;transition:transform .14s ease,box-shadow .14s ease}
  .t-box:hover{transform:translate(-2px,-2px);box-shadow:4px 4px 0 var(--ink)}
  .t-box[aria-pressed="true"],.t-box.on{box-shadow:4px 4px 0 var(--ink)}
  .t-box:focus-visible,.chip:focus-visible,.amt:focus-visible{outline:3px solid var(--gold);outline-offset:3px}
  .ev{padding:13px 14px;min-height:84px;display:flex;flex-direction:column;justify-content:center;gap:4px;text-decoration:none}
  .ev b,.tile b,.own b,.gift b{font-family:'Bricolage Grotesque',sans-serif;font-weight:800;line-height:1.08}
  .ev b{font-size:1.12rem}.ev span{font-size:.88rem;line-height:1.3}
  .ev[aria-current="true"]{background:var(--gold);box-shadow:4px 4px 0 var(--ink)}
  .deal-card{border:2.5px solid var(--ink);background:#fff;padding:20px 18px;margin-bottom:30px;scroll-margin:20px}
  .deal-card.missing{outline:3px solid var(--tomato);outline-offset:3px}
  .deal-card h2{font-size:1.5rem;font-weight:800;margin-bottom:8px}
  .deal-card>p{color:var(--ink-soft);font-size:.95rem;line-height:1.45;margin-bottom:14px}
  .deal-card .deal-open{width:100%;justify-content:center;margin:0;min-height:52px;font-size:1.06rem}
  .deal-card.has .deal-open{background:#fff}
  .deal-card .need{color:#b5301b;font-weight:600;margin:14px 0 0}
  .sees{background:var(--gold);border:2.5px solid var(--ink);padding:15px 16px}
  .deal-card .sees{margin-bottom:14px}
  .sees .mono{font-size:.9rem;font-weight:700;margin-bottom:5px}
  .sees b{display:block;font-family:'Bricolage Grotesque',sans-serif;font-weight:800;font-size:1.3rem;line-height:1.2;overflow-wrap:anywhere}
  .sees span{display:block;font-size:.92rem;line-height:1.4;margin-top:5px;overflow-wrap:anywhere}.sees span.plus{font-weight:600}
  .save-area{border-top:2.5px solid var(--ink);padding-top:26px}
  .save-area .btn{font-size:1.2rem;padding:18px 26px}
  .save-area .free{text-align:center;font-size:.92rem;color:var(--ink-soft);margin-top:16px}
  dialog.deal .deal-step{display:flex;align-items:center;gap:10px;margin:32px 0 12px;font:800 1.5rem/1.1 'Bricolage Grotesque',sans-serif;letter-spacing:-.02em;text-transform:none;color:var(--ink)}
  dialog.deal .deal-step i{flex:none;width:32px;height:32px;display:flex;align-items:center;justify-content:center;background:var(--tomato);color:#fff;font-style:normal;font-size:1.1rem;letter-spacing:0}
  #signupForm legend{font:800 1.5rem/1.1 'Bricolage Grotesque',sans-serif;letter-spacing:-.02em;text-transform:none;color:var(--ink)}
  #signupForm legend .opt{font:400 .95rem 'Inter',sans-serif;letter-spacing:0;color:var(--ink-soft)}
  .tiles{display:grid;grid-template-columns:1fr 1fr;gap:12px}
  .tile{min-height:118px;padding:13px 12px;display:flex;flex-direction:column;justify-content:space-between;gap:8px}
  .tile b{font-size:1.36rem}.tile span{font-size:.9rem;line-height:1.3}
  .tile[aria-pressed="true"],.own[aria-pressed="true"],.gift.on{background:var(--tomato);color:#fff}
  .edit{grid-column:1/-1}.edit label{display:block;font-weight:600;font-size:.9rem;margin-bottom:6px}
  dialog.deal input[type=text]{background:#fff}
  .own{width:100%;min-height:60px;margin-top:12px;padding:10px 14px;display:flex;align-items:center;gap:12px;border-style:dashed;background:transparent}
  .own i{font:800 1.7rem/1 'Bricolage Grotesque',sans-serif}.own b{font-size:1.18rem}
  #ownBox{margin-top:10px}
  .chips{display:flex;flex-wrap:wrap;gap:8px}
  .chip,.amt{min-height:44px;border:2px solid var(--ink);background:#fff;color:var(--ink);font:600 .92rem 'Inter',sans-serif;cursor:pointer}
  .chip{padding:0 13px}.chip[aria-pressed="true"]{background:var(--ink);color:#fff}
  #validBox{margin-top:10px}
  .bonus-sub{font-size:1rem;line-height:1.4;margin-bottom:10px}
  .gift-top{width:100%;min-height:84px;padding:14px;border:0;background:transparent;color:inherit;text-align:left;display:flex;align-items:center;gap:12px;cursor:pointer;font-family:'Inter',sans-serif}
  .gift-top>span:first-child{flex:1;min-width:0;display:flex;flex-direction:column;gap:5px;font-size:.92rem;line-height:1.3}
  .gift b{font-size:1.36rem}
  .gift .tag{flex:none;min-width:84px;padding:9px 10px;border:2px solid var(--ink);background:var(--tomato);color:#fff;text-align:center;font-weight:600;font-size:.92rem;line-height:1.2}
  .gift.on .tag{background:#fff;color:var(--ink);border-color:#fff}
  .amts{padding:0 14px 14px}.amts>div{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
  .amt[aria-pressed="true"]{background:var(--gold)}
  .amts input{margin-top:8px}
  .or{font-size:.9rem;color:var(--ink-soft);margin:12px 0 8px}
  #bonusOwn{margin-top:10px}
  dialog.deal .sees{margin-top:24px}
  .own-need{color:#b5301b;font-weight:600;font-size:.95rem;margin-top:8px}
  dialog.deal [hidden],.deal-card [hidden]{display:none!important}
  @media (prefers-reduced-motion:reduce){.t-box,.btn{transition:none}}
`;

// The box on the main form: opens the builder, then shows the deal they built.
export const dealCard = () => `    <section class="deal-card" id="dealCard" aria-labelledby="dealCardTitle">
      <h2 class="display" id="dealCardTitle">Your BiteBook deal</h2>
      <p>Pick one to save your spot. It's not final. We'll follow up to confirm it with you.</p>
      <div class="sees" id="cardSees" hidden><b id="cardDeal"></b><span id="cardTerms"></span><span class="plus" id="cardPlus"></span></div>
      <button type="button" class="deal-open" id="dealOpen" aria-haspopup="dialog">Build my deal <span aria-hidden="true">→</span></button>
      <p class="need" id="dealNeed" role="alert" hidden>Pick a deal first. You can change it later.</p>
      <input type="hidden" id="couponDetails" name="couponDetails">
      <input type="hidden" id="bigSpender" name="bigSpender">
    </section>
`;

export const eventPicker = (current) => `      <div class="field">
        <label id="evLabel">Which BiteBook event?</label>
        <div class="ev-pick" role="group" aria-labelledby="evLabel">
          <a class="t-box ev" href="/reserve/monthly" data-ev="monthly"${current === 'monthly' ? ' aria-current="true"' : ''}><b>Lunch &amp; Later</b><span>Restaurants and bars</span></a>
          <a class="t-box ev" href="/reserve/coffee" data-ev="coffee"${current === 'coffee' ? ' aria-current="true"' : ''}><b>Espresso Yourself</b><span>Coffee shops</span></a>
        </div>
      </div>
`;

export function builder(id) {
  const T = TILES[id];
  const data = JSON.stringify(T).replace(/</g, '\\u003c');
  return `<dialog class="deal" id="dealDialog" aria-labelledby="dealTitle">
  <div class="deal-in">
    <div class="deal-head">
      <h2 class="display" id="dealTitle">Build your BiteBook deal</h2>
      <button type="button" class="deal-x" id="dealClose" aria-label="Close">×</button>
    </div>
    <p class="deal-sub">Tap one to start. You can change the wording, and nothing's final until we confirm it with you.</p>

    <h3 class="deal-step"><i>1</i>Pick a deal</h3>
    <div class="tiles" id="tiles">
${T.deals.map((d, i) => `      <button type="button" class="t-box tile" data-i="${i}" aria-pressed="false"><b>${esc(d[0])}</b><span>${esc(d[1])}</span></button>`).join('\n')}
      <div class="edit" id="editBox" hidden><label for="editText">Change it if you like</label><input type="text" id="editText" maxlength="120"></div>
    </div>
    <button type="button" class="t-box own" id="ownBtn" aria-pressed="false"><i aria-hidden="true">+</i><b>Write your own deal</b></button>
    <div id="ownBox" hidden><input type="text" id="ownText" maxlength="160" placeholder="${esc(T.ownHint)}" aria-label="Your own deal"><p class="own-need" id="ownNeed" role="alert" hidden>Type your deal first. A rough idea is fine.</p></div>

    <h3 class="deal-step"><i>2</i>Add the details</h3>
    <div class="chips" id="limits">
${T.limits.map((l, i) => `      <button type="button" class="chip" data-i="${i}" aria-pressed="${l[2]}">${esc(l[0])}</button>`).join('\n')}
      <button type="button" class="chip" id="validBtn" aria-pressed="false">Only valid…</button>
    </div>
    <div id="validBox" hidden><input type="text" id="validText" maxlength="60" placeholder="e.g. Mon–Thu, or 2–5pm" aria-label="Valid days or times"></div>

    <h3 class="deal-step"><i>3</i>Big spender bonus</h3>
    <p class="bonus-sub">Optional. A little extra for anyone who spends $${T.spend} or more, on top of your deal.</p>
    <div class="t-box gift" id="gift">
      <button type="button" class="gift-top" id="giftBtn" aria-pressed="false"><span><b id="giftName"></b><span id="giftSub"></span></span><span class="tag" id="giftTag"></span></button>
      <div class="amts" id="amts" hidden><div>${T.gift.amounts.map((a) => `<button type="button" class="amt" data-a="${a}">$${a}</button>`).join('')}<button type="button" class="amt" data-a="other">Other</button></div>
        <input type="text" id="amtText" inputmode="numeric" maxlength="4" placeholder="$ amount" aria-label="Gift card amount" hidden></div>
    </div>
    <p class="or" id="orText"></p>
    <div class="chips" id="bonuses">
${T.bonuses.map((x) => `      <button type="button" class="chip" data-b="${esc(x)}" aria-pressed="false">${esc(x)}</button>`).join('\n')}
      <button type="button" class="chip" data-b="own" aria-pressed="false">Write your own</button>
    </div>
    <div id="bonusOwn" hidden><input type="text" id="bonusText" maxlength="100" placeholder="e.g. ${id === 'coffee' ? 'Free pound of coffee' : '$30 off their bill'}" aria-label="Your own bonus"></div>

    <div class="sees" aria-live="polite"><div class="mono">GUESTS WILL SEE</div><b id="seeDeal"></b><span id="seeTerms"></span><span class="plus" id="seePlus"></span></div>
    <div class="deal-actions"><button type="button" class="btn" id="dealUse">Use this deal <span>→</span></button></div>
  </div>
</dialog>
<script>
(function () {
  var T = ${data};
  var $ = function (id) { return document.getElementById(id); };
  var each = function (sel, fn) { Array.prototype.forEach.call(document.querySelectorAll(sel), fn); };
  var dlg = $('dealDialog'), openBtn = $('dealOpen'), card = $('dealCard');
  var texts = T.deals.map(function (d) { return d[2]; });
  var s = { pick: 0, editing: false, limits: T.limits.map(function (l) { return l[2]; }), valid: false, bonus: '', amt: T.gift.start };

  function clean(v) { return String(v || '').replace(/[|\\s]+/g, ' ').trim(); } // "|" splits the parts in the sheet
  function dealText() { return s.pick === 'own' ? clean($('ownText').value) : (clean(texts[s.pick]) || T.deals[s.pick][2]); }
  function terms() {
    var t = T.limits.filter(function (l, i) { return s.limits[i]; }).map(function (l) { return l[0]; });
    var v = clean($('validText').value).replace(/[.]$/, '');
    if (s.valid && v) t.push('Valid ' + v + ' only');
    return t;
  }
  function amount() { return s.amt === 'other' ? $('amtText').value.replace(/\\D/g, '').replace(/^0+/, '') : String(s.amt); }
  function bonusText() {
    if (!s.bonus) return '';
    if (s.bonus === 'gift') return amount() ? 'a $' + amount() + ' gift card for next time' : '';
    if (s.bonus === 'own') return clean($('bonusText').value);
    return /^Free /.test(s.bonus) ? 'a f' + s.bonus.slice(1) : s.bonus;
  }
  function plus() { var b = bonusText(); return b ? 'Plus, spend $' + T.spend + '+ and get ' + b : ''; }

  function draw() {
    each('.tile', function (b) {
      var i = +b.dataset.i, d = T.deals[i], mine = clean(texts[i]) && clean(texts[i]) !== d[2];
      b.setAttribute('aria-pressed', String(s.pick === i));
      b.firstChild.textContent = mine ? clean(texts[i]) : d[0];
      b.lastChild.textContent = mine ? 'your version' : d[1];
    });
    $('editBox').hidden = !(s.editing && s.pick !== 'own');
    $('ownBtn').setAttribute('aria-pressed', String(s.pick === 'own'));
    $('ownBox').hidden = s.pick !== 'own';
    if (dealText()) $('ownNeed').hidden = true;
    each('#limits [data-i]', function (b) { b.setAttribute('aria-pressed', String(s.limits[+b.dataset.i])); });
    $('validBtn').setAttribute('aria-pressed', String(s.valid)); $('validBox').hidden = !s.valid;
    var g = s.bonus === 'gift';
    $('gift').classList.toggle('on', g); $('giftBtn').setAttribute('aria-pressed', String(g));
    $('giftName').textContent = (amount() ? '$' + amount() + ' g' : 'G') + 'ift card';
    $('giftSub').textContent = g ? 'Pick the amount:' : 'Our favorite. It brings them back for another visit.';
    $('giftTag').textContent = g ? '✓ Added' : '+ Add';
    $('amts').hidden = !g; $('amtText').hidden = s.amt !== 'other';
    each('.amt', function (b) { b.setAttribute('aria-pressed', String(b.dataset.a === String(s.amt))); });
    $('orText').textContent = g ? 'Or switch to:' : 'Or pick something else:';
    each('#bonuses .chip', function (b) { b.setAttribute('aria-pressed', String(b.dataset.b === s.bonus)); });
    $('bonusOwn').hidden = s.bonus !== 'own';
    $('seeDeal').textContent = dealText() || 'Your own deal';
    $('seeTerms').textContent = terms().join(' · '); $('seePlus').textContent = plus();
  }

  function open() {
    draw();
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
    dlg.querySelector('.deal-in').scrollTop = 0;
    try { window.fbq && fbq('trackCustom', 'DealBuilderOpened'); } catch (e) {}
  }
  function close() { if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); openBtn.focus({ preventScroll: true }); }

  openBtn.addEventListener('click', open);
  $('dealClose').addEventListener('click', close);
  dlg.addEventListener('click', function (e) { if (e.target === dlg) close(); });

  each('.tile', function (b) {
    b.addEventListener('click', function () {
      s.pick = +b.dataset.i; s.editing = true; $('editText').value = texts[s.pick];
      var row = document.querySelectorAll('.tile')[Math.min(s.pick - s.pick % 2 + 1, T.deals.length - 1)];
      row.parentNode.insertBefore($('editBox'), row.nextSibling); // open the text box right under the tapped row
      draw();
    });
  });
  $('editText').addEventListener('input', function () { texts[s.pick] = this.value; draw(); });
  $('ownBtn').addEventListener('click', function () { s.pick = 'own'; draw(); $('ownText').focus(); });
  each('#limits [data-i]', function (b) { b.addEventListener('click', function () { var i = +b.dataset.i; s.limits[i] = !s.limits[i]; draw(); }); });
  $('validBtn').addEventListener('click', function () { s.valid = !s.valid; draw(); if (s.valid) $('validText').focus(); });
  $('giftBtn').addEventListener('click', function () { s.bonus = s.bonus === 'gift' ? '' : 'gift'; draw(); });
  each('.amt', function (b) { b.addEventListener('click', function () { s.amt = b.dataset.a === 'other' ? 'other' : +b.dataset.a; draw(); if (s.amt === 'other') $('amtText').focus(); }); });
  each('#bonuses .chip', function (b) { b.addEventListener('click', function () { s.bonus = s.bonus === b.dataset.b ? '' : b.dataset.b; draw(); if (s.bonus === 'own') $('bonusText').focus(); }); });
  ['ownText', 'validText', 'amtText', 'bonusText'].forEach(function (id) { $(id).addEventListener('input', draw); });
  dlg.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); e.target.blur(); } });

  $('dealUse').addEventListener('click', function () {
    var d = dealText();
    if (!d) { $('ownNeed').hidden = false; $('ownText').focus(); return; }
    var t = terms();
    $('couponDetails').value = [d].concat(t).map(function (x) { return /[.!?]$/.test(x) ? x : x + '.'; }).join(' ');
    $('bigSpender').value = bonusText() ? bonusText() + ' (spend $' + T.spend + '+)' : '';
    $('cardDeal').textContent = d; $('cardTerms').textContent = t.join(' · '); $('cardPlus').textContent = plus();
    $('cardSees').hidden = false; $('dealNeed').hidden = true;
    card.classList.add('has'); card.classList.remove('missing');
    openBtn.textContent = 'Change my deal';
    $('signupForm').dispatchEvent(new Event('input', { bubbles: true }));
    close();
  });

  // The main form calls this when someone taps "Save my spot" without a deal
  window.bbNeedDeal = function () {
    card.classList.add('missing'); $('dealNeed').hidden = false;
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    openBtn.focus({ preventScroll: true });
  };

  // Switching events keeps the city and whatever they already typed
  var KEEP = ['restaurantName', 'instagram', 'address', 'googlePlaceId', 'googleMapsUrl', 'p_name', 'p_phone', 'p_email', 'p_method', 'bestTime'];
  each('.ev', function (a) {
    a.addEventListener('click', function (e) {
      e.preventDefault();
      if (a.getAttribute('aria-current')) return;
      var o = {}; KEEP.forEach(function (k) { o[k] = $(k).value; });
      try { sessionStorage.setItem('bb_reserve', JSON.stringify(o)); } catch (x) {}
      window.bbSwitching = true;
      var c = $('location').value;
      location.href = a.getAttribute('href') + (c ? '?city=' + encodeURIComponent(c) : '');
    });
  });
  try {
    var o = JSON.parse(sessionStorage.getItem('bb_reserve') || 'null');
    sessionStorage.removeItem('bb_reserve');
    if (o) KEEP.forEach(function (k) { if (o[k]) $(k).value = o[k]; });
  } catch (x) {}
  draw();
})();
</script>
`;
}
