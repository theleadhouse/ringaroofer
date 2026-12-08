/** Per-publisher rules (set in the console): field mapping, lead age, states, hours, minimum buyer bid.
 *  Stored in publishers.rules as JSON. Every rule is optional; an empty rule means "no limit". */
import { etDay } from "./range.js";

const US = "AL,AK,AZ,AR,CA,CO,CT,DE,DC,FL,GA,HI,ID,IL,IN,IA,KS,KY,LA,ME,MD,MA,MI,MN,MS,MO,MT,NE,NV,NH,NJ,NM,NY,NC,ND,OH,OK,OR,PA,RI,SC,SD,TN,TX,UT,VT,VA,WA,WV,WI,WY".split(",");
export const DEFAULT_RULES = { min_bid: 0, states: "", hours: "", days: "", max_age_min: 15, field_map: "", block_subs: "" };
export function rulesOf(pub) {
  let r = {}; try { r = JSON.parse(pub.rules || "{}"); } catch {}
  return { ...DEFAULT_RULES, ...r };
}
/** Clean what the console sends before saving. */
export function cleanRules(d) {
  const st = String(d.states || "").toUpperCase().replace(/[^A-Z,]/g, "").split(",").filter((s) => US.includes(s));
  const hrs = String(d.hours || "").replace(/\s/g, ""), okH = /^([01]?\d|2[0-3])-([01]?\d|2[0-4])$/.test(hrs) ? hrs : "";
  const days = String(d.days || "").toLowerCase().replace(/[^a-z,]/g, "").split(",").filter((x) => ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].includes(x));
  const fm = String(d.field_map || "").split(/\n|;/).map((l) => l.trim()).filter((l) => /^[\w.-]{1,60}\s*=\s*[\w.-]{1,60}$/.test(l)).slice(0, 60).join("\n");
  return { min_bid: Math.max(0, Math.min(500, parseFloat(d.min_bid) || 0)), states: [...new Set(st)].join(","), hours: okH, days: days.join(","),
    max_age_min: Math.max(0, Math.min(1440, parseInt(d.max_age_min, 10) || 0)), field_map: fm,
    block_subs: [...new Set(String(d.block_subs || "").split(/[,\n]/).map((s) => s.trim()).filter(Boolean).map((s) => s.slice(0, 60)))].slice(0, 200).join(",") };
}
/** Their field names -> ours (lines "their_field=our_field"). Our own names always pass through. */
export function mapFields(pub, d) {
  const r = rulesOf(pub); if (!r.field_map || !d || typeof d !== "object") return d;
  const out = { ...d };
  for (const line of r.field_map.split("\n")) {
    const [theirs, ours] = line.split("=").map((s) => s.trim());
    if (theirs && ours && d[theirs] !== undefined && (out[ours] === undefined || out[ours] === "")) out[ours] = d[theirs];
  }
  return out;
}
const DOW = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
function etNow() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", weekday: "short", hour: "2-digit" }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { hour: parseInt(p.hour, 10) % 24, dow: String(p.weekday || "").slice(0, 3).toLowerCase() };
}
/** Checks that need only ZIP/state and the clock (pre-ping and ping). "" = pass, otherwise the reason. */
export function gate(pub, state, subId) {
  const r = rulesOf(pub);
  if (r.block_subs && subId && r.block_subs.split(",").map((s) => s.toLowerCase()).includes(String(subId).trim().toLowerCase())) return `sub_id ${String(subId).slice(0, 60)} is blocked`;
  if (r.states && state && !r.states.split(",").includes(state)) return `state ${state} is not open for you`;
  const n = etNow();
  if (r.days && !r.days.split(",").includes(n.dow)) return "outside your accepted days (US Eastern)";
  if (r.hours) { const [a, b] = r.hours.split("-").map(Number); if (!(n.hour >= a && n.hour < b)) return `outside your accepted hours (${a}:00–${b}:00 US Eastern)`; }
  return "";
}
/** Lead age: lead_created_at must be within max_age_min minutes (when they send it). */
export function ageCheck(pub, createdAt) {
  const r = rulesOf(pub); if (!r.max_age_min || !createdAt) return "";
  const t = Date.parse(createdAt); if (isNaN(t)) return "lead_created_at is not a valid ISO 8601 time";
  const age = (Date.now() - t) / 60000;
  if (age > r.max_age_min) return `lead is ${Math.round(age)} minutes old (max ${r.max_age_min})`;
  if (age < -5) return "lead_created_at is in the future";
  return "";
}
export { etDay };
