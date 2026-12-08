/** POST /api/pub/claim {token} — opens a one-time key link (made in the console with "Send key link").
 *  Shows the publisher's API key once; the link then stops working. Expired or used links say so. */
import { init, sha } from "../../_lib/leadlog.js";
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });

export async function onRequestPost({ request, env }) {
  const db = env.LEADS_DB; if (!db) return J({ error: "Service not ready. Try again in a minute." }, 503);
  await init(db);
  let d = {}; try { d = await request.json(); } catch { return J({ error: "Bad request." }, 400); }
  const tok = String(d.token || "").replace(/[^a-f0-9]/gi, "").slice(0, 80); if (tok.length < 40) return J({ error: "This link is not valid." }, 400);
  const th = await sha(tok), row = await db.prepare("SELECT * FROM key_shares WHERE token_hash=?1").bind(th).first();
  if (!row) return J({ error: "This link is not valid. Ask your account manager for a new one." }, 404);
  if (row.used_ts) return J({ error: "This link was already opened on " + new Date(row.used_ts).toUTCString() + ". For security it works only once. Ask your account manager for a new one." }, 410);
  if (row.exp < Date.now()) return J({ error: "This link has expired. Ask your account manager for a new one." }, 410);
  const pub = await db.prepare("SELECT id, name, key, mode, verticals FROM publishers WHERE id=?1").bind(row.pub_id).first();
  if (!pub) return J({ error: "This account no longer exists." }, 404);
  await db.prepare("UPDATE key_shares SET used_ts=?2, used_ip=?3 WHERE token_hash=?1").bind(th, Date.now(), request.headers.get("CF-Connecting-IP") || "").run();
  return J({ ok: true, publisher: pub.name, key: pub.key, mode: pub.mode, verticals: (pub.verticals || "").split(","),
    endpoints: { base: "https://api.homeproradar.com/v1", preping: "POST /v1/preping", ping: "POST /v1/ping", post: "POST /v1/post", coverage: "GET /v1/coverage", me: "GET /v1/me", optout: "POST /v1/optout" },
    docs: "https://app.homeproradar.com/app/docs/" });
}
