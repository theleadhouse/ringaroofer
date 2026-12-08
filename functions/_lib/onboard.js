/** Publisher onboarding checklist — what must be true before a publisher can go LIVE.
 *  Stored per publisher in publishers.onboard (JSON {item: {done, by, ts, note}}). Some items are proven by data (auto), the rest are ticked by an admin. */
export const STEPS = [
  { id: "agreement", label: "Agreement signed", hint: "Terms / IO signed by both sides (payout, Net terms, returns, consent rules).", req: true },
  { id: "mapped", label: "Buyer mapped", hint: "\"Sell only to\" is set (e.g. loanbright).", auto: true, req: true },
  { id: "spec_sent", label: "API key + docs delivered", hint: "Sent with a one-time key link (proven when they open it).", auto: true },
  { id: "test_pass", label: "Test pings pass the buyer's rules", hint: "At least 5 test leads sold to the mapped Test buyer, and their last 20 test pings have no failed field checks.", auto: true, req: true },
  { id: "consent_ok", label: "Landing page + consent reviewed", hint: "Their form names HomeProRadar and partners, TrustedForm on the page, homeowner question present. Note the URL.", req: true },
  { id: "buyer_approved", label: "Buyer approved their pages", hint: "LoanBright (or the mapped buyer) approved the landing page and consent in writing.", req: true },
  { id: "reconciled", label: "Numbers match their system", hint: "Their report (pings, bids, sold, unsold) matches our ping log for the same dates. Upload it in the Ping log.", req: true },
  { id: "portal", label: "Portal access given", hint: "Optional: invite them to the partner portal once numbers match.", auto: true },
];
const J = (s, d) => { try { return JSON.parse(s || ""); } catch { return d; } };

/** Evidence from data for the auto steps. */
export async function evidence(db, pub) {
  const ev = {};
  ev.mapped = { ok: !!String(pub.buyers || "").trim(), detail: pub.buyers ? `sells only to ${pub.buyers}` : "not set" };
  let sh = null; try { sh = await db.prepare("SELECT COUNT(*) n, MAX(used_ts) used FROM key_shares WHERE pub_id=?1").bind(pub.id).first(); } catch {}
  ev.spec_sent = { ok: !!(sh && sh.used), detail: sh && sh.used ? "key link opened " + new Date(sh.used).toISOString().slice(0, 16).replace("T", " ") + " UTC" : sh && sh.n ? "link created, not opened yet" : "no key link yet" };
  const rows = (await db.prepare("SELECT offers, sold FROM pubpings WHERE pub_id=?1 AND test=1 ORDER BY ts DESC LIMIT 20").bind(pub.id).all()).results || [];
  const soldM = await db.prepare("SELECT COUNT(*) n FROM pubpings WHERE pub_id=?1 AND test=1 AND sold=1 AND offers LIKE '%\"buyer\":\"test:%'").bind(pub.id).first();
  let failed = 0; for (const r of rows) for (const a of J(r.offers, [])) if ((a.checks || []).some((c) => !c.ok)) { failed++; break; }
  const n = (soldM && soldM.n) || 0;
  ev.test_pass = { ok: n >= 5 && failed === 0, detail: `${n} test leads sold to the Test buyer · ${failed} of the last ${rows.length} test pings had failed checks` };
  let u = null; try { u = await db.prepare("SELECT COUNT(*) n FROM users WHERE pub_id=?1 AND status='active'").bind(pub.id).first(); } catch {}
  ev.portal = { ok: !!(u && u.n), detail: u && u.n ? "portal login active" : "no portal login" };
  return ev;
}
/** Full checklist state: manual ticks + auto evidence. */
export async function checklist(db, pub) {
  const saved = J(pub.onboard, {}), ev = await evidence(db, pub);
  const items = STEPS.map((s) => {
    const m = saved[s.id] || {}, e = ev[s.id];
    const done = s.id === "mapped" || s.id === "portal" ? !!(e && e.ok) : !!m.done || (s.id === "spec_sent" && !!(e && e.ok));
    return { ...s, done, by: m.by || "", ts: m.ts || 0, note: m.note || "", evidence: e ? e.detail : "", evidence_ok: e ? e.ok : null };
  });
  const missing = items.filter((i) => i.req && !i.done).map((i) => i.label);
  return { items, done: items.filter((i) => i.done).length, total: items.length, ready: missing.length === 0, missing };
}
