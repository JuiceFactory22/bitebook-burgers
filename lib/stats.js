// Follow-up message numbers for the "BiteBook Message Stats" Google Sheet (Sam, Dec 4), which feeds the
// Wing Month dashboard. Counts only (no names, phones or emails): one row per day (Eastern), city and message.
// Sent to the Sheet after the noon follow-up run and every night; each send replaces the whole table, so the
// Sheet always matches the website. The Sheet's receiving script ("BiteBook Message Stats receiver", Sam's
// Google account) only accepts this format and only writes to that one Sheet.
import { query, logEvent } from './db.js';

const SHEET_URL = 'https://script.google.com/macros/s/AKfycbwe4YVu6eiumFqqESs4Py5OV4YhfSCMGt0BZZPrgTJOfcPx3FxUK2rYi4HuI4fNofYwoA/exec';
const NAMES = {
  leads: 'New spin winners', cpn: 'Coupon text', em1: 'Email 1', sms1: 'Text 1', list: 'Text 1 reply',
  em2: 'Email 2', sms2: 'Text 2', em_more: 'More-spots email', sms_more: 'More-spots text', email_all: 'All emails',
};
const ORDER = Object.keys(NAMES);
export const COLUMNS = ['Date', 'City', 'Message', 'Channel', 'New leads', 'Sent', 'Failed', 'Skipped', 'STOPs', 'Unsubscribes', 'Sales', 'Books', 'Revenue'];
const ET = "AT TIME ZONE 'America/New_York'";

export async function messageStats() {
  const rows = new Map();
  const row = (d, city, step, channel) => {
    const k = `${d}|${city}|${step}`;
    if (!rows.has(k)) rows.set(k, { d, city, step, channel, leads: 0, sent: 0, failed: 0, skipped: 0, stops: 0, unsubs: 0, sales: 0, books: 0, revenue: 0 });
    return rows.get(k);
  };
  const n = (v) => Number(v || 0);
  const safe = (p) => p.catch(() => []); // a table that doesn't exist yet just has no rows

  for (const r of await safe(query(`SELECT to_char(created_at ${ET}, 'YYYY-MM-DD') AS d, city, count(*) AS c
      FROM passports WHERE source = 'free' AND COALESCE(is_test, 0) = 0 GROUP BY 1, 2`))) {
    row(r.d, r.city, 'leads', '').leads += n(r.c);
  }
  for (const r of await safe(query(`SELECT to_char(n.sent_at ${ET}, 'YYYY-MM-DD') AS d, p.city, n.step, n.channel,
        count(*) FILTER (WHERE n.result IN ('sent', 'ok')) AS sent,
        count(*) FILTER (WHERE n.result LIKE 'error%') AS failed,
        count(*) FILTER (WHERE n.result LIKE 'skipped%') AS skipped
      FROM nurture_sends n JOIN passports p ON p.id = n.passport_id
      WHERE COALESCE(p.is_test, 0) = 0 GROUP BY 1, 2, 3, 4`))) {
    const x = row(r.d, r.city, r.step, r.channel === 'email' ? 'Email' : 'Text');
    x.sent += n(r.sent); x.failed += n(r.failed); x.skipped += n(r.skipped);
  }
  for (const r of await safe(query(`SELECT to_char(s.at ${ET}, 'YYYY-MM-DD') AS d, p.city, COALESCE(s.step, 'cpn') AS step, count(*) AS c
      FROM sms_stops s JOIN passports p ON p.id = s.passport_id GROUP BY 1, 2, 3`))) {
    row(r.d, r.city, r.step, 'Text').stops += n(r.c);
  }
  for (const r of await safe(query(`SELECT to_char(o.at ${ET}, 'YYYY-MM-DD') AS d,
        (SELECT p.city FROM passports p WHERE lower(p.email) = lower(o.email) ORDER BY p.created_at DESC LIMIT 1) AS city, count(*) AS c
      FROM email_optouts o GROUP BY 1, 2`))) {
    row(r.d, r.city || 'unknown', 'email_all', 'Email').unsubs += n(r.c);
  }
  for (const r of await safe(query(`SELECT to_char(completed_at ${ET}, 'YYYY-MM-DD') AS d, city, substring(source from 9) AS step,
        count(*) AS c, COALESCE(sum(quantity), 0) AS books, COALESCE(sum(amount_cents), 0) AS cents
      FROM checkouts WHERE status = 'paid' AND COALESCE(is_test, 0) = 0 AND source LIKE 'nurture-%' AND completed_at IS NOT NULL
      GROUP BY 1, 2, 3`))) {
    const x = row(r.d, r.city, r.step, /^em/.test(r.step) ? 'Email' : 'Text');
    x.sales += n(r.c); x.books += n(r.books); x.revenue += n(r.cents) / 100;
  }
  const cityName = (c) => (c ? c.charAt(0).toUpperCase() + c.slice(1) : '');
  return [...rows.values()]
    .sort((a, b) => a.d.localeCompare(b.d) || a.city.localeCompare(b.city) || ORDER.indexOf(a.step) - ORDER.indexOf(b.step))
    .map((x) => [x.d, cityName(x.city), NAMES[x.step] || x.step, x.channel || (/^em/.test(x.step) ? 'Email' : x.step === 'leads' ? '' : 'Text'),
      x.leads, x.sent, x.failed, x.skipped, x.stops, x.unsubs, x.sales, x.books, Math.round(x.revenue * 100) / 100]);
}

export async function pushStatsToSheet() {
  try {
    const rows = await messageStats();
    const res = await fetch(SHEET_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'follow',
      body: JSON.stringify({ source: 'getbitebook.com', columns: COLUMNS, rows }),
    });
    const text = (await res.text().catch(() => '')).slice(0, 100);
    if (!res.ok || !/ok/.test(text)) throw new Error(`Sheet answered ${res.status}: ${text}`);
    return { rows: rows.length, sheet: 'ok' };
  } catch (e) {
    await logEvent('stats_sheet_failed', { error: String(e.message || e).slice(0, 300) });
    return { error: String(e.message || e) };
  }
}
