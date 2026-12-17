// Reply to a customer from Slack (Will, Dec 16): reply in the thread of a #redemptions post and the reply goes to
// that person exactly as typed, as a text from their city's customer line (GHL), or as an email if we have no phone.
// Works from the Slack app on a phone or a laptop.
//
// How it's wired:
//   - Each #redemptions post ends with "ref XXXXXX" (lib/slack.js slackRedemption). The ref points at the coupon book
//     in the table slack_reply_refs, so no phone number or coupon link is ever shown in Slack.
//   - Slack app "BiteBook Customer Replies": Event Subscriptions -> Request URL
//     https://getbitebook.com/api/shop?op=slack, bot event message.channels; bot scopes channels:history, chat:write,
//     reactions:write; the app is added to #redemptions.
//   - Vercel env: SLACK_REPLY_BOT_TOKEN (xoxb-…), SLACK_REPLY_SIGNING_SECRET, SLACK_REPLY_CHANNELS (channel ids,
//     comma-separated; #redemptions = C0CSGSAMP7Z). Optional SLACK_SENDER_IDS (default Will + Sam).
//
// In the thread:
//   note: ...   stays in Slack (nothing sent)
//   test: ...   does every check and says what would go out, sends nothing
//   anything else -> sent. ✅ on the reply when it went out; a thread message if it didn't, saying why.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { query, logEvent } from './db.js';
import { getPassport } from './passports.js';
import { CITIES, FROM_EMAIL } from './config.js';

const SENDERS = {
  U0CJ5PZ9ANN: { name: 'Will', email: 'will@getbitebook.com' },
  U0CJ63U0BRQ: { name: 'Sam', email: 'sam@getbitebook.com' },
};
const allowedSenders = () => (process.env.SLACK_SENDER_IDS || Object.keys(SENDERS).join(',')).split(',').map((s) => s.trim()).filter(Boolean);
const replyChannels = () => (process.env.SLACK_REPLY_CHANNELS || '').split(',').map((s) => s.trim()).filter(Boolean);
const last4 = (phone) => (phone ? `•••${String(phone).replace(/\D/g, '').slice(-4)}` : 'no phone');
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || 'them';

// ---------------------------------------------------------------- refs (one per coupon book, reused)
let refsReady = false;
async function ensureRefs() {
  if (refsReady) return;
  await query(`CREATE TABLE IF NOT EXISTS slack_reply_refs (ref text PRIMARY KEY, passport_id text UNIQUE NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now())`);
  await query(`CREATE TABLE IF NOT EXISTS slack_reply_events (event_id text PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now())`);
  refsReady = true;
}
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
export async function replyRef(passportId) {
  if (!passportId) return '';
  await ensureRefs();
  const have = (await query('SELECT ref FROM slack_reply_refs WHERE passport_id = $1', [passportId]))[0];
  if (have) return have.ref;
  for (let i = 0; i < 5; i++) {
    const ref = [...randomBytes(6)].map((b) => ALPHABET[b % ALPHABET.length]).join('');
    const row = (await query(`INSERT INTO slack_reply_refs (ref, passport_id) VALUES ($1, $2)
      ON CONFLICT DO NOTHING RETURNING ref`, [ref, passportId]))[0];
    if (row) return row.ref;
    const again = (await query('SELECT ref FROM slack_reply_refs WHERE passport_id = $1', [passportId]))[0];
    if (again) return again.ref;
  }
  return '';
}

