/**
 * CallScaler -> TrackDrive bridge (we BUY calls on the CallScaler Marketplace and resell them to our TrackDrive buyers).
 *   POST /api/cs/hvac/ping    CallScaler ping  {caller, zip, ref_id}      -> {accepted, bid, phone_number, request_id}
 *   POST /api/cs/hvac/accept  CallScaler accept {caller, zip, request_id} -> posts to TrackDrive, returns the number to dial
 * Flow: ZIP must be on our list -> TrackDrive RTB ping (live buyer payout) -> bid = payout minus our margin, never under the floor.
 * Calls land on traffic source 1122 tagged sub_id=csrl, so they can be filtered in TrackDrive.
 * Cloudflare settings (Pages -> Settings -> Variables and Secrets):
 *   CS_BRIDGE_KEY   (secret, required) CallScaler sends it as header X-Bridge-Key
 *   CS_MIN_PAYOUT   skip calls whose best buyer pays less (default 55)
 *   CS_MARGIN_PCT   share of the payout we keep (default 0.10 = we bid 90%, lifted to CS_MIN_BID)   CS_MARGIN  never keep less than this (default 5)
 *   CS_MIN_BID      lowest bid (default 50 = CallScaler HVAC minimum)        CS_MAX_BID  highest bid (default 130)
 *   CS_LONG_SHARE   share of payout we bid when the buyer pays only after more than 90 s (default 0.70)
 *   CS_ZIP_FILTER   "1" = only ZIPs on the eLocal top-6,000 list (default off: nationwide)
 *   CS_BUYER_IDS    optional comma list of TrackDrive buyer ids allowed (e.g. only the eLocal buyers)
 *   CS_PAUSED       "1" rejects every ping (instant off switch)
 */
import { HVAC_ZIPS } from "../../../_lib/cs_zips_hvac.js";

