/** CallScaler buying: one entry per trade. Shared by the bridge (functions/api/cs/[vertical]/[step].js) and the console (api/admin/calls.js). */
import { HVAC_ZIPS } from "./cs_zips_hvac.js";
import { PLUMBING_ZIPS } from "./cs_zips_plumbing.js";
import { PEST_ZIPS } from "./cs_zips_pest.js";
import { ROOFING_ZIPS } from "./cs_zips_roofing.js";
import { SOLEO_PLUMBING_ZIPS } from "./cs_zips_soleo_plumbing.js";
export const num = (v, d) => (v === undefined || v === "" || isNaN(+v) ? d : +v);

export const TD = "https://the-lead-house-llc.trackdrive.com/api/v1/inbound_webhooks";
export const V = {
  hvac: { endpoint: "check_for_available_hvac_buyers", ts: "1122", sub: "csrl", number: "+18445113573", zips: HVAC_ZIPS, zipFilter: true },
  // RingARoofer: TrackDrive traffic source 1146 "Oo&cslrr ringaroofer.com", number 888-261-1486, offer "roofers - Roofing".
  // The TrackDrive roofing RTB endpoint name comes from the Cloudflare variable CS_ROOFING_ENDPOINT (until it is set, roofing pings answer "not_configured").
  // Plumbing: MyLocalPlumberPro, TrackDrive source 1127 "Oo&cslrp mylocalplumberpro.com", number 833-835-1569, offer "HS-P - Plumbing".
  // CallScaler is also one of our plumbing BUYERS: never sell a call bought from CallScaler back to CallScaler (exclude list below).
  plumbing: { endpoint: "check_for_available_plumbing_buyers", ts: "1127", sub: "cslrp", number: "+18338351569", zips: new Set([...PLUMBING_ZIPS, ...SOLEO_PLUMBING_ZIPS]), zipFilter: false,   // Dec 8: bid/learning lists in cs_focus_plumbing.js decide
    def: { MIN_BID: 50, MIN_PAYOUT: 57, MARGIN_PCT: 0.12, MARGIN: 6, LONG_SHARE: 0.70, MAX_BID: 1000 }, exclude: [] },   // Ankush, Dec 4 (evening): bid 88% of the buyer payout (keep 12%), keep at least $5-8; 70% when the buyer needs more than 90 s (CallScaler bills at 90 s); no ceiling
  // Pest: PestGuardCo, TrackDrive source 1130 "Oo&cslre pestguardco.com", number 855-424-9709, pest control offer. CallScaler pest minimum bid $35.
  pest: { endpoint: "check_for_available_pest_buyers", ts: "1130", sub: "cslre", number: "+18554249709", zips: PEST_ZIPS, zipFilter: false,   // Dec 16 (Ankush): pest nationwide, every CallScaler pest ping priced by TrackDrive pest buyers
            def: { MIN_BID: 35, MIN_PAYOUT: 40, MARGIN_PCT: 0.12, MARGIN: 5, LONG_SHARE: 0.70, MAX_BID: 1000 }, exclude: [] },
  // Water damage: MyLocalWaterDamagePros, TrackDrive source 1124 "Oo&cslrw mylocalwaterdamagepros.com", number 844-990-0433, Water Damage offer.
  water: { endpoint: "check_for_available_agents_on_water", ts: "1124", sub: "cslrw", number: "+18449900433", def: { MIN_BID: 75, MIN_PAYOUT: 86, MARGIN_PCT: 0.12, MARGIN: 8, LONG_SHARE: 0.70, MAX_BID: 1000 }, exclude: [] },
  roofing: { endpoint: "check_for_available_buyers_on_roofing", ts: "1146", sub: "cslrr", number: "+18882611486", zips: ROOFING_ZIPS, zipFilter: true, def: { MIN_BID: 75, MIN_PAYOUT: 85 } },   // CallScaler roofing floor is $75
};
// Per-trade settings: CS_ROOFING_MIN_PAYOUT overrides CS_MIN_PAYOUT for roofing only, and so on for every pricing setting.
// Time-boxed test (Ankush, Dec 4 22:35 IST): bid 96% of the buyer payout for about 2 hours, then fall back to the normal rules automatically.
// Default for the console's "Buy calls from CallScaler" switches when nobody has flipped them yet (true = start off).
export const PAUSE_ALL = true;
export const TEST96 = { until: Date.parse("2026-12-04T19:05:00Z"),
  def: { hvac: { MARGIN_PCT: 0.04, MIN_BID: 50, MIN_PAYOUT: 53, MARGIN: 2, MAX_BID: 1000 }, plumbing: { MARGIN_PCT: 0.04, MIN_BID: 50, MIN_PAYOUT: 53, MARGIN: 2 },
         pest: { MARGIN_PCT: 0.04, MIN_BID: 35, MIN_PAYOUT: 37, MARGIN: 2 }, water: { MARGIN_PCT: 0.04, MIN_BID: 75, MIN_PAYOUT: 79, MARGIN: 2 }, roofing: { MARGIN_PCT: 0.04, MIN_BID: 75, MIN_PAYOUT: 79, MARGIN: 2, MAX_BID: 1000 } } };
export const P = (env, vert, name, d) => {
  const tv = Date.now() < TEST96.until ? (TEST96.def[vert.toLowerCase()] || {})[name] : undefined; if (tv !== undefined) return tv;
  const v = env[`CS_${vert.toUpperCase()}_${name}`]; if (v !== undefined && v !== "") return num(v, d);
  const vd = (V[vert.toLowerCase()] || {}).def; if (vd && vd[name] !== undefined) return vd[name];   // trade default beats the shared HVAC setting
  return num(env[`CS_${name}`], d);
};
/** Is the ZIP list on for this trade? CS_<TRADE>_ZIP_FILTER "1"/"0" overrides; plumbing and pest default on; HVAC follows CS_ZIP_FILTER. */
export const zipFilterOn = (env, vert) => { const c = V[vert] || {}, o = env[`CS_${vert.toUpperCase()}_ZIP_FILTER`];
  if (o === "1" || o === "0") return o === "1" && !!c.zips; return !!c.zips && (c.zipFilter || (vert === "hvac" && env.CS_ZIP_FILTER === "1")); };
export const NAMES = { hvac: "HVAC", plumbing: "Plumbing", pest: "Pest control", water: "Water damage", roofing: "Roofing" };
/** The pricing rules in force for one trade (same logic the bridge uses). */
export function rulesFor(env, vert) {
  const VU = vert.toUpperCase(), c = V[vert] || {};
  return { trade: vert, name: NAMES[vert] || vert, ts: c.ts, sub: c.sub, number: c.number,
    min_payout: P(env, VU, "MIN_PAYOUT", 55), share: 1 - P(env, VU, "MARGIN_PCT", 0.10), long_share: P(env, VU, "LONG_SHARE", 0.70),
    min_bid: P(env, VU, "MIN_BID", 50), max_bid: P(env, VU, "MAX_BID", 130), margin: P(env, VU, "MARGIN", 5),
    paused: env.CS_PAUSED === "1" || env[`CS_${VU}_PAUSED`] === "1", zip_filter: zipFilterOn(env, vert), zip_count: c.zips ? c.zips.size : 0 };
}
