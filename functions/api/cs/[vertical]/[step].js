/**
 * CallScaler -> TrackDrive bridge (we BUY calls on the CallScaler Marketplace and resell them to our TrackDrive buyers).
 *   POST /api/cs/hvac/ping    CallScaler ping  {caller, zip, ref_id}      -> {accepted, bid, phone_number, request_id}
 *   POST /api/cs/hvac/accept  CallScaler accept {caller, zip, request_id} -> posts to TrackDrive, returns the number to dial
 * Flow: ZIP must be on our list -> TrackDrive RTB ping (live buyer payout) -> bid = payout minus our margin, never under the floor.
 * Calls land on traffic source 1122 tagged sub_id=csrl, so they can be filtered in TrackDrive.
 * Cloudflare settings (Pages -> Settings -> Variables and Secrets):
 *   CS_BRIDGE_KEY   (secret, required) CallScaler sends it as header X-Bridge-Key
 *   CS_MARGIN       dollars we keep per call, at least (default 15)     CS_MARGIN_PCT  share we keep, e.g. 0.2 (default 0; the larger of the two is used)
 *   CS_MIN_BID      lowest bid we place (default 70; CallScaler HVAC minimum is 50)   CS_MAX_BID  highest bid (default 80)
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
async function log(env, kind, row) {
  if (!env.LEADS) return;
  try { await env.LEADS.put(`cs:${kind}:${new Date().toISOString()}:${crypto.randomUUID().slice(0, 8)}`, JSON.stringify(row), { expirationTtl: 90 * 86400 }); } catch {}
}

export async function onRequestPost({ request, env, params }) {
  const cfg = V[params.vertical];
  if (!cfg) return J({ accepted: false, reason: "unknown vertical" }, 404);
  if (!env.CS_BRIDGE_KEY || request.headers.get("X-Bridge-Key") !== env.CS_BRIDGE_KEY) return J({ accepted: false, reason: "unauthorized" }, 401);
  const d = await body(request), caller = e164(d.caller || d.caller_id), zip = String(d.zip || d.zip_code || "").slice(0, 5);
  const t0 = Date.now();

  if (params.step === "ping") {
    const no = (reason, extra = {}) => { log(env, "ping", { caller, zip, ref: d.ref_id, accepted: false, reason, ms: Date.now() - t0, ...extra }); return J({ accepted: false, bid: 0, reason }); };
    if (env.CS_PAUSED === "1") return no("paused");
    if (!caller) return no("missing_caller");
    if (!/^\d{5}$/.test(zip)) return no("missing_zip");
    if (cfg.zips && !cfg.zips.has(zip)) return no("zip_not_on_list");
    const r = await td(`ping/${cfg.endpoint}`, { traffic_source_id: cfg.ts, caller_id: caller, zip, trackdrive_number: cfg.number, sub_id: cfg.sub });
    const allow = (env.CS_BUYER_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);
    const buyers = (r.j.buyers || []).filter((b) => b.ping_id && +b.offer_conversion_payout > 0 && (!allow.length || allow.includes(String(b.id))));
    if (!buyers.length) return no(r.status === 200 ? "no_buyer" : "trackdrive_error", { td: r.status });
    const best = buyers.sort((a, b) => b.offer_conversion_payout - a.offer_conversion_payout)[0], payout = +best.offer_conversion_payout;
    if (+best.current_conversion_duration > 90) return no("buyer_duration_over_90", { payout });
    const keep = Math.max(num(env.CS_MARGIN, 15), payout * num(env.CS_MARGIN_PCT, 0));
    const bid = Math.min(num(env.CS_MAX_BID, 80), Math.floor(payout - keep));
    if (bid < num(env.CS_MIN_BID, 70)) return no("below_floor", { payout, bid });
    log(env, "ping", { caller, zip, ref: d.ref_id, accepted: true, payout, bid, buyer: best.id, ping_id: best.ping_id, ms: Date.now() - t0 });
    return J({ accepted: true, bid, phone_number: cfg.number, request_id: best.ping_id });
  }

  if (params.step === "accept") {
    const pingId = String(d.request_id || d.ping_id || "");
    if (!pingId || !caller) return J({ accepted: false, reason: "missing request_id or caller" });
    const r = await td(`post/${cfg.endpoint}`, { ping_id: pingId, caller_id: caller, traffic_source_id: cfg.ts, trackdrive_number: cfg.number, sub_id: cfg.sub, zip });
    const ok = r.status >= 200 && r.status < 300 && r.j.success !== false;
    log(env, "accept", { caller, zip, ping_id: pingId, ok, td: r.status, resp: JSON.stringify(r.j).slice(0, 500), ms: Date.now() - t0 });
    return ok ? J({ accepted: true, phone_number: cfg.number, request_id: pingId }) : J({ accepted: false, reason: "trackdrive_post_failed" });
  }
  return J({ accepted: false, reason: "unknown step" }, 404);
}
