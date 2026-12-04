/**
 * Sell-side tap: TrackDrive -> (us) -> CallScaler RTB ping. We pass every ping through unchanged and log the answer,
 * so we can see what CallScaler bids on our calls (HQ4Ads and other sources).
 *   POST /api/rtbout/<callscaler campaign token>   TrackDrive buyer "Remote URL" (same body + x-rtb-secret header as before)
 *        -> forwards to https://v3.callscaler.com/api/v1/rtb/ping/<token>, returns CallScaler's response as-is
 *   GET  /api/rtbout/report?k=<CS_BRIDGE_KEY>&days=1[&format=json]   every ping: ZIP, bid, accepted, reason, speed
 * The secret header comes from TrackDrive on each request and is forwarded, never stored.
 */
const CS = "https://v3.callscaler.com/api/v1/rtb/ping/";
const LABEL = { "cdb6b7cf-9dc3-4633-baa7-c72933a758b7": "hvac" };   // add other trades' CallScaler tokens here
let ready = false;
async function log(env, row) {
  const db = env.LEADS_DB; if (!db) return;
  try {
    if (!ready) { await db.prepare("CREATE TABLE IF NOT EXISTS rtb_out (ts INTEGER, trade TEXT, token TEXT, zip TEXT, caller4 TEXT, status INTEGER, accepted INTEGER, bid REAL, reason TEXT, min_dur INTEGER, ms INTEGER, resp TEXT)").run();
      await db.prepare("CREATE INDEX IF NOT EXISTS rtb_out_ts ON rtb_out (ts)").run(); ready = true; }
    await db.prepare("INSERT INTO rtb_out VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)").bind(row.ts, row.trade, row.token, row.zip, row.caller4, row.status, row.accepted ? 1 : 0, row.bid, row.reason, row.min_dur, row.ms, row.resp).run();
  } catch {}
}
const pick = (o, ks) => { for (const k of ks) { const v = k.split(".").reduce((a, p) => (a == null ? a : a[p]), o); if (v !== undefined && v !== null && v !== "") return v; } return undefined; };

export async function onRequestPost({ request, env, params, waitUntil }) {
  const token = String(params.token || "");
  if (!/^[0-9a-f-]{36}$/i.test(token)) return new Response(JSON.stringify({ accepted: false, reason: "bad_token" }), { status: 404, headers: { "content-type": "application/json" } });
  const t0 = Date.now(), body = await request.text();
  const h = { "content-type": request.headers.get("content-type") || "application/json" };
  const sec = request.headers.get("x-rtb-secret"); if (sec) h["x-rtb-secret"] = sec;
  let status = 0, text = "";
  try { const r = await fetch(CS + token, { method: "POST", headers: h, body }); status = r.status; text = await r.text(); }
  catch (e) { status = 502; text = JSON.stringify({ accepted: false, reason: "upstream_error" }); }
  const ms = Date.now() - t0;
  let req = {}, res = {};
  try { req = JSON.parse(body); } catch { req = Object.fromEntries(new URLSearchParams(body)); }
  try { res = JSON.parse(text); } catch {}
  const bid = +pick(res, ["bid", "data.bid", "payout"]) || null, acc = pick(res, ["accepted", "data.accepted"]) === true;
  const row = { ts: t0, trade: LABEL[token] || "other", token: token.slice(0, 8), zip: String(pick(req, ["zip", "zip_code"]) || "").slice(0, 5),
    caller4: String(pick(req, ["caller", "caller_id"]) || "").replace(/\D/g, "").slice(-4), status, accepted: acc, bid,
    reason: String(pick(res, ["reason", "error", "data.reason"]) || (acc ? "" : "no_bid")).slice(0, 60), min_dur: +pick(res, ["min_duration_seconds"]) || null, ms,
    resp: JSON.stringify(Object.fromEntries(Object.entries(res).filter(([k]) => !/phone|number|caller/i.test(k)))).slice(0, 300) };
  const p = log(env, row); waitUntil ? waitUntil(p) : await p;
  return new Response(text, { status: status || 502, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}

const money = (v) => (v == null ? "" : "$" + (+v).toFixed(2));
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
export async function onRequestGet({ request, env, params }) {
  if (params.token !== "report") return new Response("not found", { status: 404 });
  const u = new URL(request.url);
  if (!env.CS_BRIDGE_KEY || u.searchParams.get("k") !== env.CS_BRIDGE_KEY) return new Response("unauthorized", { status: 401 });
  const days = Math.min(30, +u.searchParams.get("days") || 1), since = Date.now() - days * 86400000;
  let rows = [];
  try { rows = (await env.LEADS_DB.prepare("SELECT * FROM rtb_out WHERE ts > ?1 ORDER BY ts DESC LIMIT 3000").bind(since).all()).results || []; } catch {}
  if (u.searchParams.get("format") === "json") return new Response(JSON.stringify(rows), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  const bids = rows.filter((r) => r.accepted), why = {};
  for (const r of rows) { const k = r.accepted ? "bid" : r.reason || "no_bid"; why[k] = (why[k] || 0) + 1; }
  const avg = bids.length ? bids.reduce((a, r) => a + r.bid, 0) / bids.length : 0, ms = rows.map((r) => r.ms).sort((a, b) => a - b);
  const et = (t) => new Date(t).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const tr = rows.map((r) => `<tr class="${r.accepted ? "ok" : "no"}"><td>${et(r.ts)}</td><td>${esc(r.trade)}</td><td>${esc(r.zip)}</td><td>…${esc(r.caller4)}</td><td>${r.accepted ? "✔" : "✘"}</td><td>${money(r.bid)}</td><td>${r.min_dur ?? ""}</td><td>${esc(r.accepted ? "" : r.reason)}</td><td>${r.ms}</td><td>${r.status}</td></tr>`).join("");
  const html = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>CallScaler sell-side log</title>
<style>body{font:14px system-ui,sans-serif;margin:20px;color:#111}h1{font-size:20px}.k{display:flex;gap:12px;flex-wrap:wrap}.k div{border:1px solid #ddd;border-radius:8px;padding:10px 14px}.k b{display:block;font-size:22px}table{border-collapse:collapse;width:100%;margin-top:14px}td,th{border-bottom:1px solid #eee;padding:6px 8px;text-align:left;white-space:nowrap}tr.ok td{background:#f1fbf3}th{background:#f6f6f6;position:sticky;top:0}</style>
<h1>Our calls offered to CallScaler (last ${days} day${days > 1 ? "s" : ""})</h1>
<div class=k><div><b>${rows.length}</b>pings sent</div><div><b>${bids.length}</b>CallScaler bids</div><div><b>${money(avg)}</b>average bid</div><div><b>${ms.length ? ms[Math.floor(ms.length / 2)] : 0} ms</b>median answer</div></div>
<h2>Why</h2><ul>${Object.entries(why).sort((a, b) => b[1] - a[1]).map(([k, n]) => `<li><b>${n}</b> ${esc(k)}</li>`).join("") || "<li>No pings yet</li>"}</ul>
<table><tr><th>Time ET</th><th>Trade</th><th>ZIP</th><th>Caller</th><th>Bid?</th><th>Bid</th><th>Min sec</th><th>Reason</th><th>ms</th><th>HTTP</th></tr>${tr}</table>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}
