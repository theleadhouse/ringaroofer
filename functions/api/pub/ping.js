/** POST /api/pub/ping (also /v1/ping) — publisher sends a lead without name/phone/email; we ask our buyers and answer with our bid. See /app/docs/.
 *  Every ping we receive with a valid key gets a ping_id and a row in the ping log, including the ones we refuse before asking any buyer,
 *  so the publisher's counts and ours always match (except rate-limit refusals, which are not stored). */
import { gate, ageCheck, mapFields, rulesOf } from "../../_lib/rules.js";
import { dailySummary } from "../../_lib/alerts.js";
import { J, S, body, auth, normPing, payoutFor, safeReason } from "../../_lib/pubs.js";
import { pingAll, pubRoute } from "../../_lib/buyers.js";
import { zipPlace } from "../../_lib/sbb.js";
import { rate, dupe } from "../../_lib/guard.js";
export const onRequestOptions = () => new Response(null, { headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Methods": "POST" } });

export async function onRequestPost({ request, env, waitUntil }) {
  const d0 = await body(request); if (!d0) return J({ status: "error", reason: "send JSON" }, 400);
  const { pub, err } = await auth(env, request, d0); if (err) return err;
  if (waitUntil) waitUntil(dailySummary(env));
  const db = env.LEADS_DB, test = pub.mode !== "live", id = "P-" + crypto.randomUUID().replace(/-/g, "").slice(0, 20);
  const d = mapFields(pub, d0);   // their field names -> ours (set per publisher)

  // refused before any buyer is asked: still logged, still gets a ping_id
  const early = async (reason, lead) => {
    const l = lead || { vertical: S(d.vertical, 20).toLowerCase(), zip: S(d.zip, 5), state: S(d.state, 2).toUpperCase(), project: S(d.project, 30), sub_id: S(d.sub_id, 60),
      landing_page: S(d.landing_page_url, 400), xxTrustedFormCertUrl: S(d.trustedform_cert_url, 300), consent_text: S(d.tcpa_consent_text, 3000) };
    try {
      await db.prepare(`INSERT INTO pubpings (id, pub_id, ts, test, lead, offers, top, payout, status, reason) VALUES (?1,?2,?3,?4,?5,'[]',0,0,'rejected',?6)`)
        .bind(id, pub.id, Date.now(), test ? 1 : 0, JSON.stringify(l), reason).run();
    } catch (e) { console.log("ping log", String(e)); }
    return J({ status: "rejected", ping_id: id, reason, test });
  };

  const lim = await rate(db, pub); if (lim) return J({ status: "rejected", reason: lim.reason, retry_after: lim.retry_after, test }, lim.code || 200);
  const n = normPing(d); if (n.reason) return early(n.reason);
  const lead = n.lead;
  if (!(pub.verticals || "roofing").split(",").includes(lead.vertical)) return early(`not approved for ${lead.vertical}`, lead);
  const ph = /^[a-f0-9]{64}$/i.test(S(d.phone_hash, 64)) ? S(d.phone_hash, 64).toLowerCase() : "";
  const dp = await dupe(db, ph, "", test); if (dp) return early(dp, lead);
  if (!lead.city || !lead.state) { const pl = await zipPlace(lead.zip); if (pl) { lead.city = lead.city || pl.city; lead.state = lead.state || pl.state; } }
  if (!lead.state) return early("unknown zip", lead);
  const g = gate(pub, lead.state, lead.sub_id) || ageCheck(pub, d.lead_created_at); if (g) return early(g, lead);

  lead.source = "publisher"; lead.source_site = `pub:${pub.name}`; lead.pub_id = pub.id;
  const P = await pingAll(env, lead, (await pubRoute(env, pub)).opts);   // test → mapped buyers' Test buyers (or Demo Buyer); live → mapped live buyers
  const R = rulesOf(pub);
  let minMiss = false;
  if (R.min_bid > 0 && P.offers.length && P.offers[0].price < R.min_bid) { minMiss = true; P.attempts.push({ buyer: "rules", name: "Your minimum bid", stage: "skip", status: "skipped", price: 0, error: `best bid $${P.offers[0].price} is below this publisher's minimum $${R.min_bid}` }); P.offers = []; }
  const top = P.offers.length ? P.offers[0].price : 0, payout = top ? payoutFor(pub, top) : 0;
  const accepted = P.offers.length > 0 && payout > 0;
  const reason = accepted ? "" : minMiss ? "below your minimum price" : P.offers.length ? "below your fixed payout" : (P.attempts.map((a) => a.error).filter(Boolean)[0] || "no buyer for this lead");   // internal reason (ping log); the publisher gets safeReason()
  await db.prepare(`INSERT INTO pubpings (id, pub_id, ts, test, lead, offers, top, payout, status, reason) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)`)
    .bind(id, pub.id, Date.now(), test ? 1 : 0, JSON.stringify(lead), JSON.stringify(P.attempts.map((a) => ({ ...a, req: a.req, raw: a.raw }))), top, payout, accepted ? "open" : "rejected", reason).run();
  if (!accepted) return J({ status: "rejected", ping_id: id, reason: test ? `${safeReason(reason, "ping")} (test)` : (minMiss ? "below your minimum price" : "no buyer for this lead"), test });
  return J({ status: "accepted", ping_id: id, payout, currency: "USD", expires_in: 120, test });
}
