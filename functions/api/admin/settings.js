/**
 * Dashboard settings (X-Admin-Key). GET: buyers with mode + publishers with stats.
 * POST {action}: buyer_mode {id, mode: paused|test|live} · buyer_min {id, min} ·
 *   pub_create {name, email, share, fixed, verticals, daily_cap} · pub_update {id, mode, share, fixed, daily_cap, verticals} · pub_rotate {id}
 */
import { init, phoneHash, emailHash } from "../../_lib/leadlog.js";
import { scores, Q } from "../../_lib/guard.js";
import { BUYERS, loadModes, liveBlock, byId } from "../../_lib/buyers.js";
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
import { isAdmin, currentUser, audit } from "../../_lib/session.js";
import { switchState, setSwitch } from "../../_lib/switches.js";
import { checklist, evidence, STEPS } from "../../_lib/onboard.js";
import { rulesOf, cleanRules } from "../../_lib/rules.js";
import { tfReady } from "../../_lib/trustedform.js";
import { circuitState } from "../../_lib/buyers.js";
import { mailReady } from "../../_lib/session.js";
import { alert } from "../../_lib/alerts.js";
import { sha } from "../../_lib/leadlog.js";
const authed = isAdmin;
const newKey = () => "rx_" + crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
async function state(env) {
  const db = env.LEADS_DB, modes = await loadModes(env);
  const buyers = BUYERS.map((b) => ({ id: b.id, name: b.name, verticals: b.verticals, connected: b.configured(env), mode: b.configured(env) ? modes[b.id] : "off",
    live_block: liveBlock(b, env), min: parseFloat(modes["min:" + b.id] || env[`${b.id.toUpperCase()}_MIN_PRICE`] || "0") || 0 }));
  const pubs = (await db.prepare("SELECT * FROM publishers ORDER BY created DESC").all()).results;
  const since = Date.now() - 30 * 86400000;
  const st = (await db.prepare(`SELECT pub_id, COUNT(*) pings, SUM(status<>'rejected' OR lead_id IS NOT NULL) bids, SUM(lead_id IS NOT NULL) posts, SUM(sold) sold,
    SUM(CASE WHEN sold=1 AND test=0 THEN payout ELSE 0 END) owed, SUM(CASE WHEN sold=1 THEN payout ELSE 0 END) payout_all, AVG(CASE WHEN payout>0 THEN payout END) avg_bid
    FROM pubpings WHERE ts>?1 GROUP BY pub_id`).bind(since).all()).results;
  const S = Object.fromEntries(st.map((r) => [r.pub_id, r])), QS = await scores(db);
  const opt = await db.prepare("SELECT COUNT(*) n, MAX(ts) last FROM suppress").first();
  const cons = await db.prepare("SELECT COUNT(*) n, MIN(ts) first FROM consent").first();
  let access = []; try { access = (await db.prepare("SELECT id, ts, name, company, email, phone, role, verticals, volume, website, message, status FROM access_requests ORDER BY ts DESC LIMIT 50").all()).results; } catch {}
  return { switches: await switchState(env), access, buyers, quality_rule: Q, optouts: opt || {}, consent: cons || {}, encrypted: !!env.DATA_KEY,
    publishers: await Promise.all(pubs.map(async (p) => { const { key, onboard, ...rest } = p; let recon = null; try { recon = (JSON.parse(onboard || "{}").reconciled || {}).summary || null; } catch {}
      let today = null; try { today = await db.prepare("SELECT COUNT(*) pings, SUM(sold) sold, SUM(CASE WHEN sold=1 AND test=0 THEN payout ELSE 0 END) owed FROM pubpings WHERE pub_id=?1 AND ts>?2").bind(p.id, Date.now() - 86400000).first(); } catch {}
      return { ...rest, rules: rulesOf(p), key_hint: key.slice(0, 8) + "…" + key.slice(-4), stats: { ...(S[p.id] || {}), ...(QS[p.id] || {}) }, last24: today || {}, onboarding: await checklist(db, p), recon }; })),
    default_rules: await (async () => { try { const r = await db.prepare("SELECT v FROM settings WHERE k='rules:default'").first(); return r ? JSON.parse(r.v) : cleanRules({ max_age_min: 15 }); } catch { return cleanRules({ max_age_min: 15 }); } })(),
    protection: { trustedform: tfReady(env), alerts_email: mailReady(env), alert_to: env.ALERT_EMAIL || "all admins", circuits: await circuitState(env) } };
}
export async function onRequestGet({ request, env }) {
  if (!(await authed(request, env))) return J({ error: "locked" }, 401);
  if (!env.LEADS_DB) return J({ error: "no_db" }, 503);
  await init(env.LEADS_DB); return J(await state(env));
}
export async function onRequestPost({ request, env }) {
  if (!(await authed(request, env))) return J({ error: "locked" }, 401);
  if (!env.LEADS_DB) return J({ error: "no_db" }, 503);
  const db = env.LEADS_DB; await init(db);
  let d; try { d = await request.json(); } catch { return J({ error: "bad json" }, 400); }
  const set = (k, v) => db.prepare("INSERT OR REPLACE INTO settings (k, v) VALUES (?1, ?2)").bind(k, String(v)).run();
  if (d.action === "switch") {
    const u = await currentUser(request, env);
    if (!(await setSwitch(env, String(d.key || ""), !!d.on, u ? u.email : "admin", d.note))) return J({ error: "unknown switch" }, 400);
    await audit(db, request, u, "switch", `${d.key} -> ${d.on ? "ON" : "OFF"}${d.note ? " · " + String(d.note).slice(0, 100) : ""}`);
  } else if (d.action === "buyer_mode") {
    const b = byId(d.id); if (!b || b.internal) return J({ error: "unknown buyer" }, 400);
    if (!["paused", "test", "live"].includes(d.mode)) return J({ error: "mode must be paused, test or live" }, 400);
    if (d.mode === "live") { const why = liveBlock(b, env); if (why) return J({ error: `${b.name} can't go live yet: ${why}` }, 400); }
    await set(`mode:${b.id}`, d.mode);
  } else if (d.action === "buyer_min") {
    const b = byId(d.id); if (!b) return J({ error: "unknown buyer" }, 400); await set(`min:${b.id}`, Math.max(0, parseFloat(d.min) || 0));
  } else if (d.action === "pub_create") {
    const name = String(d.name || "").trim().slice(0, 60); if (!name) return J({ error: "name required" }, 400);
    const id = "pub_" + crypto.randomUUID().slice(0, 8), key = newKey();
    await db.prepare(`INSERT INTO publishers (id, name, email, key, mode, share, fixed, verticals, daily_cap, created, note, rpm, hourly_cap) VALUES (?1,?2,?3,?4,'test',?5,?6,?7,?8,?9,?10,?11,?12)`)
      .bind(id, name, String(d.email || "").slice(0, 120), key, Math.min(0.95, Math.max(0.05, parseFloat(d.share) || 0.7)), Math.max(0, parseFloat(d.fixed) || 0),
        String(d.verticals || "roofing").toLowerCase().replace(/[^a-z,]/g, "") || "roofing", Math.max(0, parseInt(d.daily_cap, 10) || 0), Date.now(), String(d.note || "").slice(0, 200),
        d.rpm != null && d.rpm !== "" ? Math.max(0, parseInt(d.rpm, 10) || 0) : 60, Math.max(0, parseInt(d.hourly_cap, 10) || 0)).run();
    if (d.buyers) await db.prepare("UPDATE publishers SET buyers=?2 WHERE id=?1").bind(id, String(d.buyers).toLowerCase().replace(/[^a-z,]/g, "")).run();
    { const dr = await db.prepare("SELECT v FROM settings WHERE k='rules:default'").first(); await db.prepare("UPDATE publishers SET rules=?2 WHERE id=?1").bind(id, dr ? dr.v : JSON.stringify(cleanRules({ max_age_min: 15 }))).run(); }   // new publishers start with the default rules
    return J({ ok: true, id, key, ...(await state(env)) });
  } else if (d.action === "pub_update") {
    const p = await db.prepare("SELECT * FROM publishers WHERE id=?1").bind(d.id).first(); if (!p) return J({ error: "unknown publisher" }, 400);
    const mode = ["paused", "test", "live"].includes(d.mode) ? d.mode : p.mode;
    if (mode === "live" && p.mode !== "live") {   // never live until the onboarding checklist is complete (an override needs a written reason and is audited)
      const ck = await checklist(db, p);
      if (!ck.ready && !(d.force && String(d.reason || "").trim().length >= 10)) return J({ error: "Not ready for LIVE. Still missing: " + ck.missing.join(", "), missing: ck.missing }, 400);
      if (!ck.ready) await audit(db, request, await currentUser(request, env), "publisher LIVE override", `${p.name}: ${String(d.reason).slice(0, 200)} (missing ${ck.missing.join(", ")})`);
      if (!String(p.buyers || "").trim() && !(d.buyers && String(d.buyers).trim())) return J({ error: "Set 'Sell only to' before going LIVE." }, 400);
    }
    const int = (v, cur) => (v != null && v !== "" ? Math.max(0, parseInt(v, 10) || 0) : cur);
    await db.prepare("UPDATE publishers SET mode=?2, share=?3, fixed=?4, daily_cap=?5, verticals=?6, rpm=?7, hourly_cap=?8, paused_reason=?9 WHERE id=?1").bind(p.id, mode,
      d.share != null ? Math.min(0.95, Math.max(0.05, parseFloat(d.share) || p.share)) : p.share, d.fixed != null ? Math.max(0, parseFloat(d.fixed) || 0) : p.fixed,
      int(d.daily_cap, p.daily_cap), d.verticals ? String(d.verticals).toLowerCase().replace(/[^a-z,]/g, "") : p.verticals,
      int(d.rpm, p.rpm == null ? 60 : p.rpm), int(d.hourly_cap, p.hourly_cap || 0), mode === "paused" ? (d.mode ? "paused on dashboard" : p.paused_reason) : null).run();
    if (d.buyers != null && !String(d.buyers).replace(/[^a-z]/gi, "") && mode === "live") return J({ error: "A LIVE publisher must keep at least one buyer. Pause it first." }, 400);
    if (d.buyers != null) await db.prepare("UPDATE publishers SET buyers=?2 WHERE id=?1").bind(p.id, String(d.buyers).toLowerCase().replace(/[^a-z,]/g, "")).run();
  } else if (d.action === "pub_rules") {
    const p = await db.prepare("SELECT * FROM publishers WHERE id=?1").bind(d.id).first(); if (!p) return J({ error: "unknown publisher" }, 400);
    const r = cleanRules(d.rules || {}); await db.prepare("UPDATE publishers SET rules=?2 WHERE id=?1").bind(p.id, JSON.stringify(r)).run();
    await audit(db, request, await currentUser(request, env), "publisher rules", `${p.name}: ${JSON.stringify(r).slice(0, 250)}`);
  } else if (d.action === "rules_default") {
    const r = cleanRules(d.rules || {}); await set("rules:default", JSON.stringify(r));
    await audit(db, request, await currentUser(request, env), "default rules", JSON.stringify(r).slice(0, 250));
    if (d.apply_to) { const p = await db.prepare("SELECT id, name FROM publishers WHERE id=?1").bind(d.apply_to).first(); if (p) await db.prepare("UPDATE publishers SET rules=?2 WHERE id=?1").bind(p.id, JSON.stringify(r)).run(); }
  } else if (d.action === "alert_test") {
    if (!mailReady(env)) return J({ error: "Email sending is not set up (RESEND_API_KEY / AUTH_FROM)." }, 400);
    const sent = await alert(env, "test:" + Date.now(), "Test alert", "This is a test alert from the Radar console. Alerts come here when a publisher is auto-paused, a buyer stops answering, or TrustedForm checks fail, plus a daily summary after 8 AM ET.", 0);
    return J({ ok: true, sent, ...(await state(env)) });
  } else if (d.action === "pub_check") {
    const p = await db.prepare("SELECT * FROM publishers WHERE id=?1").bind(d.id).first(); if (!p) return J({ error: "unknown publisher" }, 400);
    const st = STEPS.find((s) => s.id === d.item); if (!st || st.id === "mapped" || st.id === "portal") return J({ error: "that step is checked automatically" }, 400);
    if (d.done && st.id === "test_pass") { const ev = await evidence(db, p); if (!ev.test_pass.ok) return J({ error: "Not yet: " + ev.test_pass.detail }, 400); }
    const ob = (() => { try { return JSON.parse(p.onboard || "{}"); } catch { return {}; } })(), u = await currentUser(request, env);
    ob[st.id] = { ...(ob[st.id] || {}), done: !!d.done, by: u ? u.email : "admin", ts: Date.now(), note: String(d.note == null ? (ob[st.id] || {}).note || "" : d.note).slice(0, 300) };
    await db.prepare("UPDATE publishers SET onboard=?2 WHERE id=?1").bind(p.id, JSON.stringify(ob)).run();
    await audit(db, request, u, "onboarding", `${p.name}: ${st.label} -> ${d.done ? "done" : "not done"}${d.note ? " · " + String(d.note).slice(0, 80) : ""}`);
  } else if (d.action === "pub_recon") {
    const p = await db.prepare("SELECT * FROM publishers WHERE id=?1").bind(d.id).first(); if (!p) return J({ error: "unknown publisher" }, 400);
    const s = d.summary || {}, ob = (() => { try { return JSON.parse(p.onboard || "{}"); } catch { return {}; } })(), u = await currentUser(request, env);
    const clean = { from: String(s.from || ""), to: String(s.to || ""), theirs: +s.theirs || 0, ours: +s.ours || 0, matched: +s.matched || 0, mismatched: +s.mismatched || 0, only_theirs: +s.only_theirs || 0, only_ours: +s.only_ours || 0, file: String(s.file || "").slice(0, 120), ts: Date.now(), by: u ? u.email : "admin" };
    const perfect = clean.theirs > 0 && clean.mismatched === 0 && clean.only_theirs === 0 && clean.only_ours === 0;
    ob.reconciled = { ...(ob.reconciled || {}), summary: clean, done: perfect ? true : !!(ob.reconciled || {}).done && !d.reset, by: clean.by, ts: clean.ts, note: perfect ? `matched ${clean.matched} of ${clean.theirs} rows (${clean.from} to ${clean.to})` : `${clean.mismatched + clean.only_theirs + clean.only_ours} differences in ${clean.theirs} rows` };
    await db.prepare("UPDATE publishers SET onboard=?2 WHERE id=?1").bind(p.id, JSON.stringify(ob)).run();
    await audit(db, request, u, "reconcile", `${p.name}: ${ob.reconciled.note}`);
  } else if (d.action === "pub_share") {
    // One-time link that shows the publisher's API key once (valid 72 h). Only the token's hash is stored.
    const p = await db.prepare("SELECT id, name FROM publishers WHERE id=?1").bind(d.id).first(); if (!p) return J({ error: "unknown publisher" }, 400);
    const tok = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, ""), u = await currentUser(request, env);
    await db.prepare("INSERT INTO key_shares (token_hash, pub_id, created, exp, by_email) VALUES (?1,?2,?3,?4,?5)").bind(await sha(tok), p.id, Date.now(), Date.now() + 72 * 3600000, u ? u.email : "admin").run();
    await audit(db, request, u, "key link", `${p.name}: one-time key link created`);
    return J({ ok: true, link: `${env.APP_URL || new URL(request.url).origin}/app/key/#${tok}`, expires_hours: 72, ...(await state(env)) });
  } else if (d.action === "pub_rotate") {
    const key = newKey(); await db.prepare("UPDATE publishers SET key=?2 WHERE id=?1").bind(d.id, key).run(); await db.prepare("DELETE FROM key_shares WHERE pub_id=?1 AND used_ts IS NULL").bind(d.id).run().catch(() => {});
    await audit(db, request, await currentUser(request, env), "key rotated", String(d.id)); return J({ ok: true, key, ...(await state(env)) });
  } else if (d.action === "pub_key") {
    const p = await db.prepare("SELECT key FROM publishers WHERE id=?1").bind(d.id).first(); return J({ ok: true, key: p && p.key });
  } else if (d.action === "lead_return") {
    // Buyer returned a lead: revenue and the publisher's payout go to 0 (originals kept, so it can be undone). Statements and margin update automatically.
    const l = await db.prepare("SELECT id, sold, revenue, payout, returned, ret_revenue, ret_payout FROM leads WHERE id=?1").bind(String(d.id || "")).first();
    if (!l || !l.sold) return J({ error: "only sold leads can be returned" }, 400);
    if (d.undo) {
      if (!l.returned) return J({ error: "not returned" }, 400);
      await db.batch([db.prepare("UPDATE leads SET returned=0, return_reason=NULL, returned_ts=NULL, revenue=ret_revenue, payout=ret_payout WHERE id=?1").bind(l.id),
        db.prepare("UPDATE pubpings SET returned=0, payout=?2 WHERE lead_id=?1").bind(l.id, l.ret_payout)]);
    } else {
      if (l.returned) return J({ error: "already returned" }, 400);
      await db.batch([db.prepare("UPDATE leads SET returned=1, return_reason=?2, returned_ts=?3, ret_revenue=revenue, ret_payout=payout, revenue=0, payout=0 WHERE id=?1").bind(l.id, String(d.reason || "returned by buyer").slice(0, 200), Date.now()),
        db.prepare("UPDATE pubpings SET returned=1, payout=0 WHERE lead_id=?1").bind(l.id)]);
    }
    return J({ ok: true });
  } else if (d.action === "access_status") {
    await db.prepare("UPDATE access_requests SET status=?2 WHERE id=?1").bind(d.id, ["new", "contacted", "approved", "declined"].includes(d.status) ? d.status : "new").run();
  } else if (d.action === "optout_add") {
    const ph = await phoneHash(d.phone), eh = await emailHash(d.email); if (!ph && !eh) return J({ error: "enter a 10-digit phone or an email" }, 400);
    const st = []; if (ph) st.push(db.prepare("INSERT OR IGNORE INTO suppress (hash, kind, ts, source) VALUES (?1,'phone',?2,'dashboard')").bind(ph, Date.now()));
    if (eh) st.push(db.prepare("INSERT OR IGNORE INTO suppress (hash, kind, ts, source) VALUES (?1,'email',?2,'dashboard')").bind(eh, Date.now()));
    await db.batch(st);
  } else return J({ error: "unknown action" }, 400);
  return J({ ok: true, ...(await state(env)) });
}
