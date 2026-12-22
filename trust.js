// "Why people trust BiteBook" section on the homepage and city pages (Will, Dec 21).
// Only real quotes, in the customer's own words, from people who said yes to being quoted. Add new ones to QUOTES.
//   <section class="bb-trust" data-trust="denver"></section>   (leave the city empty for the homepage)
(function () {
  var QUOTES = [
    // Texted Dec 8, 2026; said yes to first-name use on the website the same day
    { text: 'We had a great time trying places we would have never been to before! … Copper Bull had the best burger we tried, totally off our beaten path but we will be back!',
      name: 'Kyra', city: 'Phoenix', event: 'Burger Blastoff' },
  ];
  // Food photos from restaurants on this month's pass
  var PHOTOS = {
    denver: [['ingas', 'Inga’s Alpine Tavern'], ['krave-it', 'Krave It'], ['peckish', 'Peckish'], ['the-barn', 'The Barn']],
    nashville: [['broadway-brewhouse', 'Broadway Brewhouse'], ['mccrearys', 'McCreary’s'], ['southern-sides', 'Southern Sides'], ['union-hill', 'Union Hill']],
    phoenix: [['vitos', 'Vito’s'], ['blu-burger', 'Blu Burger Grille'], ['414-pub', '414 Pub'], ['zzeeks', 'ZZeeks']]
  };
  var NAMES = { denver: 'Denver', nashville: 'Nashville', phoenix: 'Phoenix' };

  var css = '' +
    '.bb-trust{padding:44px 0 64px}.bb-trust .wrap{max-width:1140px;margin:0 auto;padding:0 24px}' +
    '.bb-trust h2{font-family:"Bricolage Grotesque",sans-serif;font-weight:800;font-size:clamp(1.8rem,4vw,2.7rem);line-height:1;letter-spacing:-.02em;text-align:center;margin:0 0 26px}' +
    '.bb-trust blockquote{max-width:760px;margin:0 auto;border:2.5px solid #1c140f;border-radius:16px;background:#fffaf0;box-shadow:8px 8px 0 #1c140f;padding:26px 24px}' +
    '.bb-trust blockquote p{font-family:"Bricolage Grotesque",sans-serif;font-weight:700;font-size:clamp(1.25rem,3vw,1.6rem);line-height:1.25;letter-spacing:-.01em;margin:0 0 14px}' +
    '.bb-trust cite{font-style:normal;font-family:"Space Mono",monospace;font-size:.8rem;color:#3a2c22}' +
    '.bb-trust .ph{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;margin:40px 0 0;padding:0;list-style:none}' +
    '.bb-trust .ph img{display:block;width:100%;aspect-ratio:1;object-fit:cover;border:2.5px solid #1c140f;border-radius:14px}' +
    '.bb-trust .ph span{display:block;font-weight:600;font-size:.9rem;margin-top:6px}' +
    '.bb-trust .ig{text-align:center;margin:22px 0 0;font-weight:600}.bb-trust .ig a{white-space:nowrap}' +
    '.bb-trust .facts{display:grid;grid-template-columns:repeat(3,1fr);gap:22px;margin:40px 0 0;padding:0;list-style:none}' +
    '.bb-trust .facts li{border-top:3px solid #1c140f;padding-top:14px}' +
    '.bb-trust .facts b{display:block;font-family:"Bricolage Grotesque",sans-serif;font-size:1.2rem;margin-bottom:4px}' +
    '@media(max-width:760px){.bb-trust .ph{grid-template-columns:1fr 1fr}.bb-trust .facts{grid-template-columns:1fr}}';

  function photos(city) {
    var l = city ? PHOTOS[city].map(function (p) { return [city].concat(p); })
      : [['denver'].concat(PHOTOS.denver[1]), ['nashville'].concat(PHOTOS.nashville[0]), ['phoenix'].concat(PHOTOS.phoenix[0]), ['denver'].concat(PHOTOS.denver[2])];
    return '<ul class="ph">' + l.map(function (p) {
      return '<li><img src="/img/wings/' + p[0] + '/' + p[1] + '.jpg" alt="Wings at ' + p[2] + '" loading="lazy"><span>' + p[2] + (city ? '' : ', ' + NAMES[p[0]]) + '</span></li>';
    }).join('') + '</ul>';
  }
  function ig(city) {
    var l = city ? [city] : ['denver', 'nashville', 'phoenix'];
    return '<p class="ig">See more on Instagram: ' + l.map(function (c) {
      return '<a href="https://www.instagram.com/bitebook_' + c + '/" target="_blank" rel="noopener">@bitebook_' + c + '</a>';
    }).join(' · ') + '</p>';
  }
  document.querySelectorAll('[data-trust]').forEach(function (el) {
    var city = el.getAttribute('data-trust');
    el.innerHTML = '<div class="wrap"><h2>Straight from a pass holder</h2>' + QUOTES.map(function (q) {
      return '<blockquote><p>“' + q.text + '”</p><cite>' + q.name + ', ' + q.city + ' · ' + q.event + '</cite></blockquote>';
    }).join('') + photos(city) + ig(city) +
      '<ul class="facts"><li><b>Real local restaurants</b>Every spot signed up and picked its own perk.</li>' +
      '<li><b>Full refund</b>If you’re not happy, we’ll give your money back.</li>' +
      '<li><b>A real person answers</b><a href="mailto:info@getbitebook.com">info@getbitebook.com</a></li></ul></div>';
  });
  var s = document.createElement('style'); s.textContent = css; document.head.appendChild(s);
})();
