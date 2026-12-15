// Customer messages that need a person (Sam, Dec 2): Slack alerts for
//  1) comments on our Instagram / Facebook posts (GHL "comment on a post" workflows -> /api/shop?op=comment), and
//  2) a silent check (weekday business hours) that posts any customer message still unanswered after
//     4 business hours (9am-5pm Eastern, Mon-Fri). Nothing posts when everything has been answered.
// Customers only: restaurants (anyone on a GHL pipeline other than Buyers, or tagged as a restaurant) and the
// team are skipped; Will handles restaurants. Texts count only when they came to the city's customer line.
import { query, logEvent } from './db.js';
import { CITIES } from './config.js';
import { inboundConversations, isRestaurantContact, conversationMessages, CUSTOMER_LINES } from './ghl.js';
import { post } from './slack.js';

const channel = () => (process.env.SLACK_REPLIES_WEBHOOK ? 'SLACK_REPLIES_WEBHOOK' : 'SLACK_LEADS_WEBHOOK');
const cityName = (id) => CITIES[id]?.name?.split(/[·,]/)[0].trim() || id;
const contactLink = (loc, contactId) => `https://app.gohighlevel.com/v2/location/${loc}/contacts/detail/${contactId}`;
const quote = (t) => `> ${String(t || '(no text)').slice(0, 400).replace(/\n+/g, '\n> ')}`;
// iPhone/Android reactions ("Liked “…”", "Removed 👍 from “…”") and STOP aren't messages anyone needs to answer
export const isReaction = (t) => /^\s*(liked|loved|laughed at|emphasized|disliked|questioned|removed|reacted)\b.*[“"]/i.test(String(t || ''));
const isStop = (t) => /^\s*(stop|stopall|unsubscribe|cancel|end|quit)\s*[.!]*\s*$/i.test(String(t || ''));
const RESTAURANT_TAGS = /restaurant|needs human|team|internal/i;
const TYPES = { TYPE_SMS: 'Text', TYPE_INSTAGRAM: 'Instagram DM', TYPE_FACEBOOK: 'Facebook message', TYPE_INSTAGRAM_COMMENT: 'Instagram comment', TYPE_FACEBOOK_COMMENT: 'Facebook comment', TYPE_WEBCHAT: 'Website chat', TYPE_LIVE_CHAT: 'Website chat' };

// ---------------------------------------------------------------- 1) comments on our posts
// GHL's comment triggers don't offer the comment as a merge field; it comes somewhere in the webhook data.
// Look for a string under a key that mentions comment/text/message (e.g. comment.message, comment_text).
export function findCommentText(b, depth = 0) {
  if (!b || typeof b !== 'object' || depth > 4) return '';
  const pref = ['comment_text', 'commentText', 'comment_message', 'message', 'text', 'body', 'comment'];
  for (const k of pref) if (typeof b[k] === 'string' && b[k].trim() && /comment|message|text|body/i.test(k)) {
    if (depth > 0 || /comment/i.test(k)) return b[k].trim();
  }
  for (const [k, v] of Object.entries(b)) {
    if (v && typeof v === 'object' && /comment|trigger|social|instagram|facebook|post|event|data/i.test(k)) {
      const t = findCommentText(v, depth + 1);
      if (t) return t;
    }
  }
  return '';
}
// Field names (and short values) GHL sent, for the one-time check of where the comment text lives
export function payloadShape(b, prefix = '', out = [], depth = 0) {
  if (!b || typeof b !== 'object' || depth > 3) return out;
  for (const [k, v] of Object.entries(b)) {
    if (/phone|email|address|token|secret/i.test(k)) continue;
    if (v && typeof v === 'object') payloadShape(v, `${prefix}${k}.`, out, depth + 1);
    else out.push(`${prefix}${k}=${String(v).slice(0, 40)}`);
  }
  return out;
}
export async function handleComment({ cityId, platform, body, name, contactId, postUrl, keys = [] }) {
  if (!CITIES[cityId]) return 'skipped_city';
  if (contactId && await isRestaurantContact(cityId, contactId)) return 'skipped_restaurant';
  const { GHL_LOCATIONS, latestCommentForContact } = await import('./ghl.js');
  // The webhook has no comment text: read it from the comment GHL saved on the contact's conversation
  if (!String(body || '').trim() && contactId) {
    const found = await latestCommentForContact(cityId, contactId).catch(() => null);
    if (found) {
      body = found.body;
      postUrl = postUrl || found.postUrl;
      platform = platform || found.platform;
    }
  }
  const where = /face/i.test(platform) ? 'Facebook' : 'Instagram';
  const link = contactId && GHL_LOCATIONS[cityId] ? `\n<${contactLink(GHL_LOCATIONS[cityId], contactId)}|Open in GHL →>` : '';
  const onPost = postUrl ? ` on <${postUrl}|this post>` : '';
  // GHL never sends the comment text, so no #site-alerts message for it (Sam, Dec 4): the comment still posts
  // to #customer-replies with an "Open in GHL" link.
  const where2 = platform ? `${where} comment` : 'Comment';
  const text = String(body || '').trim() ? quote(body) : '> (GHL didn\'t include the comment text; open it in GHL)';
  await post(channel(), `:speech_balloon: *${cityName(cityId)}* · ${where2}${onPost} from ${name || 'someone'}:\n${text}${link}`);
  return 'posted';
}

// ---------------------------------------------------------------- 2) unanswered check
const isKnownCustomer = (c, buyersPipelineId) => (c.opportunities || []).some((o) => o.pipelineId === buyersPipelineId)
  || (c.tags || []).some((t) => /^(lead|buyer)\b|bought|free coupon|text opt-in/i.test(t));
async function weStartedIt(cityId, conversationId) {
  const all = await conversationMessages(cityId, conversationId).catch(() => null);
  // Real messages only (GHL also logs pipeline/contact activity as "outbound" entries)
  const msgs = (all || []).filter((m) => /TYPE_(INSTAGRAM|FACEBOOK|SMS)/.test(String(m.messageType || '')) && !/COMMENT/.test(String(m.messageType)));
  if (!msgs.length) return true; // can't tell: leave it out rather than post a restaurant
  const oldest = [...msgs].sort((a, b) => new Date(a.dateAdded) - new Date(b.dateAdded))[0];
  if (oldest?.direction === 'outbound') return true;
  // Our outreach wording anywhere in the thread also marks a restaurant
  return msgs.some((m) => m.direction === 'outbound' && /repost|highlighting|feature your|wing month|sign.?up|roundup|from bitebook here|spot saved/i.test(String(m.body || '')));
}
// Business minutes (9am-5pm Eastern, Mon-Fri) between two times
const ET = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hour12: false });
export function businessMinutes(fromMs, toMs) {
  let mins = 0;
  for (let t = fromMs; t < toMs; t += 5 * 60000) {
    const parts = Object.fromEntries(ET.formatToParts(new Date(t)).map((p) => [p.type, p.value]));
    if (parts.weekday === 'Sat' || parts.weekday === 'Sun') continue;
    const h = Number(parts.hour) % 24;
    if (h >= 9 && h < 17) mins += Math.min(5, (toMs - t) / 60000);
  }
  return mins;
}

