/**
 * CallScaler -> TrackDrive bridge (we BUY calls on the CallScaler Marketplace and resell them to our TrackDrive buyers).
 *   POST /api/cs/hvac/ping    CallScaler ping  {caller, zip, ref_id}      -> {accepted, bid, request_id}   (number only on accept)
 *   (same for /api/cs/roofing/… — RingARoofer, TrackDrive source 1146)
 *   POST /api/cs/hvac/accept  CallScaler accept {caller, zip, request_id} -> posts to TrackDrive, returns the number to dial
 * Flow: ZIP must be on our list -> TrackDrive RTB ping (live buyer payout) -> bid = payout minus our margin, never under the floor.
 * Calls land on traffic source 1122 tagged sub_id=csrl, so they can be filtered in TrackDrive.
 * Cloudflare settings (Pages -> Settings -> Variables and Secrets):
 *   CS_BRIDGE_KEY   (secret, required) CallScaler sends it as header X-Bridge-Key
 *   CS_MIN_PAYOUT   skip calls whose best buyer pays less (default 55)
 *   CS_MARGIN_PCT   share of the payout we keep (default 0.10 = we bid 90%, lifted to CS_MIN_BID)   CS_MARGIN  never keep less than this (default 5)
 *   CS_MIN_BID      lowest bid (default 50 = CallScaler HVAC minimum)        CS_MAX_BID  highest bid (default 130)
 *   CS_LONG_SHARE   share of payout we bid when the buyer pays only after more than 90 s (default 0.70)
 *   CS_ZIP_FILTER   "1" = HVAC only pings ZIPs on its eLocal list (default off: nationwide)
 *   CS_<TRADE>_ZIP_FILTER "1"/"0" turns a trade's ZIP list on/off (plumbing and pest are on by default)
 *   CS_BUYER_IDS    optional comma list of TrackDrive buyer ids allowed (e.g. only the eLocal buyers)
 *   CS_PAUSED       "1" rejects every ping (instant off switch)
 */
import { V, P, TD, num, zipFilterOn } from "../../../_lib/cs_verticals.js";
import { isOn } from "../../../_lib/switches.js";
import { FOCUS_HVAC } from "../../../_lib/cs_focus_hvac.js";
import { LEARN_HVAC } from "../../../_lib/cs_learn_hvac.js";
import { FOCUS_PLUMBING, LEARN_PLUMBING } from "../../../_lib/cs_focus_plumbing.js";
const FOCUS = { hvac: FOCUS_HVAC, plumbing: FOCUS_PLUMBING }, LEARN = { hvac: LEARN_HVAC, plumbing: LEARN_PLUMBING };
// Roofing learns first: every CallScaler roofing ping is priced live with TrackDrive and logged, but we answer "no" (no bid, no risk)
// until there is enough real price data per ZIP. CS_ROOFING_LEARN="0" turns bidding on.
const learnOn = (env, vert) => vert === "roofing" && (env.CS_ROOFING_LEARN ?? "1") === "1";
const focusOn = (env, vert) => !!FOCUS[vert] && (env[`CS_${vert.toUpperCase()}_FOCUS`] ?? "1") === "1";   // HVAC: only bid in the top 15,000 ZIPs scored on all bid data

