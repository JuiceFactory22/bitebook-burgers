// Meta (Facebook/Instagram) Pixel for getbitebook.com.
// Every public page loads this file. It records a PageView, and pages can call
//   bbTrack('ViewContent', { ... })                       -> standard event
//   bbTrack('Purchase', { value: 20, currency: 'USD' }, id) -> event with an ID, so Meta can match it
//                                                             with the same purchase sent from our server
// Set the Pixel ID below (also set META_PIXEL_ID in lib/config.js to the same number).
// Leave it blank and nothing loads.
// Microsoft Clarity session recordings (Will, Dec 4): see how visitors move through the buy and spin pages.
// Only on the live site, so test copies on vercel.app don't mix into the recordings. Clarity hides typed text
// by default, and the Stripe payment form is a separate frame it can't record.
(function () {
  var CLARITY_ID = 'zo3u6wner7';
  if (!CLARITY_ID || !/(^|\.)getbitebook\.com$/.test(location.hostname) || window.clarity) return;
  (function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};
  t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;
  y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window,document,"clarity","script",CLARITY_ID);
})();
(function () {
  var PIXEL_ID = '2728483774150410';
  window.bbTrack = function (name, data, eventId) {
    // Mark the same moments in Clarity (e.g. InitiateCheckout, Purchase) so recordings can be filtered by them
    try { if (window.clarity) window.clarity('event', name); } catch (e) {}
    if (!window.fbq) return;
    if (eventId) window.fbq('track', name, data || {}, { eventID: eventId });
    else window.fbq('track', name, data || {});
  };
  if (!PIXEL_ID || window.fbq) return;
  !function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
  n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
  n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
  t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,
  document,'script','https://connect.facebook.net/en_US/fbevents.js');
  // The spin page changes its web address at each step (/won, /claimed) and reports those page views
  // itself, so the Pixel must not also count address changes on its own.
  window.fbq.disablePushState = true;
  window.fbq('init', PIXEL_ID);
  window.fbq('track', 'PageView');
})();