export async function checkUnanswered({ hours = 4, maxAgeDays = 14, dryRun = false } = {}) {
  await query(`CREATE TABLE IF NOT EXISTS inbox_alerts (conversation_id text NOT NULL, last_message_at bigint NOT NULL,
    at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (conversation_id, last_message_at))`);
  const now = Date.now();
  const found = [];
  for (const cityId of Object.keys(CITIES)) {
    const res = await inboundConversations(cityId).catch((e) => { logEvent('inbox_check_failed', { city: cityId, error: String(e.message || e).slice(0, 200) }); return null; });
    if (!res) continue;
    for (const c of res.conversations) {
      const at = Number(c.lastMessageDate || 0);
      if (!at || now - at > maxAgeDays * 86400000) continue;
      if (!TYPES[c.lastMessageType]) continue; // emails, calls, activity entries
      if (isReaction(c.lastMessageBody) || isStop(c.lastMessageBody)) continue;
      if ((c.tags || []).some((t) => RESTAURANT_TAGS.test(t))) continue;
      if ((c.opportunities || []).some((o) => o.pipelineId && o.pipelineId !== res.buyersPipelineId)) continue; // a restaurant
      if (c.lastMessageType === 'TYPE_SMS') {
        const to = String(c.lastChannelAccount?.[0]?.value || '').replace(/\D/g, '').slice(-10);
        const line = String(CUSTOMER_LINES[cityId] || '').replace(/\D/g, '').slice(-10);
        if (to && line && to !== line) continue; // texted a restaurant line
      }
      if (businessMinutes(at, now) < hours * 60) continue;
      // Instagram/Facebook DMs: most are restaurants answering our outreach, often before they're tagged or on a
      // pipeline. Known customers (Buyers pipeline, lead/buyer tags) always count; anyone else only if they
      // messaged us first (restaurant outreach always starts with our message).
      if (/INSTAGRAM|FACEBOOK/.test(c.lastMessageType) && !isKnownCustomer(c, res.buyersPipelineId)) {
        if (await weStartedIt(cityId, c.id)) continue;
      }
      found.push({ cityId, loc: res.loc, c, at });
    }
  }
  // Each message is posted once (a new message from the same person counts as new)
  const fresh = [];
  for (const f of found) {
    const seen = await query('SELECT 1 FROM inbox_alerts WHERE conversation_id = $1 AND last_message_at = $2', [f.c.id, f.at]);
    if (!seen.length) fresh.push(f);
  }
  if (!fresh.length || dryRun) return { found: found.length, posted: 0, fresh: fresh.map((f) => ({ city: f.cityId, name: f.c.fullName || f.c.contactName, type: f.c.lastMessageType, body: String(f.c.lastMessageBody || '').slice(0, 80) })) };
  const lines = fresh.slice(0, 15).map((f) => {
    const hrs = Math.floor(businessMinutes(f.at, now) / 60);
    return `• *${cityName(f.cityId)}* · ${TYPES[f.c.lastMessageType]} from ${f.c.fullName || f.c.contactName || 'someone'} · waiting ${hrs}+ business hrs · <${contactLink(f.loc, f.c.contactId)}|Open in GHL>\n${quote(f.c.lastMessageBody)}`;
  });
  const more = fresh.length > 15 ? `\n…and ${fresh.length - 15} more in GHL Conversations.` : '';
  const r = await post(channel(), `:hourglass: *${fresh.length} customer message${fresh.length > 1 ? 's' : ''} still unanswered* (4+ business hours):\n${lines.join('\n')}${more}`);
  if (r === 'sent') for (const f of fresh) await query('INSERT INTO inbox_alerts (conversation_id, last_message_at) VALUES ($1, $2) ON CONFLICT DO NOTHING', [f.c.id, f.at]);
  return { found: found.length, posted: fresh.length, slack: r };
}
