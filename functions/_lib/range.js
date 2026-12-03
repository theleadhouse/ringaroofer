/** Date ranges for the admin dashboards, in US Eastern time (the business day for our buyers).
 *  ?from=YYYY-MM-DD&to=YYYY-MM-DD (inclusive)  or legacy ?days=N.  Default: today. */
const TZ = "America/New_York";
export const etDay = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(d);
export function etOffsetMin(d) {                     // e.g. -300 in winter, -240 in summer
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  return Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - d.getTime()) / 60000);
}
export function etStart(day) { const base = Date.parse(day + "T00:00:00Z"); return base - etOffsetMin(new Date(base + 12 * 3600000)) * 60000; }
const addDays = (day, n) => new Date(Date.parse(day + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "");
export function range(u) {
  const today = etDay();
  let from = u.searchParams.get("from"), to = u.searchParams.get("to");
  if (!isDay(from) || !isDay(to)) {
    const days = Math.min(Math.max(parseInt(u.searchParams.get("days") || "1", 10) || 1, 1), 365);
    to = today; from = addDays(today, -(days - 1));
  }
  if (from > to) [from, to] = [to, from];
  const since = etStart(from), until = etStart(addDays(to, 1));
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  return { from, to, since, until, days, single: from === to, off: etOffsetMin(new Date(since + 12 * 3600000)) };
}
