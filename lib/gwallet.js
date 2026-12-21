// Google Wallet passes for coupons (Dec 21, 2026; setup notes in the project doc website/WALLET-PASSES.md).
//
// No key file: the getbitebook.com Google Workspace blocks service-account keys, so the live site proves who it is
// with Vercel's OIDC token (Workload Identity Federation), swaps it for a Google token at STS, and asks Google's
// IAM Credentials API to sign the "Save to Google Wallet" JWT as our service account. Only the production deployment
// of bitebook-burgers is trusted (the pool's condition), so preview deployments can't sign.
//
// The pass's QR code is the same /r/<token> link as the coupon's QR, so restaurants redeem it exactly as now
// (scan -> SLIDE TO REDEEM). The link is signed when someone taps the button, so it never expires on them.

import { SITE_URL } from './config.js';

export const GW = {
  issuerId: '3388000000023269642',
  serviceAccount: 'bitebook-wallet-site@bitebook-wallet.iam.gserviceaccount.com',
  audience: '//iam.googleapis.com/projects/923063348740/locations/global/workloadIdentityPools/vercel/providers/vercel',
  classSuffix: 'bitebook_coupon_v1',
};
const WWW = SITE_URL.replace('://getbitebook.com', '://www.getbitebook.com');

let cached = { token: '', until: 0 };
async function googleToken(oidc) {
  if (cached.token && Date.now() < cached.until) return cached.token;
  if (!oidc) throw new Error('no Vercel OIDC token (only the production site can sign wallet passes)');
  const r = await fetch('https://sts.googleapis.com/v1/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grantType: 'urn:ietf:params:oauth:grant-type:token-exchange',
      audience: GW.audience,
      scope: 'https://www.googleapis.com/auth/cloud-platform',
      requestedTokenType: 'urn:ietf:params:oauth:token-type:access_token',
      subjectToken: oidc,
      subjectTokenType: 'urn:ietf:params:oauth:token-type:jwt',
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`STS ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
  cached = { token: j.access_token, until: Date.now() + Math.max(60, (j.expires_in || 3600) - 300) * 1000 };
  return cached.token;
}

async function signJwt(claims, oidc) {
  const token = await googleToken(oidc);
  const r = await fetch(`https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(GW.serviceAccount)}:signJwt`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ payload: JSON.stringify(claims) }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.signedJwt) {
    if (r.status === 401) cached = { token: '', until: 0 };
    throw new Error(`signJwt ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
  }
  return j.signedJwt;
}

const t = (value) => ({ defaultValue: { language: 'en-US', value: String(value || '').slice(0, 200) } });

// One pass per coupon: object id = issuer + passport id (stable, so saving twice shows the same pass)
export function couponPass({ passport, token, restaurant, ev, start, end }) {
  const classId = `${GW.issuerId}.${GW.classSuffix}`;
  const redeem = `${SITE_URL}/r/${token}`;
  const deal = restaurant.short || restaurant.deal || '';
  const where = restaurant.address || '';
  const object = {
    id: `${GW.issuerId}.c_${passport.id}`,
    classId,
    state: 'ACTIVE',
    cardTitle: t('BiteBook'),
    header: t(restaurant.name),
    subheader: t(`${ev.name} coupon`),
    hexBackgroundColor: '#127e73',
    logo: { sourceUri: { uri: `${WWW}/brand/icon-512.png` }, contentDescription: t('BiteBook') },
    barcode: { type: 'QR_CODE', value: redeem, alternateText: 'Show at the counter' },
    textModulesData: [
      { id: 'deal', header: 'Your deal', body: deal },
      { id: 'dates', header: 'Dates', body: ev.datesLabel || '' },
      ...(where ? [{ id: 'where', header: 'Where', body: where }] : []),
      { id: 'how', header: 'How to use it', body: 'Dine-in. Show this at the counter and staff scan the code.' },
    ],
    linksModuleData: { uris: [{ id: 'coupon', uri: redeem, description: 'Open my coupon' }] },
    // Google's reminder shortly before the coupon expires (backs up the card's "reminder before it runs out")
    notifications: { expiryNotification: { enableNotification: true } },
    ...(start && end ? { validTimeInterval: { start: { date: new Date(start).toISOString() }, end: { date: new Date(end).toISOString() } } } : {}),
  };
  return { classes: [{ id: classId }], objects: [object] };
}

// Signed "Save to Google Wallet" link for one coupon pass
export async function saveLink(pass, oidc) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: GW.serviceAccount, aud: 'google', typ: 'savetowallet', iat: now, exp: now + 3600,
    origins: [SITE_URL, WWW],
    payload: { genericClasses: pass.classes, genericObjects: pass.objects },
  };
  return `https://pay.google.com/gp/v/save/${await signJwt(claims, oidc)}`;
}
