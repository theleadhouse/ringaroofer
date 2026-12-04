/**
 * Demand map (admin only): what our own TrackDrive buyers paid, ZIP by ZIP, on calls CallScaler offered us.
 *   GET /api/admin/zipmap?vertical=hvac|plumbing|pest|water|roofing&days=30
 * Built from cs_log (first copy of each ping only). Use it to build or check each trade's ZIP list from our own data.
 */
import { isAdmin } from "../../_lib/session.js";
import { V, rulesFor } from "../../_lib/cs_verticals.js";
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const ST = [[10,27,"MA"],[28,29,"RI"],[30,38,"NH"],[39,49,"ME"],[50,54,"VT"],[55,55,"MA"],[56,59,"VT"],[60,69,"CT"],[70,89,"NJ"],[100,149,"NY"],[150,196,"PA"],[197,199,"DE"],[200,205,"DC"],[206,219,"MD"],[220,246,"VA"],[247,268,"WV"],[270,289,"NC"],[290,299,"SC"],[300,319,"GA"],[320,349,"FL"],[350,369,"AL"],[370,385,"TN"],[386,397,"MS"],[398,399,"GA"],[400,427,"KY"],[430,458,"OH"],[460,479,"IN"],[480,499,"MI"],[500,528,"IA"],[530,549,"WI"],[550,567,"MN"],[570,577,"SD"],[580,588,"ND"],[590,599,"MT"],[600,629,"IL"],[630,658,"MO"],[660,679,"KS"],[680,693,"NE"],[700,714,"LA"],[716,729,"AR"],[730,749,"OK"],[750,799,"TX"],[800,816,"CO"],[820,831,"WY"],[832,838,"ID"],[840,847,"UT"],[850,865,"AZ"],[870,884,"NM"],[885,885,"TX"],[889,898,"NV"],[900,961,"CA"],[967,968,"HI"],[970,979,"OR"],[980,994,"WA"],[995,999,"AK"]];
export const stateOf = (z) => { const p = parseInt(String(z).slice(0, 3), 10); for (const [a, b, s] of ST) if (p >= a && p <= b) return s; return ""; };

export async function onRequestGet({ request, env }) {
  if (!(await isAdmin(request, env))) return J({ error: "locked" }, 401);
  const db = env.LEADS_DB; if (!db) return J({ error: "no_db" }, 503);
  const u = new URL(request.url), v = u.searchParams.get("vertical") || "";
  if (!V[v]) return J({ error: "pick a trade" }, 400);
  const days = Math.min(90, Math.max(1, +u.searchParams.get("days") || 30)), since = Date.now() - days * 86400000;
  const rules = rulesFor(env, v), floor = rules.min_payout, list = V[v].zips;
  let rows = [];
  try {
    rows = (await db.prepare(`SELECT zip, COUNT(*) pings, SUM(payout IS NOT NULL) priced, SUM(payout >= ?3) good, MAX(payout) best, AVG(payout) avg, SUM(accepted) bids, MAX(ts) last
      FROM cs_log WHERE vertical = ?1 AND step = 'ping' AND ts >= ?2 AND reason NOT LIKE 'shared%' AND reason NOT IN ('pricing','zip_not_on_list','paused','not_configured')
      GROUP BY zip ORDER BY best DESC NULLS LAST, pings DESC LIMIT 3000`).bind(v, since, floor).all()).results || [];
  } catch (e) { return J({ error: String(e) }, 500); }
  const won = {};
  try { for (const r of (await db.prepare(`SELECT zip, COUNT(*) n FROM cs_log WHERE vertical = ?1 AND step = 'accept' AND accepted = 1 AND ts >= ?2 GROUP BY zip`).bind(v, since).all()).results || []) won[r.zip] = r.n; } catch {}
  const zips = rows.map((r) => ({ zip: r.zip, state: stateOf(r.zip), pings: r.pings, priced: r.priced || 0, good: r.good || 0, best: r.best, avg: r.avg == null ? null : Math.round(r.avg * 100) / 100, bids: r.bids || 0, won: won[r.zip] || 0, last: r.last, on_list: list ? list.has(r.zip) : null }));
  const st = {}; for (const z of zips) { const s = st[z.state] || (st[z.state] = { state: z.state, zips: 0, pings: 0, priced: 0, good: 0, best: 0 }); s.zips++; s.pings += z.pings; s.priced += z.priced; s.good += z.good; s.best = Math.max(s.best, z.best || 0); }
  const goodOff = zips.filter((z) => z.good > 0 && z.on_list === false).length;
  return J({ trade: v, name: rules.name, days, floor, list_size: list ? list.size : 0, list_on: rules.zip_filter, zips, states: Object.values(st).sort((a, b) => b.good - a.good || b.priced - a.priced),
    summary: { zips_seen: zips.length, zips_priced: zips.filter((z) => z.priced).length, zips_good: zips.filter((z) => z.good).length, good_not_on_list: goodOff } });
}
