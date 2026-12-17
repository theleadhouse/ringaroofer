import { mapFields } from "../../_lib/rules.js";
import { verifyCert } from "../../_lib/trustedform.js";
import { alert } from "../../_lib/alerts.js";
/** POST /api/pub/post — publisher sends the full lead for an accepted ping; we sell it to the best buyer and answer accepted/rejected. */
import { J, S, body, auth, safeReason, payoutFor } from "../../_lib/pubs.js";
import { postBest, envWith, pubRoute } from "../../_lib/buyers.js";
import { logLead, phoneHash, emailHash, suppressed } from "../../_lib/leadlog.js";
import { quality } from "../../_lib/guard.js";
export const onRequestOptions = () => new Response(null, { headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Methods": "POST" } });
export async function onRequestPost({ request, env }) {
  const d0 = await body(request); if (!d0) return J({ status: "error", reason: "send JSON" }, 400);
  const { pub, err } = await auth(env, request, d0); if (err) return err;
  const d = mapFields(pub, d0);
  const db = env.LEADS_DB, pid = S(d.ping_id, 40);
  const pp = pid && await db.prepare("SELECT * FROM pubpings WHERE id=?1 AND pub_id=?2").bind(pid, pub.id).first();
  if (!pp) return J({ status: "rejected", reason: "unknown ping_id" });
  if (pp.status !== "open") return J({ status: "rejected", reason: `ping already ${pp.status}` });
  if (Date.now() - pp.ts > 150000) { await db.prepare("UPDATE pubpings SET status='expired' WHERE id=?1").bind(pid).run(); return J({ status: "rejected", reason: "ping expired (post within 2 minutes)" }); }
  const phone = S(d.phone, 20).replace(/\D/g, "").replace(/^1(?=\d{10}$)/, ""), email = S(d.email, 120).toLowerCase();
  const fn = S(d.first_name, 60), ln = S(d.last_name, 60);
  const bad = !fn || !ln ? "first_name and last_name are required" : !/^[2-9]\d{2}[2-9]\d{6}$/.test(phone) ? "phone must be a valid 10-digit US number"
    : !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email) ? "email is invalid"
    : ["roofing", "hvac", "plumbing", "pest"].includes(JSON.parse(pp.lead).vertical) && !/\d/.test(S(d.address, 120)) ? "address (street address of the job) is required for " + JSON.parse(pp.lead).vertical : "";
  if (bad) return J({ status: "rejected", reason: bad });
  const dup = await db.prepare("SELECT id FROM leads WHERE phone=?1 AND ts>?2 AND test=?3 LIMIT 1").bind(phone, Date.now() - 30 * 86400000, pp.test).first();
  const lead = { ...JSON.parse(pp.lead), first_name: fn, last_name: ln, phone, email, address: S(d.address, 120), lead_id: crypto.randomUUID(), publisher: pub.name };
  if (d.trustedform_cert_url) lead.xxTrustedFormCertUrl = S(d.trustedform_cert_url, 300);
  const pingAttempts = JSON.parse(pp.offers || "[]");
  const finish = async (sale, payout, reason) => {
    const all = [...pingAttempts, ...(sale.attempts || []).filter((a) => a.stage === "post" || a.stage === "verify")];
    await logLead(env, lead, { ...sale, attempts: all, reason }, { test: !!pp.test, source: "publisher", publisher: pub.name, payout });
    // keep the ping log complete: ping answers + TrustedForm + post answers (no contact details are stored here)
    const slim = all.map((a) => ({ buyer: a.buyer, name: a.name, live: a.live, stage: a.stage, status: a.status, price: a.price, ms: a.ms, error: a.error, simulated: a.simulated, checks: a.checks }));
    await db.prepare("UPDATE pubpings SET status=?2, sold=?3, lead_id=?4, reason=?5, offers=?6 WHERE id=?1").bind(pid, sale.sold ? "sold" : "rejected", sale.sold ? 1 : 0, lead.lead_id, reason || "", JSON.stringify(slim)).run();
    try { const why = await quality(db, pub); if (why) await alert(env, "autopause:" + pub.id, `${pub.name} was auto-paused`, `${pub.name}: ${why}. Open the Ping log to see the rejected posts, then switch them back on when fixed.`, 0); } catch (e) { console.log("quality", String(e)); }
  };
  if (await suppressed(db, await phoneHash(phone), await emailHash(email))) { await finish({ sold: false, attempts: [] }, 0, "consumer opted out"); return J({ status: "rejected", reason: "consumer opted out" }); }
  if (dup) { await finish({ sold: false, attempts: [] }, 0, "duplicate phone in last 30 days"); return J({ status: "rejected", reason: "duplicate phone in last 30 days" }); }
  // TrustedForm: certificate must be real, made by this consumer (phone/email match), and gets stored in our account for 5 years
  const tf = await verifyCert(env, { cert: lead.xxTrustedFormCertUrl, phone, email, reference: lead.lead_id, vendor: pub.name });
  const tfAttempt = { buyer: "trustedform", name: "TrustedForm", stage: "verify", status: tf.ran ? (tf.ok ? "verified" : "failed") : "skipped", price: 0, error: tf.ok ? "" : tf.note,
    checks: tf.ran ? [{ field: "certificate found", ok: tf.status === 200, need: "real, unexpired certificate" }, { field: "phone matches", ok: tf.phone_match === true, need: "phone typed on the form" }, { field: "email matches", ok: tf.email_match === true, need: "email typed on the form" }] : [] };
  if (tf.ran && !tf.ok) {
    await finish({ sold: false, attempts: [tfAttempt] }, 0, tf.note);
    if (tf.error) await alert(env, "tf-error", "TrustedForm check failing", `${tf.note}. Publisher posts are being refused until this is fixed.`, 60);
    return J({ status: "rejected", reason: safeReason(tf.note, "post") + (pp.test ? " (test)" : "") });
  }
  const offers = pingAttempts.filter((a) => a.stage === "ping" && a.ok).sort((x, y) => y.price - x.price);
  const env2 = envWith(env, (await pubRoute(env, { ...pub, mode: pp.test ? "test" : "live" })).modes);   // a test/uat ping is never posted to a live buyer
  const sale = await postBest(env2, lead, offers, [tfAttempt]);
  if (sale.sold) {
    // Price guard: the buyer's ping bid is a commitment, but if a buyer ever accepts at a lower price (or a fallback buyer takes it), the publisher's
    // payout is capped to their share of what we actually receive, so we never pay out more than we earn. Normally payout = what we promised at ping.
    const sold = +sale.price || 0, payout = sold > 0 && sold < pp.top ? Math.min(pp.payout, payoutFor(pub, sold)) : pp.payout;
    if (payout !== pp.payout) sale.attempts.push({ buyer: "rules", name: "Price guard", stage: "post", status: "adjusted", price: sold, error: `buyer accepted at $${sold} (ping bid $${pp.top}); payout $${pp.payout} -> $${payout}` });
    await finish(sale, payout, "");
    await db.prepare("UPDATE pubpings SET payout=?2 WHERE id=?1").bind(pid, payout).run();
    return J({ status: "accepted", payout, currency: "USD", lead_id: lead.lead_id, test: !!pp.test });
  }
  const why = sale.attempts.map((a) => a.error).filter(Boolean)[0] || "rejected by buyer";
  await finish(sale, 0, why);
  return J({ status: "rejected", reason: safeReason(why, "post") + (pp.test ? " (test)" : "") });
}
