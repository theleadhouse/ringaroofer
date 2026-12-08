/**
 * Publisher traffic log (admin only): every pre-ping, ping and post from one publisher, with each buyer's answer and the field checks.
 *   GET /api/admin/pubpings?pub=<id|all>&from=YYYY-MM-DD&to=YYYY-MM-DD   (US Eastern, default today)   &format=csv for a download
 *   &mode=test|live to filter · &full=1 returns every row (for reconciling against a partner's report)
 * No contact details are returned (pings never carry them; posts are summarised as sold/rejected + reason).
 */
import { isAdmin } from "../../_lib/session.js";
import { range } from "../../_lib/range.js";
import { init } from "../../_lib/leadlog.js";

const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const r2 = (v) => Math.round((+v || 0) * 100) / 100;
const parse = (s, d) => { try { return JSON.parse(s || ""); } catch { return d; } };

export async function onRequestGet({ request, env }) {
  if (!(await isAdmin(request, env))) return J({ error: "locked" }, 401);
  const db = env.LEADS_DB; if (!db) return J({ error: "no_db" }, 503);
  await init(db);
  const u = new URL(request.url), R = range(u), pid = (u.searchParams.get("pub") || "").slice(0, 40);
  const ALL = pid === "all", md = u.searchParams.get("mode"), tf = md === "test" ? " AND test=1" : md === "live" ? " AND test=0" : "";
  const names = Object.fromEntries(((await db.prepare("SELECT id, name FROM publishers").all()).results || []).map((p) => [p.id, p.name]));
  const pub = ALL ? { id: "all", name: "All publishers", mode: "", verticals: "", buyers: "" }
    : await db.prepare("SELECT id, name, mode, verticals, buyers, share, fixed, daily_cap, hourly_cap, rpm FROM publishers WHERE id=?1").bind(pid).first();
  if (!pub) return J({ error: "unknown publisher" }, 404);
  const W = ALL ? "1=1" : "pub_id=?3";
  const pings = (await db.prepare(`SELECT id, pub_id, ts, test, lead, offers, top, payout, status, reason, sold, lead_id, returned FROM pubpings WHERE ${W} AND ts>=?1 AND ts<?2${tf} ORDER BY ts DESC LIMIT 10000`)
    .bind(...(ALL ? [R.since, R.until] : [R.since, R.until, pid])).all()).results || [];
  let pre = [];
  try { pre = (await db.prepare(`SELECT ts, test, vertical, zip, state, ok, reason FROM prepings WHERE ${W} AND ts>=?1 AND ts<?2${tf} ORDER BY ts DESC LIMIT 10000`).bind(...(ALL ? [R.since, R.until] : [R.since, R.until, pid])).all()).results || []; } catch {}

  const rows = pings.map((p) => {
    const l = parse(p.lead, {}), at = parse(p.offers, []);
    return {
      ts: p.ts, ping_id: p.id, publisher: names[p.pub_id] || p.pub_id, test: !!p.test, vertical: l.vertical || "", zip: l.zip || "", city: l.city || "", state: l.state || "", project: l.project || "",
      material: l.material || "", sub_id: l.sub_id || "", landing_page: l.landing_page || "", trustedform: l.xxTrustedFormCertUrl || "",
      consent_ok: /homeproradar/i.test(l.consent_text || ""), status: p.status, reason: p.reason || "", top: r2(p.top), payout: r2(p.payout), sold: !!p.sold, returned: !!p.returned, lead_id: p.lead_id || "",
      buyers: at.map((a) => ({ name: a.name, stage: a.stage, status: a.status, price: r2(a.price), ms: a.ms || 0, error: a.error || "", simulated: !!a.simulated, live: !!a.live,
        checks: (a.checks || []).map((c) => ({ field: c.field, ok: !!c.ok, need: c.need })) })),
    };
  });

  const n = (f) => rows.filter(f).length;
  const reasons = {};
  for (const r of rows) if (r.status === "rejected" && !r.lead_id) reasons[r.reason || "no reason"] = (reasons[r.reason || "no reason"] || 0) + 1;
  const postRej = {};
  for (const r of rows) if (r.lead_id && !r.sold) postRej[r.reason || "rejected by buyer"] = (postRej[r.reason || "rejected by buyer"] || 0) + 1;
  const bids = rows.filter((r) => r.top > 0);
  const summary = {
    prepings: pre.length, prepings_ok: pre.filter((p) => p.ok).length,
    pings: rows.length, accepted: n((r) => r.status !== "rejected" || !!r.lead_id), rejected: n((r) => r.status === "rejected" && !r.lead_id),
    posted: n((r) => !!r.lead_id), sold: n((r) => r.sold), post_rejected: n((r) => r.lead_id && !r.sold), expired: n((r) => r.status === "expired"), open: n((r) => r.status === "open"),
    returned: n((r) => r.returned), avg_bid: bids.length ? r2(bids.reduce((s, r) => s + r.top, 0) / bids.length) : 0,
    revenue_live: r2(rows.filter((r) => r.sold && !r.test && !r.returned).reduce((s, r) => s + r.top, 0)),
    owed_live: r2(rows.filter((r) => r.sold && !r.test && !r.returned).reduce((s, r) => s + r.payout, 0)),
    test_pings: n((r) => r.test), live_pings: n((r) => !r.test),
    ping_reasons: Object.entries(reasons).sort((a, b) => b[1] - a[1]), post_reasons: Object.entries(postRej).sort((a, b) => b[1] - a[1]),
    preping_reasons: Object.entries(pre.filter((p) => !p.ok).reduce((m, p) => ((m[p.reason || "no reason"] = (m[p.reason || "no reason"] || 0) + 1), m), {})).sort((a, b) => b[1] - a[1]),
  };

  if (u.searchParams.get("format") === "csv") {
    const esc = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
    const head = ["time_utc", "ping_id", "publisher", "test", "vertical", "zip", "city", "state", "project", "sub_id", "status", "reason", "our_bid", "their_payout", "posted", "sold", "returned", "buyers"];
    const lines = rows.map((r) => [new Date(r.ts).toISOString(), r.ping_id, r.publisher, r.test ? 1 : 0, r.vertical, r.zip, r.city, r.state, r.project, r.sub_id, r.status, r.reason, r.top, r.payout,
      r.lead_id ? 1 : 0, r.sold ? 1 : 0, r.returned ? 1 : 0, r.buyers.map((b) => `${b.name} ${b.stage} ${b.status}${b.price ? " $" + b.price : ""}${b.error ? " (" + b.error + ")" : ""}`).join(" | ")].map(esc).join(","));
    return new Response([head.join(","), ...lines].join("\n"), { headers: { "Content-Type": "text/csv", "Content-Disposition": `attachment; filename="${pub.name.replace(/\W+/g, "_")}_pings_${R.from}_${R.to}.csv"`, "Cache-Control": "no-store" } });
  }
  if (u.searchParams.get("full") === "1") return J({ publisher: pub, from: R.from, to: R.to, summary, rows: rows.map((r) => ({ ping_id: r.ping_id, ts: r.ts, test: r.test, status: r.status, sold: r.sold, posted: !!r.lead_id, top: r.top, payout: r.payout, returned: r.returned, zip: r.zip, reason: r.reason })) });
  return J({ publisher: pub, from: R.from, to: R.to, summary, rows: rows.slice(0, 500), total_rows: rows.length });
}
