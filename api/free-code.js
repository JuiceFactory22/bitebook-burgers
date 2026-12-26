// POST /api/free-code {city, handle, code?}  -> { ok, code, link, event, ends }
// Only the live bitebook-ig-replies project (the Slack reply tool) can call this. See lib/vercel-oidc.js.
import { fromOurProject } from '../lib/vercel-oidc.js';
import { freeCode, Plain } from '../lib/free-code.js';
import { query, logEvent } from '../lib/db.js';

const SLACK_TOOL = 'prj_LcshnlRjLRgkS0JPCVS6V8AejKGk';
const MAX_PER_HOUR = 40; // safety cap

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  if (!(await fromOurProject(req.headers.authorization, SLACK_TOOL))) return res.status(401).json({ ok: false, error: 'not allowed' });
  const b = req.body || {};
  const input = { city: String(b.city || '').toLowerCase(), handle: String(b.handle || ''), code: String(b.code || ''), check: b.check === true };
  try {
    if (!input.check) {
      const n = await query(`SELECT count(*) AS n FROM events WHERE kind = 'slack_free_code' AND at > now() - interval '1 hour'`);
      if (Number(n[0]?.n || 0) >= MAX_PER_HOUR) throw new Plain('too many codes were made in the last hour');
    }
    const r = await freeCode(input);
    if (r.created) await logEvent('slack_free_code', { code: r.code, city: input.city, handle: input.handle });
    return res.json({ ok: true, ...r });
  } catch (e) {
    if (e instanceof Plain) return res.json({ ok: false, error: e.message });
    console.error('free code', e);
    return res.status(500).json({ ok: false, error: 'the website could not make the code' });
  }
}
