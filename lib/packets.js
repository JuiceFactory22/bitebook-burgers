// Staff guides: the email with a restaurant's one-page guide attached (lib/email.js sendRestaurantPacket).
// Two ways in: the admin page (api/admin.js ?action=packets) and the daily job (api/nightly.js ?job=packets).
// Every restaurant gets its guide once per event: ids carry the event, and each send is logged as packet_sent.
import { query, logEvent } from './db.js';
import { EVENTS } from './config.js';
import { loadLineups, restaurantsFor } from './restaurants.js';
import { buildStaffSheet } from './staffsheet.js';
import { sendRestaurantPacket } from './email.js';

export const GUIDE_DAYS_BEFORE = 3; // Sam, Dec 29: enough time to pass it around, not so early that it's forgotten
const AUTO_FROM = '2027-02-01';     // events starting before this were sent by hand; never touch them automatically

// Events whose guides go out on this day (Eastern date): from a few days before the first day through the last day,
// so a restaurant confirmed late still gets its guide the next morning
export function eventsDue(now = new Date()) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(now);
  return Object.values(EVENTS).filter((ev) => {
    if (ev.startDate < AUTO_FROM) return false;
    const from = new Date(Date.parse(`${ev.startDate}T12:00:00Z`) - GUIDE_DAYS_BEFORE * 86400000).toISOString().slice(0, 10);
    return today >= from && today <= ev.endDate;
  });
}

export async function runPackets({ eventId, cities, send = false, limitMs = 45000, via = 'packets' }) {
  await loadLineups(); // the live sheet (Confirmed restaurants, with their contacts), not the old hand-kept list
  // Not caught on purpose: if we can't see what was already sent, send nothing.
  // 120 days: longer than any event plus its days ahead, so nobody gets the same guide twice.
  const sentRows = await query(`SELECT detail FROM events WHERE kind = 'packet_sent' AND at > now() - interval '120 days'`);
  const done = new Set(sentRows.map((x) => { try { const d = typeof x.detail === 'string' ? JSON.parse(x.detail) : x.detail;
    // review copies sent only to our own inbox don't count
    return (d.to || []).some((e) => !/@getbitebook\.com$/i.test(e)) ? d.restaurant : null; } catch { return null; } }));
  const started = Date.now(), out = [];
  for (const c of cities || EVENTS[eventId]?.cities || []) for (const r of restaurantsFor(c, eventId)) {
    const to = [...new Set((r.contacts || []).map((x) => x.email))];
    const row = { city: c, restaurant: r.name, id: r.id, to, guide: `/guide/${r.id}` };
    if (done.has(r.id)) { out.push({ ...row, status: 'already sent' }); continue; }
    if (!to.length) { out.push({ ...row, status: 'no email: send the guide link by text or DM' }); continue; }
    if (!send) { out.push({ ...row, status: 'would send' }); continue; }
    if (Date.now() - started > limitMs) { out.push({ ...row, status: 'not yet (time limit): run again' }); continue; }
    try {
      const pdf = await buildStaffSheet(r, {});
      const sent = await sendRestaurantPacket({ to, contactName: r.contacts[0]?.name || '', restaurant: r, pdf, contact: '' });
      await logEvent('packet_sent', { restaurant: r.id, to, resendId: sent.id, via });
      done.add(r.id);
      out.push({ ...row, status: 'sent' });
    } catch (e) { out.push({ ...row, status: 'FAILED: ' + String(e.message || e).slice(0, 120) }); }
    await new Promise((ok) => setTimeout(ok, 650));
  }
  return out;
}
