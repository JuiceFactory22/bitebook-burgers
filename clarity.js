// Microsoft Clarity session recordings on their own, for pages that load no Meta pixel.
// The follower page (getbitebook.com/f/<code>) and its thank-you page skip /meta-pixel.js on purpose
// (Will, Dec 4: no Meta pixel there), and Clarity used to ride along in that file. Will (Dec 8): Clarity on
// the follower page too. Same project ID and rules as the copy in /meta-pixel.js: live site only, loads once.
(function () {
  var CLARITY_ID = 'zo3u6wner7';
  if (!CLARITY_ID || !/(^|\.)getbitebook\.com$/.test(location.hostname) || window.clarity) return;
  (function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};
  t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;
  y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window,document,"clarity","script",CLARITY_ID);
})();