const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const e164 = (p) => { const d = String(p || "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, ""); return /^\d{10}$/.test(d) ? "+1" + d : ""; };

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
let tableReady = false, inflightReady = false;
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

// Instant bids: answer CallScaler straight away from the payouts TrackDrive gave this ZIP in the last days,
// price the call live with TrackDrive in the background, and check that live price only if we win (accept).
// If TrackDrive then has no buyer, or pays too little for the bid we made, we decline the accept and CallScaler re-runs its auction.
const PC = {};   // per-trade cache: { at, zips: Map(zip -> reference payout) }
async function priceBook(env, vert, W) {
  const c = PC[vert];
  if (c && Date.now() - c.at < 600000) return c.zips;
  if (c) { if (!c.busy) { c.busy = true; W(loadBook(env, vert)); } return c.zips; }   // stale list answers now, fresh one loads in the background
  return loadBook(env, vert);
}
async function loadBook(env, vert) {
  const zips = new Map();
  try {
    const rs = await env.LEADS_DB.prepare("SELECT zip, payout FROM cs_log WHERE vertical=?1 AND step='ping' AND payout IS NOT NULL AND ts > ?2 ORDER BY ts DESC LIMIT 20000").bind(vert, Date.now() - 14 * 86400000).all();
    const by = {};
    for (const r of rs.results || []) (by[r.zip] = by[r.zip] || []).length < 6 && by[r.zip].push(+r.payout);
    for (const [z, a] of Object.entries(by)) { if (a.length < 2) continue; const m = [...a].sort((x, y) => x - y)[Math.floor((a.length - 1) / 2)]; zips.set(z, m); }   // lower median of the last 6
  } catch {}
  PC[vert] = { at: Date.now(), zips };
  return zips;
}
// Two-step: give CallScaler our number only on the ACCEPT, not on the ping. If the ping already carries a routable number,
// CallScaler can skip the accept and send the call straight away (that is what happened on Dec 7), so our live TrackDrive
// check before taking the call never runs. CS_NUMBER_ON_PING="1" restores the old behaviour.
const numOnPing = (env) => env.CS_NUMBER_ON_PING === "1";
const instantOn = (env, vert) => (env[`CS_${vert.toUpperCase()}_INSTANT`] ?? (["hvac", "water", "plumbing"].includes(vert) ? "1" : "0")) === "1";
// Water and plumbing: bid instantly only in ZIPs where TrackDrive buyers priced CallScaler callers 2+ times in 14 days (price book);
// every other caller is priced in the background and we answer no, so new ZIPs earn their way in. CS_<TRADE>_PROVEN_ONLY="0" turns this off.
const provenOnly = (env, vert) => ["water", "plumbing"].includes(vert) && (env[`CS_${vert.toUpperCase()}_PROVEN_ONLY`] ?? "1") === "1";

export async function onRequestPost({ request, env, params, waitUntil }) {
  const base = V[params.vertical];
  if (!base) return J({ accepted: false, reason: "unknown vertical" }, 404);
  const VU = params.vertical.toUpperCase(), cfg = { ...base, endpoint: env[`CS_${VU}_ENDPOINT`] || base.endpoint };
  if (!env.CS_BRIDGE_KEY || request.headers.get("X-Bridge-Key") !== env.CS_BRIDGE_KEY) {
    if (params.step === "accept") {   // log refused accepts too, so a won call never goes unseen
      const raw = await request.clone().text().catch(() => "");
      const w = log(env, "accept_unauth", { vertical: params.vertical, caller: "", zip: "", accepted: false, reason: "no/wrong X-Bridge-Key", resp: raw.replace(/\+?\d{10,11}/g, "…").slice(0, 300) });
      waitUntil ? waitUntil(w) : await w;
    }
    return J({ accepted: false, reason: "unauthorized" }, 401);
  }
  if ((params.step === "ping" || params.step === "accept") && !(await isOn(env, `cs-buy:${params.vertical}`))) return J({ accepted: false, bid: 0, reason: "paused" });   // switched off in the console: no TrackDrive ping, no log
  const d = await body(request), caller = e164(d.caller || d.caller_id), zip = String(d.zip || d.zip_code || "").slice(0, 5);
  const t0 = Date.now(), W = (p) => (waitUntil ? waitUntil(p) : p), L = (k, row) => W(log(env, k, { vertical: params.vertical, ...row }));

  if (params.step === "ping") {
    // Whole flow inside waitUntil: a CallScaler hang-up (~1 s) never cuts the pricing or the log short.
    const main = (async () => {
    L("in", { caller, zip, ref: d.ref_id, resp: JSON.stringify(Object.fromEntries(Object.entries(d).filter(([k]) => !/caller|phone/i.test(k)))).slice(0, 400) });
    // CallScaler gives each ping ~1 s, then re-sends the same call. TrackDrive + eLocal can take 1-3 s.
    // So: price each caller+ZIP ONCE, keep working after CallScaler hangs up (waitUntil), store the answer,
    // and let the re-sent copy pick the stored answer up instantly.
    const db = env.LEADS_DB, key = `${params.vertical}|${caller}|${zip}`;
    const quick = (o) => J(o);
    if (env.CS_PAUSED === "1" || env[`CS_${VU}_PAUSED`] === "1") return quick({ accepted: false, bid: 0, reason: "paused" });
    if (!cfg.endpoint || !cfg.ts || !cfg.number) return quick({ accepted: false, bid: 0, reason: "not_configured" });
    if (!caller || !/^\d{5}$/.test(zip)) return quick({ accepted: false, bid: 0, reason: !caller ? "missing_caller" : "missing_zip" });
    if (zipFilterOn(env, params.vertical) && !cfg.zips.has(zip)) return quick({ accepted: false, bid: 0, reason: "zip_not_on_list" });
    const FZ = FOCUS[params.vertical], learnZip = focusOn(env, params.vertical) && !FZ.has(zip) && LEARN[params.vertical].has(zip);   // eLocal/Soleo ZIP outside the bid list: price it, learn
    if (focusOn(env, params.vertical) && !FZ.has(zip) && !learnZip) return quick({ accepted: false, bid: 0, reason: "not_focus_zip" });   // no TrackDrive ping outside the focus + learning ZIPs
    let first = true;
    if (db) {
      try {
        if (!inflightReady) { await db.prepare("CREATE TABLE IF NOT EXISTS cs_inflight (k TEXT PRIMARY KEY, ts INTEGER, resp TEXT)").run(); inflightReady = true; }
        const ins = await db.prepare("INSERT OR IGNORE INTO cs_inflight (k, ts, resp) VALUES (?1, ?2, NULL)").bind(key, t0).run();
        if (!ins.meta.changes) {
          const row = await db.prepare("SELECT ts, resp FROM cs_inflight WHERE k=?1").bind(key).first();
          if (row && t0 - row.ts > 120000) await db.prepare("UPDATE cs_inflight SET ts=?2, resp=NULL WHERE k=?1").bind(key, t0).run();
          else first = false;
        }
        if (Math.random() < 0.02) W(db.prepare("DELETE FROM cs_inflight WHERE ts < ?1").bind(t0 - 3600000).run());
      } catch {}
    }
    let quickBid = null;
    if (db && instantOn(env, params.vertical)) {
      const focus = focusOn(env, params.vertical), ref = (focus && params.vertical !== "plumbing" ? FOCUS[params.vertical].get(zip) : undefined) ||   // plumbing: eLocal estimates won 14 auctions with no TrackDrive buyer behind them (Dec 8), so plumbing bids only on real prices
        (await priceBook(env, params.vertical, W)).get(zip);   // focus ZIPs: expected payout from all bid data
      if (ref && ref >= P(env, VU, "MIN_BID", 50)) {   // any expected price at or above CallScaler's minimum
        const share = focus ? P(env, VU, "FOCUS_SHARE", 1.0) : P(env, VU, "INSTANT_SHARE", 1.0);   // Dec 8 (Ankush): bid 100% of the price TrackDrive gives the source; TrackDrive keeps its 10% when the call sells
        const cap = focus ? P(env, VU, "FOCUS_MAX_BID", params.vertical === "plumbing" ? 100 : 130) : P(env, VU, "MAX_BID", 130);   // plumbing: highest real TrackDrive price seen is ~$119
        const b = Math.min(cap, Math.max(P(env, VU, "MIN_BID", 50), Math.floor(ref * share)));
        if (b <= ref) quickBid = { accepted: true, bid: b, ...(numOnPing(env) ? { phone_number: cfg.number } : {}), request_id: `q:${caller}:${zip}:${b}` };
      }
    }
    if (quickBid) {   // answer now; the first copy still prices the call live in the background
      W(log(env, "qbid", { vertical: params.vertical, caller, zip, ref: d.ref_id, accepted: true, reason: first ? "" : "copy", bid: quickBid.bid, ms: Date.now() - t0 }));
      if (!first) return J(quickBid);
    }
    if (!first && !quickBid && (learnOn(env, params.vertical) || learnZip || provenOnly(env, params.vertical))) return quick({ accepted: false, bid: 0, reason: "learning" });
    if (!first) {   // a copy of a call we are already pricing
      const until = t0 + num(env.CS_WAIT_MS, 900);
      while (Date.now() < until) {
        const r2 = await db.prepare("SELECT resp FROM cs_inflight WHERE k=?1").bind(key).first().catch(() => null);
        if (r2 && r2.resp) { const o = JSON.parse(r2.resp), pay = o._payout; delete o._payout;
          L("ping", { caller, zip, ref: d.ref_id, accepted: o.accepted, reason: o.accepted ? "shared" : "shared:" + (o.reason || ""), payout: pay, bid: o.bid, ping_id: o.request_id, ms: Date.now() - t0 }); return J(o); }
        await new Promise((res) => setTimeout(res, 120));
      }
      L("ping", { caller, zip, ref: d.ref_id, accepted: false, reason: "pricing", ms: Date.now() - t0 });
      return J({ accepted: false, bid: 0, reason: "pricing" });
    }
    const work = (async () => {
      const out = (o, extra = {}) => ({ o, extra });
      const r = await td(`ping/${cfg.endpoint}`, { traffic_source_id: cfg.ts, caller_id: caller, zip, trackdrive_number: cfg.number, sub_id: cfg.sub });
      const allow = (env[`CS_${VU}_BUYER_IDS`] || (VU === "HVAC" ? env.CS_BUYER_IDS : "") || "")   // CS_BUYER_IDS is the HVAC list; other trades use CS_<TRADE>_BUYER_IDS
      .split(",").map((x) => x.trim()).filter(Boolean);
      const block = [...(cfg.exclude || []), ...(env[`CS_${VU}_EXCLUDE_BUYER_IDS`] || "").split(",")].map((x) => String(x).trim()).filter(Boolean);
      const buyers = (r.j.buyers || []).filter((b) => b.ping_id && +b.offer_conversion_payout > 0 && (!allow.length || allow.includes(String(b.id))) && !block.includes(String(b.id)));
      if (!buyers.length) return out({ accepted: false, bid: 0, reason: r.status === 200 ? "no_buyer" : "trackdrive_error" }, { td: r.status, resp: JSON.stringify(r.j).slice(0, 400) });
      const best = buyers.sort((x, y) => y.offer_conversion_payout - x.offer_conversion_payout)[0], payout = +best.offer_conversion_payout;
      // CallScaler bills us at 90 s. A buyer that only pays after longer (eLocal: 130 s) is worth less to us: bid a smaller share.
      const long = +best.current_conversion_duration > 90;
      if (payout < P(env, VU, "MIN_PAYOUT", 55)) return out({ accepted: false, bid: 0, reason: "payout_under_min" }, { payout, long, pid: best.ping_id });
      const bid = Math.min(P(env, VU, "MAX_BID", 130), Math.max(P(env, VU, "MIN_BID", 50), Math.floor(payout * (long ? P(env, VU, "LONG_SHARE", 0.70) : 1 - P(env, VU, "MARGIN_PCT", 0.10)))));
      if (payout - bid < P(env, VU, "MARGIN", 5)) return out({ accepted: false, bid: 0, reason: "below_floor" }, { payout, bid, long, pid: best.ping_id });
      return out({ accepted: true, bid, ...(numOnPing(env) ? { phone_number: cfg.number } : {}), request_id: best.ping_id }, { payout, buyer: best.id, ping_id: best.ping_id, long, pid: best.ping_id });
    })().then(async ({ o, extra }) => {
      if (db) { try { await db.prepare("UPDATE cs_inflight SET resp=?2 WHERE k=?1").bind(key, JSON.stringify({ ...o, _payout: extra.payout ?? null, _long: !!extra.long, _pid: extra.pid || "" })).run(); } catch {} }
      await log(env, "ping", { vertical: params.vertical, caller, zip, ref: d.ref_id, accepted: o.accepted, reason: o.accepted ? "" : o.reason, payout: extra.payout, bid: o.accepted ? o.bid : extra.bid, buyer: extra.buyer, ping_id: extra.ping_id, td: extra.td, resp: extra.resp, ms: Date.now() - t0 });
      return o;
    });
    W(work);   // keeps running even if CallScaler stops waiting
    if (quickBid) return J(quickBid);
    if (learnOn(env, params.vertical) || learnZip || provenOnly(env, params.vertical)) return J({ accepted: false, bid: 0, reason: "learning" });   // price it in the background, no bid
    return J(await work);
      })();
    W(main);
    return main;
  }

  if (params.step === "accept") {
    let pingId = String(d.request_id || d.ping_id || "");
    L("in_accept", { caller, zip, ref: d.ref_id, resp: JSON.stringify(Object.fromEntries(Object.entries(d).filter(([k]) => !/caller|phone/i.test(k)))).slice(0, 400) });
    if (!pingId || !caller) return J({ accepted: false, reason: "missing request_id or caller" });
    if (pingId.startsWith("q:")) {   // we won with an instant bid: check the live TrackDrive price before taking the call
      const [, qc, qz, qb] = pingId.split(":"), key = `${params.vertical}|${qc}|${qz}`, db = env.LEADS_DB;   // our own id: q:<caller>:<zip>:<bid>
      let live = null; const until = t0 + num(env.CS_ACCEPT_WAIT_MS, 4000);
      while (Date.now() < until) {
        const r2 = await db.prepare("SELECT resp FROM cs_inflight WHERE k=?1").bind(key).first().catch(() => null);
        if (r2 && r2.resp) { live = JSON.parse(r2.resp); break; }
        await new Promise((res) => setTimeout(res, 150));
      }
      const bid = +qb, pay = live ? +live._payout : NaN;
      const room = live && live._pid && pay >= P(env, VU, "MIN_BID", 50) ? Math.floor(pay * (live._long ? P(env, VU, "LONG_SHARE", 0.70) : 1)) : -1;   // pay = TrackDrive's 90% figure, so bidding up to it still leaves TrackDrive's 10%
      if (!(bid > 0) || room < bid) {
        L("accept", { caller, zip, ping_id: pingId, accepted: false, reason: !live ? "instant_no_live_price" : !live._pid ? "instant_no_buyer" : "instant_price_dropped", payout: isNaN(pay) ? null : pay, bid: isNaN(bid) ? null : bid, ms: Date.now() - t0 });
        return J({ accepted: false, reason: "no_buyer" });
      }
      pingId = live._pid;
    }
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
  if (u.searchParams.get("format") === "zips") {   // one row per ZIP: what TrackDrive buyers paid (no 5000-row cap)
    const z = (await db.prepare("SELECT zip, COUNT(*) pings, SUM(payout IS NOT NULL) priced, SUM(reason LIKE '%no_buyer') no_buyer, MAX(payout) best, MIN(payout) low, AVG(payout) avg, MAX(ts) last FROM cs_log WHERE vertical=?1 AND step='ping' AND ts>?2 AND reason NOT LIKE 'shared%' GROUP BY zip").bind(params.vertical, since).all().catch(() => ({ results: [] }))).results || [];
    return new Response(JSON.stringify(z), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  }
  let rows = [];
  try { rows = (await db.prepare("SELECT * FROM cs_log WHERE vertical=?1 AND ts>?2 ORDER BY ts DESC LIMIT 5000").bind(params.vertical, since).all()).results || []; } catch {}
  const pings = rows.filter((r) => r.step === "ping"), acc = rows.filter((r) => r.step === "accept");
  if (u.searchParams.get("format") === "json") return new Response(JSON.stringify(rows.map((r) => ({ ...r, caller: String(r.caller).slice(-4) }))), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  const by = {}; for (const r of pings) { const k = r.accepted ? "bid placed" : r.reason; by[k] = (by[k] || 0) + 1; }
  const esc = (x) => String(x ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const et = (ts) => new Date(ts).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const money = (v) => (v == null ? "" : "$" + (+v).toFixed(2));
  const WHY = { zip_not_on_list: "ZIP not on this trade's list", below_floor: "margin would be under $5", payout_under_min: "best buyer pays under $55", no_buyer: "no TrackDrive buyer available", trackdrive_error: "TrackDrive didn't answer", paused: "bridge paused", missing_caller: "no caller number", missing_zip: "no ZIP", buyer_duration_over_90: "buyer needs more than 90 s", instant_no_buyer: "won, TrackDrive had no buyer: declined", instant_price_dropped: "won, live payout too low: declined", instant_no_live_price: "won, TrackDrive too slow: declined" };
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
