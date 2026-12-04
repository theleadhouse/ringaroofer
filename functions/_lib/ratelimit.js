/**
 * Bot guard for public form endpoints (quote, lead, pro, access/newsletter, opt-out).
 * Blocks: requests with no browser Origin, script user agents, and too many submits from one IP.
 * Counts live in D1 table form_hits (bucket, ip, ts); rows older than 2 days are cleaned up as we go.
 */
const BOT_UA = /curl|wget|python|httpie|go-http|java\/|okhttp|axios|node-fetch|libwww|scrapy|headless|phantom|postman|insomnia/i;

export async function formGuard(request, env, bucket, { perMin = 2, perHour = 6, perDay = 15, needOrigin = true } = {}) {
  const ua = request.headers.get("User-Agent") || "", origin = request.headers.get("Origin") || "";
  if (needOrigin && !origin) return { error: "origin", status: 403 };
  if (!ua || BOT_UA.test(ua)) return { error: "blocked", status: 403 };
  const db = env.LEADS_DB; if (!db) return null;
  const ip = request.headers.get("CF-Connecting-IP") || "", now = Date.now();
  try {
    await db.prepare("CREATE TABLE IF NOT EXISTS form_hits (bucket TEXT, ip TEXT, ts INTEGER)").run();
    await db.prepare("CREATE INDEX IF NOT EXISTS form_hits_i ON form_hits (bucket, ip, ts)").run();
    const r = await db.prepare(`SELECT SUM(ts>?3) m, SUM(ts>?4) h, COUNT(*) d FROM form_hits WHERE bucket=?1 AND ip=?2 AND ts>?5`)
      .bind(bucket, ip, now - 60000, now - 3600000, now - 86400000).first();
    if (r && ((r.m || 0) >= perMin || (r.h || 0) >= perHour || (r.d || 0) >= perDay)) return { error: "Too many requests. Please call us or try again later.", status: 429 };
    await db.prepare("INSERT INTO form_hits (bucket, ip, ts) VALUES (?1,?2,?3)").bind(bucket, ip, now).run();
    if (Math.random() < 0.02) await db.prepare("DELETE FROM form_hits WHERE ts<?1").bind(now - 2 * 86400000).run();
  } catch (e) { /* never block a real person because the counter failed */ }
  return null;
}