const TD = "https://the-lead-house-llc.trackdrive.com/api/v1/inbound_webhooks";
const V = {
  hvac: { endpoint: "check_for_available_hvac_buyers", ts: "1122", sub: "csrl", number: "+18445113573", zips: HVAC_ZIPS },
};
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const e164 = (p) => { const d = String(p || "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, ""); return /^\d{10}$/.test(d) ? "+1" + d : ""; };
const num = (v, d) => (v === undefined || v === "" || isNaN(+v) ? d : +v);

async function body(request) {
  const t = await request.text();
  try { return JSON.parse(t); } catch { return Object.fromEntries(new URLSearchParams(t)); }
}
async function td(path, payload, ms = 6000) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(`${TD}/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), signal: c.signal });
    return { status: r.status, j: await r.json().catch(() => ({})) };
  } catch (e) { return { status: 0, j: { error: String(e) } }; } finally { clearTimeout(t); }
}
let tableReady = false;
async function log(env, kind, row) {
  const db = env.LEADS_DB;
  if (!db) return;
  try {
    if (!tableReady) {
      await db.prepare("CREATE TABLE IF NOT EXISTS cs_log (ts INTEGER, vertical TEXT, step TEXT, caller TEXT, zip TEXT, accepted INTEGER, reason TEXT, payout REAL, bid REAL, buyer TEXT, ping_id TEXT, ms INTEGER, extra TEXT)").run();
      tableReady = true;
    }
    await db.prepare("INSERT INTO cs_log VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)").bind(Date.now(), row.vertical || "", kind, row.caller || "", row.zip || "", row.accepted ? 1 : 0,
      row.reason || "", row.payout ?? null, row.bid ?? null, String(row.buyer ?? ""), row.ping_id || "", row.ms ?? null, JSON.stringify({ ref: row.ref, td: row.td, resp: row.resp })).run();
  } catch {}
}

export async function onRequestPost({ request, env, params, waitUntil }) {
  const cfg = V[params.vertical];
  if (!cfg) return J({ accepted: false, reason: "unknown vertical" }, 404);
  if (!env.CS_BRIDGE_KEY || request.headers.get("X-Bridge-Key") !== env.CS_BRIDGE_KEY) return J({ accepted: false, reason: "unauthorized" }, 401);
  const d = await body(request), caller = e164(d.caller || d.caller_id), zip = String(d.zip || d.zip_code || "").slice(0, 5);
  const t0 = Date.now(), W = (p) => (waitUntil ? waitUntil(p) : p), L = (k, row) => W(log(env, k, { vertical: params.vertical, ...row }));

  if (params.step === "ping") {
    L("in", { caller, zip, ref: d.ref_id });   // arrival marker (survives if the caller hangs up on us)
    // One answer per caller+ZIP: CallScaler can send the same call twice at once (retries / several sources).
    // TrackDrive answers the second copy "duplicate_ping", so the copy waits for the first one's answer instead.
    const db = env.LEADS_DB, key = `${params.vertical}|${caller}|${zip}`;
    let first = true;
    if (db && caller) {
      try {
        await db.prepare("CREATE TABLE IF NOT EXISTS cs_inflight (k TEXT PRIMARY KEY, ts INTEGER, resp TEXT)").run();
        const ins = await db.prepare("INSERT OR IGNORE INTO cs_inflight (k, ts, resp) VALUES (?1, ?2, NULL)").bind(key, t0).run();
        if (!ins.meta.changes) {
          const row = await db.prepare("SELECT ts, resp FROM cs_inflight WHERE k=?1").bind(key).first();
          if (row && t0 - row.ts > 120000) { await db.prepare("UPDATE cs_inflight SET ts=?2, resp=NULL WHERE k=?1").bind(key, t0).run(); }
          else {
            first = false;
            for (let i = 0; i < 24; i++) {
              const r2 = row && row.resp ? row : await db.prepare("SELECT resp FROM cs_inflight WHERE k=?1").bind(key).first();
              if (r2 && r2.resp) { const o = JSON.parse(r2.resp); L("ping", { caller, zip, ref: d.ref_id, accepted: o.accepted, reason: "shared", payout: o._payout, bid: o.bid, ping_id: o.request_id, ms: Date.now() - t0 }); delete o._payout; return J(o); }
              await new Promise((res) => setTimeout(res, 250));
            }
            return J({ accepted: false, bid: 0, reason: "in_flight" });
          }
        }
        if (Math.random() < 0.02) W(db.prepare("DELETE FROM cs_inflight WHERE ts < ?1").bind(t0 - 3600000).run());
      } catch {}
    }
    const keep = async (o, payout) => { if (db && caller) { try { await db.prepare("UPDATE cs_inflight SET resp=?2 WHERE k=?1").bind(key, JSON.stringify({ ...o, _payout: payout ?? null })).run(); } catch {} } return J(o); };
    const no = (reason, extra = {}) => { L("ping", { caller, zip, ref: d.ref_id, accepted: false, reason, ms: Date.now() - t0, ...extra }); return keep({ accepted: false, bid: 0, reason }, extra.payout); };
    if (env.CS_PAUSED === "1") return no("paused");
    if (!caller) return no("missing_caller");
    if (!/^\d{5}$/.test(zip)) return no("missing_zip");
    if (env.CS_ZIP_FILTER === "1" && cfg.zips && !cfg.zips.has(zip)) return no("zip_not_on_list");   // off by default: nationwide, buyers decide
    const r = await td(`ping/${cfg.endpoint}`, { traffic_source_id: cfg.ts, caller_id: caller, zip, trackdrive_number: cfg.number, sub_id: cfg.sub });
    const allow = (env.CS_BUYER_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);
    const buyers = (r.j.buyers || []).filter((b) => b.ping_id && +b.offer_conversion_payout > 0 && (!allow.length || allow.includes(String(b.id))));
    if (!buyers.length) return no(r.status === 200 ? "no_buyer" : "trackdrive_error", { td: r.status, resp: JSON.stringify(r.j).slice(0, 400) });
    const best = buyers.sort((a, b) => b.offer_conversion_payout - a.offer_conversion_payout)[0], payout = +best.offer_conversion_payout;
    // CallScaler bills us at 90 s. A buyer that only pays after longer (eLocal: 130 s) is worth less to us: bid a smaller share.
    const long = +best.current_conversion_duration > 90;
    if (payout < num(env.CS_MIN_PAYOUT, 55)) return no("payout_under_min", { payout });
    // bid 70% of the payout, lifted to CallScaler's $50 minimum, capped at $100; always keep at least CS_MARGIN ($10)
    const bid = Math.min(num(env.CS_MAX_BID, 130), Math.max(num(env.CS_MIN_BID, 50), Math.floor(payout * (long ? num(env.CS_LONG_SHARE, 0.70) : 1 - num(env.CS_MARGIN_PCT, 0.10)))));
    if (payout - bid < num(env.CS_MARGIN, 5)) return no("below_floor", { payout, bid });
    L("ping", { caller, zip, ref: d.ref_id, accepted: true, payout, bid, buyer: best.id, ping_id: best.ping_id, ms: Date.now() - t0 });
    return keep({ accepted: true, bid, phone_number: cfg.number, request_id: best.ping_id }, payout);
  }

  if (params.step === "accept") {
    const pingId = String(d.request_id || d.ping_id || "");
    if (!pingId || !caller) return J({ accepted: false, reason: "missing request_id or caller" });
    const r = await td(`post/${cfg.endpoint}`, { ping_id: pingId, caller_id: caller, traffic_source_id: cfg.ts, trackdrive_number: cfg.number, sub_id: cfg.sub, zip });
    const ok = r.status >= 200 && r.status < 300 && r.j.success !== false;
    L("accept", { caller, zip, ping_id: pingId, accepted: ok, reason: ok ? "" : "trackdrive_post_failed", td: r.status, resp: JSON.stringify(r.j).slice(0, 500), ms: Date.now() - t0 });
    return ok ? J({ accepted: true, phone_number: cfg.number, request_id: pingId }) : J({ accepted: false, reason: "trackdrive_post_failed" });
  }
  return J({ accepted: false, reason: "unknown step" }, 404);
}

// GET /api/cs/hvac/report?k=<CS_BRIDGE_KEY>&days=1  -> plain page: every CallScaler ping, what we bid, and why we passed
export async function onRequestGet({ request, env, params }) {
  const u = new URL(request.url);
  if (params.step !== "report") return new Response("not found", { status: 404 });
  if (!env.CS_BRIDGE_KEY || u.searchParams.get("k") !== env.CS_BRIDGE_KEY) return new Response("unauthorized", { status: 401 });
  const days = Math.min(30, +u.searchParams.get("days") || 1), since = Date.now() - days * 86400000, db = env.LEADS_DB;
  let rows = [];
  try { rows = (await db.prepare("SELECT * FROM cs_log WHERE vertical=?1 AND ts>?2 ORDER BY ts DESC LIMIT 5000").bind(params.vertical, since).all()).results || []; } catch {}
  const pings = rows.filter((r) => r.step === "ping"), acc = rows.filter((r) => r.step === "accept");
  if (u.searchParams.get("format") === "json") return new Response(JSON.stringify(rows.map((r) => ({ ...r, caller: String(r.caller).slice(-4) }))), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  const by = {}; for (const r of pings) { const k = r.accepted ? "bid placed" : r.reason; by[k] = (by[k] || 0) + 1; }
  const esc = (x) => String(x ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const et = (ts) => new Date(ts).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const money = (v) => (v == null ? "" : "$" + (+v).toFixed(2));
  const WHY = { zip_not_on_list: "ZIP not in our top-6,000 list", below_floor: "margin would be under $5", payout_under_min: "best buyer pays under $55", no_buyer: "no TrackDrive buyer available", trackdrive_error: "TrackDrive didn't answer", paused: "bridge paused", missing_caller: "no caller number", missing_zip: "no ZIP", buyer_duration_over_90: "buyer needs more than 90 s" };
  const tr = rows.map((r) => `<tr class="${r.accepted ? "ok" : "no"}"><td>${et(r.ts)}</td><td>${r.step}</td><td>${esc(r.zip)}</td><td>…${esc(String(r.caller).slice(-4))}</td><td>${r.accepted ? "✔" : "✘"}</td><td>${esc(r.accepted ? "" : WHY[r.reason] || r.reason)}</td><td>${money(r.payout)}</td><td>${money(r.bid)}</td><td>${r.payout != null && r.bid != null ? money(r.payout - r.bid) : ""}</td><td>${r.ms ?? ""}</td></tr>`).join("");
  const sum = Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, n]) => `<li><b>${n}</b> ${esc(k === "bid placed" ? "bid placed" : WHY[k] || k)}</li>`).join("");
  const html = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><meta name=robots content=noindex><title>CallScaler ${esc(params.vertical)} bridge</title>
<style>body{font:15px system-ui;margin:24px;color:#14213a}h1{font-size:22px}table{border-collapse:collapse;width:100%;font-size:14px}td,th{padding:7px 9px;border-bottom:1px solid #e3e8f0;text-align:left}th{background:#0b1f3a;color:#fff}.ok td{background:#eefaf2}.no td{color:#555}ul{padding-left:18px}.k{display:flex;gap:24px;flex-wrap:wrap}.k div{background:#f4f7fc;border-radius:10px;padding:12px 16px}.k b{font-size:22px;display:block}</style>
<h1>CallScaler → TrackDrive bridge · ${esc(params.vertical.toUpperCase())} · last ${days} day(s)</h1>
<div class=k><div><b>${pings.length}</b>pings from CallScaler</div><div><b>${pings.filter((r) => r.accepted).length}</b>bids placed</div><div><b>${acc.filter((r) => r.accepted).length}</b>calls won (accepted)</div></div>
<h2>Why we passed / bid</h2><ul>${sum || "<li>No pings yet</li>"}</ul>
<h2>Every request (newest first, Eastern time)</h2><table><tr><th>Time ET</th><th>Step</th><th>ZIP</th><th>Caller</th><th>OK</th><th>Reason</th><th>Buyer pays</th><th>We bid</th><th>Margin</th><th>ms</th></tr>${tr}</table>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}
