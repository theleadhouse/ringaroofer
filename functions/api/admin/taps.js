/**
 * Buyer pings (admin only): every ping we passed to a buyer through a tap, and what the buyer answered.
 *   GET /api/admin/taps?tap=<slug|all>&days=1
 */
import { isAdmin } from "../../_lib/session.js";
import { TAPS, TOKEN_SLUG } from "../../_lib/taps.js";
import { stateOf } from "./zipmap.js";
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
export async function onRequestGet({ request, env }) {
  if (!(await isAdmin(request, env))) return J({ error: "locked" }, 401);
  const db = env.LEADS_DB; if (!db) return J({ error: "no_db" }, 503);
  const u = new URL(request.url), days = Math.min(90, Math.max(1, +u.searchParams.get("days") || 1)), since = Date.now() - days * 86400000, want = u.searchParams.get("tap") || "all";
  let rows = [];
  try { rows = (await db.prepare("SELECT * FROM rtb_out WHERE ts > ?1 ORDER BY ts DESC LIMIT 20000").bind(since).all()).results || []; } catch {}
  for (const r of rows) r.tap = TOKEN_SLUG[r.token] || r.token;
  const taps = Object.entries(TAPS).map(([slug, t]) => {
    const R = rows.filter((r) => r.tap === slug), B = R.filter((r) => r.accepted);
    return { slug, buyer: t.buyer, trade: t.trade, pings: R.length, bids: B.length, avg: B.length ? B.reduce((a, r) => a + r.bid, 0) / B.length : null, last: R[0] ? R[0].ts : null };
  });
  const R = want === "all" ? rows : rows.filter((r) => r.tap === want), B = R.filter((r) => r.accepted);
  const reasons = {}; for (const r of R) { const k = r.accepted ? "bid" : String(r.reason || "no_bid").split(":")[0]; reasons[k] = (reasons[k] || 0) + 1; }
  const ms = R.map((r) => r.ms).sort((a, b) => a - b), bids = B.map((r) => r.bid).sort((a, b) => a - b), durs = B.map((r) => r.min_dur).filter(Boolean).sort((a, b) => a - b);
  const zm = {}; for (const r of R) { const z = zm[r.zip] = zm[r.zip] || { zip: r.zip, state: stateOf(r.zip), pings: 0, bids: 0, best: null, sum: 0 }; z.pings++; if (r.accepted) { z.bids++; z.sum += r.bid; z.best = Math.max(z.best || 0, r.bid); } }
  const zips = Object.values(zm).map((z) => ({ ...z, avg: z.bids ? z.sum / z.bids : null })).sort((a, b) => b.pings - a.pings).slice(0, 500);
  const hours = Array.from({ length: 24 }, () => ({ pings: 0, bids: 0 }));
  for (const r of R) { const h = +new Date(r.ts).toLocaleString("en-US", { timeZone: "America/New_York", hour: "numeric", hour12: false }) % 24; hours[h].pings++; if (r.accepted) hours[h].bids++; }
  const med = (a) => (a.length ? a[Math.floor(a.length / 2)] : null);
  return J({ days, tap: want, taps, summary: { pings: R.length, bids: B.length, bid_rate: R.length ? B.length / R.length : 0, avg_bid: bids.length ? bids.reduce((a, b) => a + b, 0) / bids.length : null, median_bid: med(bids), max_bid: bids.length ? bids[bids.length - 1] : null, median_ms: med(ms), median_dur: med(durs) },
    reasons: Object.entries(reasons).sort((a, b) => b[1] - a[1]), hours, zips,
    latest: R.slice(0, 500).map((r) => ({ ts: r.ts, tap: r.tap, trade: r.trade, zip: r.zip, caller4: r.caller4, accepted: !!r.accepted, bid: r.bid, min_dur: r.min_dur, reason: r.reason, ms: r.ms, status: r.status })) });
}
