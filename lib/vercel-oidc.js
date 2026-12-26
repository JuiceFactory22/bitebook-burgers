// Lets one of our own Vercel projects call this site without a shared password (Dec 26, 2026).
// Vercel gives every running function a short-lived signed ID ("I am project X, in production").
// We check the signature against Vercel's public keys, then check which project it names.
import { createPublicKey, verify } from 'node:crypto';

const TEAM = 'willgills-projects';
const TEAM_ID = 'team_LUnf9aqyYRnQdkoROWJbxJs7';
// Vercel uses one of these two addresses, depending on a project setting. Nothing else is ever fetched.
const KEYS_URL = {
  [`https://oidc.vercel.com/${TEAM}`]: `https://oidc.vercel.com/${TEAM}/.well-known/jwks`,
  'https://oidc.vercel.com': 'https://oidc.vercel.com/.well-known/jwks',
};
const cache = new Map(); // issuer -> { at, keys }

async function keysFor(iss, fresh) {
  const hit = cache.get(iss);
  if (hit && !fresh && Date.now() - hit.at < 3600e3) return hit.keys;
  const r = await fetch(KEYS_URL[iss]);
  if (!r.ok) throw new Error(`could not read Vercel's keys (${r.status})`);
  const keys = (await r.json()).keys || [];
  cache.set(iss, { at: Date.now(), keys });
  return keys;
}

const part = (s) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

// True only for a valid, unexpired token from the given project's live (production) deployment.
export async function fromOurProject(authorization, projectId) {
  try {
    const token = String(authorization || '').replace(/^Bearer\s+/i, '');
    const bits = token.split('.');
    if (bits.length !== 3 || token.length > 8000) return false;
    const [h, c] = [part(bits[0]), part(bits[1])];
    if (h.alg !== 'RS256' || !h.kid || !Object.hasOwn(KEYS_URL, c.iss)) return false;
    const now = Date.now() / 1000;
    if (!(c.exp > now) || (c.nbf && c.nbf > now + 60)) return false;
    if (c.aud !== `https://vercel.com/${TEAM}` || c.owner_id !== TEAM_ID) return false;
    if (c.project_id !== projectId || c.environment !== 'production') return false;
    const find = (ks) => ks.find((k) => k.kid === h.kid);
    const jwk = find(await keysFor(c.iss)) || find(await keysFor(c.iss, true));
    if (!jwk) return false;
    return verify('RSA-SHA256', Buffer.from(`${bits[0]}.${bits[1]}`), createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(bits[2], 'base64url'));
  } catch (e) { console.error('oidc check failed', e.message); return false; }
}
