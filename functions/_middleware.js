// Preview copies on *.pages.dev get "noindex" so Google only ranks the real domain. Everything else passes through untouched.
export async function onRequest({ request, next }) {
  const res = await next();
  if (!new URL(request.url).hostname.endsWith(".pages.dev")) return res;
  const out = new Response(res.body, res);
  out.headers.set("X-Robots-Tag", "noindex, nofollow");
  return out;
}
