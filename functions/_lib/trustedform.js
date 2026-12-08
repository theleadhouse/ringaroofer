/** TrustedForm Certificate API v4 (ActiveProspect): match_lead + retain, run when a publisher posts a lead.
 *  match_lead proves the certificate was made by this consumer (phone/email typed on the form);
 *  retain stores it in our TrustedForm account for 5 years (proof of consent).
 *  Needs the Cloudflare secret TRUSTEDFORM_API_KEY (TrustedForm app → Settings → API key). Without it the check is skipped and the log says so. */
export const tfReady = (env) => !!env.TRUSTEDFORM_API_KEY;
export async function verifyCert(env, { cert, phone, email, reference, vendor }) {
  if (!tfReady(env)) return { ran: false, ok: true, note: "TrustedForm check off (no API key yet)" };
  const id = (String(cert || "").match(/cert\.trustedform\.com\/([a-f0-9]{40})/i) || [])[1];
  if (!id) return { ran: true, ok: false, note: "TrustedForm certificate URL is not a real certificate ID" };
  const body = { match_lead: { phone: String(phone || ""), email: String(email || "").toLowerCase() }, retain: { reference: String(reference || "").slice(0, 100), vendor: String(vendor || "").slice(0, 100) } };
  let r, j = {};
  try {
    r = await fetch(`https://cert.trustedform.com/${id}`, { method: "POST", signal: AbortSignal.timeout(8000),
      headers: { Authorization: "Basic " + btoa("API:" + env.TRUSTEDFORM_API_KEY), "api-version": "4.0", "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) });
    try { j = await r.json(); } catch {}
  } catch (e) { return { ran: true, ok: false, error: true, note: "TrustedForm did not answer in time" }; }
  const m = (j.match_lead || {}).result || {};
  if (r.status === 404) return { ran: true, ok: false, note: "TrustedForm: certificate not found or expired", status: 404 };
  if (r.status === 401 || r.status === 403) return { ran: true, ok: false, error: true, note: "TrustedForm rejected our API key (check TRUSTEDFORM_API_KEY)", status: r.status };
  if (r.status === 402) return { ran: true, ok: false, error: true, note: "TrustedForm plan does not allow this API call (402)", status: 402 };
  if (!r.ok) return { ran: true, ok: false, error: true, note: `TrustedForm error ${r.status}`, status: r.status };
  const ok = j.outcome === "success";
  return { ran: true, ok, status: r.status, outcome: j.outcome, phone_match: m.phone_match ?? null, email_match: m.email_match ?? null,
    expires_at: ((j.retain || {}).results || {}).expires_at || "", note: ok ? "TrustedForm verified and stored" : `TrustedForm: ${j.reason || "consumer details do not match the certificate"}` };
}
