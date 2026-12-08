/** Alerts by email (Resend) to every active admin, at most once per hour per alert key; plus a daily summary after 8 AM US Eastern.
 *  Called inline from the API (no cron needed). Never throws. */
import { sendMail, mailReady } from "./session.js";
import { etDay, etStart } from "./range.js";
async function admins(db) { try { return ((await db.prepare("SELECT email FROM users WHERE role='admin' AND status='active'").all()).results || []).map((r) => r.email); } catch { return []; } }
export async function alert(env, key, subject, text, everyMin = 60) {
  const db = env.LEADS_DB; if (!db || !mailReady(env)) return false;
  try {
    const k = "alert:" + key, row = await db.prepare("SELECT v FROM settings WHERE k=?1").bind(k).first();
    if (row && Date.now() - (+row.v || 0) < everyMin * 60000) return false;
    await db.prepare("INSERT OR REPLACE INTO settings (k, v) VALUES (?1, ?2)").bind(k, String(Date.now())).run();
    const to = env.ALERT_EMAIL ? [env.ALERT_EMAIL] : await admins(db);
    for (const t of to) await sendMail(env, t, "[Radar] " + subject, text + "\n\nhttps://app.homeproradar.com/app/admin/");
    try { await db.prepare("INSERT INTO audit (ts, user_id, email, action, detail, ip) VALUES (?1,'','system','alert',?2,'')").bind(Date.now(), subject.slice(0, 300)).run(); } catch {}
    return true;
  } catch { return false; }
}
/** Once a day after 8 AM ET: yesterday's publisher numbers. */
export async function dailySummary(env) {
  const db = env.LEADS_DB; if (!db || !mailReady(env)) return;
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", hour: "2-digit" }).formatToParts(new Date()).map((x) => [x.type, x.value]));
    if (+p.hour < 8) return;
    const today = etDay(), k = "summary:" + today, row = await db.prepare("SELECT v FROM settings WHERE k=?1").bind(k).first(); if (row) return;
    await db.prepare("INSERT OR REPLACE INTO settings (k, v) VALUES (?1, ?2)").bind(k, String(Date.now())).run();
    const end = etStart(today), start = end - 86400000;
    const rows = (await db.prepare(`SELECT p.name, p.mode, COUNT(x.id) pings, SUM(x.lead_id IS NOT NULL) posts, SUM(x.sold) sold, SUM(CASE WHEN x.sold=1 AND x.test=0 THEN x.top ELSE 0 END) rev, SUM(CASE WHEN x.sold=1 AND x.test=0 THEN x.payout ELSE 0 END) owed
      FROM publishers p LEFT JOIN pubpings x ON x.pub_id=p.id AND x.ts>=?1 AND x.ts<?2 GROUP BY p.id ORDER BY pings DESC`).bind(start, end).all()).results || [];
    if (!rows.some((r) => r.pings)) return;
    const f = (v) => "$" + (Math.round((+v || 0) * 100) / 100).toFixed(2);
    const text = "Yesterday (US Eastern):\n\n" + rows.map((r) => `${r.name} [${r.mode}]: ${r.pings || 0} pings, ${r.posts || 0} posts, ${r.sold || 0} sold · revenue ${f(r.rev)} · owed ${f(r.owed)} · margin ${f((r.rev || 0) - (r.owed || 0))}`).join("\n");
    await alert(env, "daily:" + today, "Daily publisher summary " + today, text, 0);
  } catch {}
}
