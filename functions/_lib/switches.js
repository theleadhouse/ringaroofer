/**
 * On/off switches the owner flips in the Radar console (Controls page). Stored in the settings table as
 *   k = "sw:<key>", v = {"on":true|false,"by":"email","ts":ms,"note":"…"}
 * Read on every ping through a 15-second in-memory cache, so a flip takes effect within ~15 s and costs one small read per server instance.
 * A switch with no saved row uses its default from the code below.
 */
import { TAPS } from "./taps.js";
import { PAUSE_ALL } from "./cs_verticals.js";
const NAMES = { hvac: "HVAC", plumbing: "Plumbing", pest: "Pest control", water: "Water damage", roofing: "Roofing" };
export const SWITCHES = [
  ...Object.keys(NAMES).map((v) => ({ key: `cs-buy:${v}`, group: "Buy calls from CallScaler", name: NAMES[v], def: !PAUSE_ALL,
    what: `CallScaler pings for ${NAMES[v].toLowerCase()} calls get priced with your TrackDrive buyers and we bid. Off: every ping gets an instant "no", nothing reaches TrackDrive.` })),
  ...Object.entries(TAPS).map(([slug, t]) => ({ key: `tap:${slug}`, group: "Sell calls to buyers (TrackDrive pings through our server)", name: `${t.buyer} · ${NAMES[t.trade] || t.trade}`, def: !t.paused,
    what: `TrackDrive's ${t.buyer} ${NAMES[t.trade] || t.trade} buyer is priced through our server and logged. Off: that buyer gets an instant "no" for every call, so TrackDrive routes to your other buyers.` })),
];
const DEF = Object.fromEntries(SWITCHES.map((s) => [s.key, s.def]));
let cache = { at: 0, map: null };
async function load(env) {
  if (cache.map && Date.now() - cache.at < 15000) return cache.map;
  const map = {};
  try { const rs = await env.LEADS_DB.prepare("SELECT k, v FROM settings WHERE k LIKE 'sw:%'").all(); for (const r of rs.results || []) { try { map[r.k.slice(3)] = JSON.parse(r.v); } catch {} } } catch {}
  cache = { at: Date.now(), map }; return map;
}
export async function isOn(env, key) { const m = await load(env); return m[key] ? !!m[key].on : !!DEF[key]; }
export async function switchState(env) {
  cache.at = 0; const m = await load(env);
  return SWITCHES.map((s) => ({ ...s, on: m[s.key] ? !!m[s.key].on : s.def, by: m[s.key] ? m[s.key].by : "", ts: m[s.key] ? m[s.key].ts : null, note: m[s.key] ? m[s.key].note || "" : "", saved: !!m[s.key] }));
}
export async function setSwitch(env, key, on, by, note) {
  if (!SWITCHES.some((s) => s.key === key)) return false;
  await env.LEADS_DB.prepare("INSERT OR REPLACE INTO settings (k, v) VALUES (?1, ?2)").bind("sw:" + key, JSON.stringify({ on: !!on, by: by || "", ts: Date.now(), note: String(note || "").slice(0, 140) })).run();
  cache.at = 0; return true;
}
