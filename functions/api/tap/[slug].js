/** Buyer ping tap (see functions/_lib/taps.js): POST /api/tap/<slug>[?same query as the buyer URL] */
import { TAPS, passThrough } from "../../_lib/taps.js";
const nf = () => new Response(JSON.stringify({ accepted: false, reason: "unknown_tap" }), { status: 404, headers: { "content-type": "application/json" } });
async function go(ctx) { const t = TAPS[ctx.params.slug]; if (!t) return nf(); return passThrough(ctx, ctx.params.slug, t.target, t.trade, t.paths); }
export const onRequestPost = go;
export const onRequestGet = go;
