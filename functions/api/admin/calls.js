/**
 * Calls dashboard data (admin only). Source: cs_log, written by the CallScaler -> TrackDrive bridge (functions/api/cs/[vertical]/[step].js).
 *   GET /api/admin/calls?from=YYYY-MM-DD&to=YYYY-MM-DD&vertical=hvac|plumbing|pest|roofing   (US Eastern, default today; no vertical = all trades)
 *   Also returns `trades`: offered / priced / bid / won per trade in the same dates (for the trade tabs), and each trade's pricing rules.
 * "Won" = CallScaler accepted our bid and we handed the call to TrackDrive. Connected/billed results live in TrackDrive (sub_id=csrl) and CallScaler.
 */
import { isAdmin } from "../../_lib/session.js";
import { range } from "../../_lib/range.js";
import { SOURCES, BUYERS } from "../../_lib/callnet.js";
import { V, rulesFor } from "../../_lib/cs_verticals.js";
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const r2 = (v) => Math.round((+v || 0) * 100) / 100;
const num = (v, d) => (v === undefined || v === "" || isNaN(+v) ? d : +v);

export async function onRequestGet({ request, env }) {
  if (!(await isAdmin(request, env))) return J({ error: "locked" }, 401);
  const db = env.LEADS_DB; if (!db) return J({ error: "no_db" }, 503);
  const u = new URL(request.url), R = range(u), v = u.searchParams.get("vertical") || "";
  const vv = V[v] ? v : "";
  const trades = Object.keys(V).map((k) => ({ ...rulesFor(env, k), pings: 0, priced: 0, bids: 0, won: 0, last: null }));
  const rules = vv ? rulesFor(env, vv) : null;
  let rows = [];
  try {
    rows = (await db.prepare(`SELECT ts, vertical, step, caller, zip, accepted, reason, payout, bid, buyer, ping_id, ms, extra FROM cs_log WHERE ts >= ?1 AND ts < ?2 ${vv ? "AND vertical = ?3" : ""} ORDER BY ts DESC LIMIT 20000`)
      .bind(...(vv ? [R.since, R.until, vv] : [R.since, R.until])).all()).results || [];
  } catch { rows = []; }
  try {
    const tc = (await db.prepare(`SELECT vertical, step, COUNT(*) n, SUM(accepted) a, SUM(payout IS NOT NULL) p, MAX(ts) last FROM cs_log WHERE ts >= ?1 AND ts < ?2 AND step IN ('ping','accept') GROUP BY vertical, step`).bind(R.since, R.until).all()).results || [];
    for (const r of tc) { const t = trades.find((x) => x.trade === r.vertical); if (!t) continue;
      if (r.step === "ping") { t.pings = r.n; t.bids = r.a || 0; t.priced = r.p || 0; t.last = r.last; } else t.won = r.a || 0; }
  } catch {}
  const pings = rows.filter((r) => r.step === "ping"), accepts = rows.filter((r) => r.step === "accept");
  const byPing = Object.fromEntries(pings.filter((r) => r.ping_id).map((r) => [r.ping_id, r]));
  const won = accepts.filter((a) => a.accepted).map((a) => { const p = byPing[a.ping_id] || {}; return { ...a, payout: p.payout, bid: p.bid, buyer: p.buyer }; });
  const bids = pings.filter((r) => r.accepted);
  const sum = (a, k) => a.reduce((s, r) => s + (+r[k] || 0), 0);
  // why we passed
  const reasons = {}; for (const r of pings) { const k = r.accepted ? "bid" : r.reason || "other"; reasons[k] = (reasons[k] || 0) + 1; }
  // TrackDrive "no buyer" detail (e.g. duplicate_ping)
  // (the stored TrackDrive reply is cut at 400 characters, so read its status with a pattern rather than JSON.parse)
  const tdOf = (r) => { try { const e = JSON.parse(r.extra || "{}"); const m = /"status":"([a-z_]+)"/.exec(e.resp || ""); return m ? m[1] : ""; } catch { return ""; } };
  const tdWhy = {}; for (const r of pings) if (r.reason === "no_buyer" || r.reason === "shared:no_buyer") { const st = tdOf(r) || "no buyers returned"; tdWhy[st] = (tdWhy[st] || 0) + 1; }
  // time series: by hour (one day) or by day (ET)
  const off = R.off * 60000, key = (ts) => R.single ? new Date(ts + off).getUTCHours() : new Date(ts + off).toISOString().slice(0, 10);
  const series = {};
  for (const r of pings) { const k = key(r.ts), s = series[k] || (series[k] = { k, pings: 0, bids: 0, won: 0, priced: 0 }); s.pings++; if (r.accepted) s.bids++; if (r.payout != null) s.priced++; }
  for (const r of won) { const k = key(r.ts), s = series[k] || (series[k] = { k, pings: 0, bids: 0, won: 0, priced: 0 }); s.won++; }
  if (R.single) for (let h = 0; h < 24; h++) series[h] = series[h] || { k: h, pings: 0, bids: 0, won: 0, priced: 0 };
  // payout bands from buyers (live TrackDrive prices)
  const bands = [[0, 40], [40, 60], [60, 80], [80, 100], [100, 150], [150, 1e9]].map(([a, b]) => ({ band: b > 1e8 ? `$${a}+` : `$${a}–${b}`, n: pings.filter((r) => r.payout != null && r.payout >= a && r.payout < b).length }));
  // top ZIPs offered + where buyers paid
  const zc = {}; for (const r of pings) { const z = zc[r.zip] || (zc[r.zip] = { zip: r.zip, pings: 0, priced: 0, best: 0, bids: 0 }); z.pings++; if (r.payout != null) { z.priced++; z.best = Math.max(z.best, r.payout); } if (r.accepted) z.bids++; }
  const zips = Object.values(zc).sort((a, b) => b.best - a.best || b.pings - a.pings).slice(0, 25);
  const span = pings.length > 1 ? (pings[0].ts - pings[pings.length - 1].ts) / 60000 : 0;
  const totals = { pings: pings.length, priced: pings.filter((r) => r.payout != null).length, bids: bids.length, won: won.length,
    spend: r2(sum(won, "bid")), revenue: r2(sum(won, "payout")), margin: r2(sum(won, "payout") - sum(won, "bid")),
    avg_bid: bids.length ? r2(sum(bids, "bid") / bids.length) : 0, avg_payout_seen: pings.some((r) => r.payout != null) ? r2(sum(pings.filter((r) => r.payout != null), "payout") / pings.filter((r) => r.payout != null).length) : 0,
    per_min: span > 1 ? r2(pings.length / span) : pings.length, avg_ms: pings.length ? Math.round(sum(pings, "ms") / pings.length) : 0, last: pings[0] ? pings[0].ts : null };
    const refOf = (r) => { try { return String(JSON.parse(r.extra || "{}").ref || "").slice(0, 60); } catch { return ""; } };
  const latest = rows.filter((r) => r.step !== "in").slice(0, 500).map((r) => ({ ref: refOf(r), ts: r.ts, vertical: r.vertical, step: r.step, zip: r.zip, caller: String(r.caller || "").slice(-4), accepted: r.accepted, reason: r.reason, td: r.reason === "no_buyer" ? tdOf(r) : "", payout: r.payout, bid: r.bid, ms: r.ms }));
  return J({ from: R.from, to: R.to, single: R.single, vertical: vv, trades, rules: rules || rulesFor(env, "hvac"), network: { sources: SOURCES, buyers: BUYERS }, totals, reasons, tdWhy, series: Object.values(series).sort((a, b) => (a.k > b.k ? 1 : -1)), bands, zips,
    won: won.slice(0, 100).map((r) => ({ ts: r.ts, zip: r.zip, caller: String(r.caller || "").slice(-4), payout: r.payout, bid: r.bid, buyer: r.buyer })), latest });
}