// ---------------------------------------------------------------- Slack API
async function slackApi(method, body) {
  const r = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.SLACK_REPLY_BOT_TOKEN}`, 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`Slack ${method}: ${j.error || r.status}`);
  return j;
}
const say = (channel, thread_ts, text) => slackApi('chat.postMessage', { channel, thread_ts, text }).catch((e) => console.error(e));
const react = (channel, timestamp, name) => slackApi('reactions.add', { channel, timestamp, name }).catch(() => {});

// Slack's signature: v0=HMAC(signing secret, "v0:<timestamp>:<raw body>"), at most 5 minutes old
export function verifySlack(raw, headers) {
  const secret = process.env.SLACK_REPLY_SIGNING_SECRET;
  const ts = String(headers['x-slack-request-timestamp'] || '');
  const sig = String(headers['x-slack-signature'] || '');
  if (!secret || !ts || !sig || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const want = `v0=${createHmac('sha256', secret).update(`v0:${ts}:${raw}`).digest('hex')}`;
  return want.length === sig.length && timingSafeEqual(Buffer.from(want), Buffer.from(sig));
}

// What Slack sends is Slack-formatted: turn it back into what was typed
const EMOJI = {
  slightly_smiling_face: '🙂', smile: '😄', smiley: '😃', grinning: '😀', blush: '😊', joy: '😂', wink: '😉', heart_eyes: '😍',
  '+1': '👍', thumbsup: '👍', pray: '🙏', raised_hands: '🙌', clap: '👏', tada: '🎉', fire: '🔥', heart: '❤️', wave: '👋',
  muscle: '💪', ok_hand: '👌', star: '⭐', sparkles: '✨', poultry_leg: '🍗', hamburger: '🍔', pizza: '🍕', beers: '🍻',
  beer: '🍺', 100: '💯', eyes: '👀', grin: '😁', sweat_smile: '😅', rolling_on_the_floor_laughing: '🤣', hugging_face: '🤗',
};
export function plainText(t) {
  return String(t || '')
    .replace(/<mailto:([^|>]+)\|[^>]*>/g, '$1')
    .replace(/<(https?:\/\/[^|>]+)\|([^>]*)>/g, (m, url, label) => (label && !/^https?:/.test(label) && !url.includes(label) ? `${label} (${url})` : url))
    .replace(/<(https?:\/\/[^>]+)>/g, '$1')
    .replace(/<tel:([^|>]+)\|([^>]*)>/g, '$2')
    .replace(/:([a-z0-9_+-]+):/g, (m, k) => EMOJI[k] || m)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .trim();
}

// ---------------------------------------------------------------- the event
// Returns quickly for anything that isn't a team reply in a reply channel. Slack retries after 3 s without an answer;
// retries are ignored (the first delivery is the one that sends) and each event id is handled once.
export async function handleSlackEvent(payload, headers = {}) {
  if (payload.type === 'url_verification') return { challenge: payload.challenge };
  if (payload.type !== 'event_callback') return { ok: true, skipped: 'not_event' };
  if (headers['x-slack-retry-num']) return { ok: true, skipped: 'retry' };
  const e = payload.event || {};
  if (e.type !== 'message' || e.subtype || e.bot_id) return { ok: true, skipped: 'not_message' };
  if (!e.thread_ts || e.thread_ts === e.ts) return { ok: true, skipped: 'not_thread_reply' };
  if (!replyChannels().includes(e.channel)) return { ok: true, skipped: 'not_reply_channel' };
  if (!allowedSenders().includes(e.user)) return { ok: true, skipped: 'not_sender' };

  await ensureRefs();
  const fresh = (await query('INSERT INTO slack_reply_events (event_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING event_id',
    [payload.event_id || `${e.channel}:${e.ts}`]))[0];
  if (!fresh) return { ok: true, skipped: 'duplicate' };

  const typed = plainText(e.text);
  if (/^note:/i.test(typed)) return { ok: true, skipped: 'note' };
  const isTest = /^test:/i.test(typed);
  const message = isTest ? typed.replace(/^test:\s*/i, '') : typed;
  if (!message) return { ok: true, skipped: 'empty' };

  // The post this reply is under -> its ref -> the coupon book
  let parentText = '';
  try {
    const h = await slackApi('conversations.replies', { channel: e.channel, ts: e.thread_ts, limit: 1, inclusive: true });
    parentText = h.messages?.[0]?.text || '';
  } catch (err) {
    await say(e.channel, e.thread_ts, `:warning: Couldn't read the post above (${err.message}). Nothing was sent.`);
    return { ok: false, error: 'parent' };
  }
  const ref = (parentText.match(/\bref ([A-Z2-9]{6})\b/) || [])[1];
  if (!ref) {
    await say(e.channel, e.thread_ts, ":warning: This post has no ref, so I can't tell who it's about (posts from before Dec 17 don't have one). Nothing was sent. Message them in GHL.");
    return { ok: false, error: 'no_ref' };
  }
  const row = (await query('SELECT passport_id FROM slack_reply_refs WHERE ref = $1', [ref]))[0];
  const p = row && await getPassport(row.passport_id);
  if (!p) {
    await say(e.channel, e.thread_ts, `:warning: Couldn't find the coupon book for ref ${ref}. Nothing was sent.`);
    return { ok: false, error: 'no_passport' };
  }

  const sender = SENDERS[e.user] || { name: 'BiteBook', email: 'info@getbitebook.com' };
  const { buyerPhone } = await import('./nurture.js');
  const phone = await buyerPhone(p).catch(() => null);
  const city = CITIES[p.city]?.name || p.city;
  const who = `${firstName(p.name)} (${phone ? last4(phone) : p.email || 'no phone or email'})`;

  if (isTest) {
    const how = phone ? `text ${who} from the ${city} line` : p.email ? `email ${who} (no phone we can text), reply-to ${sender.email}` : null;
    await say(e.channel, e.thread_ts, how
      ? `:test_tube: Would ${how}:\n> ${message.replace(/\n/g, '\n> ')}\nNothing was sent. Reply without \`test:\` to send it.`
      : `:test_tube: ${who}: no phone we can text and no email, so it can't be sent from here.`);
    return { ok: true, test: true };
  }

  let result;
  if (phone) {
    const { sendCustomerSms, lastGhlError } = await import('./ghl.js');
    result = await sendCustomerSms({ cityId: p.city, name: p.name, email: p.email, phone, message, kind: 'slack_reply', ref: p.id });
    if (result === 'sent') { await react(e.channel, e.ts, 'white_check_mark'); }
    else if (result === 'skipped_dnd') await say(e.channel, e.thread_ts, `:no_entry_sign: Not sent: ${firstName(p.name)} replied STOP, so we can't text them.`);
    else await say(e.channel, e.thread_ts, `:warning: Not sent (${result}${lastGhlError('slack_reply') ? `: ${lastGhlError('slack_reply')}` : ''}). Try again, or message them in GHL.`);
  } else if (p.email) {
    result = await sendPlainEmail({ to: p.email, name: p.name, sender, message }).then(() => 'sent').catch((err) => `error: ${err.message}`);
    if (result === 'sent') { await react(e.channel, e.ts, 'white_check_mark'); await say(e.channel, e.thread_ts, `:email: No phone we can text, so it went by email to ${p.email}. Their reply goes to ${sender.email}.`); }
    else await say(e.channel, e.thread_ts, `:warning: Email not sent (${result.slice(0, 200)}).`);
  } else {
    result = 'no_contact';
    await say(e.channel, e.thread_ts, `:warning: ${firstName(p.name)} has no phone we can text and no email. Nothing was sent.`);
  }
  await logEvent('slack_reply', { passport: p.id, city: p.city, by: sender.name, channel: phone ? 'sms' : 'email', result: String(result).slice(0, 120) });
  return { ok: true, result };
}

async function sendPlainEmail({ to, name, sender, message }) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY is not set');
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: FROM_EMAIL.replace(/^BiteBook/, `${sender.name} at BiteBook`), to: [to], reply_to: sender.email,
      subject: `A note from ${sender.name} at BiteBook`,
      text: message,
      html: `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#111">${esc(message).replace(/\n/g, '<br>')}</div>`,
    }),
    signal: AbortSignal.timeout(10000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Resend ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
  return j;
}
