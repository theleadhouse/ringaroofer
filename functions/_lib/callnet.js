/** The call network as the console shows it: where calls come from, who buys them, how they are routed.
 *  Plain config so a new source or buyer is one entry here (secrets stay in Cloudflare). */
export const SOURCES = [
  { id: "callscaler-buy", name: "CallScaler Marketplace", kind: "Marketplace", role: "We buy calls", trades: ["HVAC"], status: "live",
    path: "CallScaler pings our bridge → priced live by TrackDrive buyers → won calls land on TrackDrive source 1122 (sub ID csrl)",
    hours: "Mon–Fri · Eastern", note: "CallScaler bills at 90 s connected." },
  { id: "callscaler-buy-roofing", name: "CallScaler Marketplace · Roofing", kind: "Marketplace", role: "We buy calls", trades: ["Roofing"], status: "ready",
    path: "CallScaler pings /api/cs/roofing/ping → priced live by TrackDrive roofing buyers → won calls land on TrackDrive source 1146 (RingARoofer, 888-261-1486, sub ID cslrr)",
    hours: "Buyer hours · Eastern", note: "TrackDrive endpoint check_for_available_buyers_on_roofing. Waiting on the CallScaler campaign switch to ping/post." },
  { id: "callscaler-buy-plumbing", name: "CallScaler Marketplace · Plumbing", kind: "Marketplace", role: "We buy calls", trades: ["Plumbing"], status: "ready",
    path: "CallScaler pings /api/cs/plumbing/ping → priced live by TrackDrive plumbing buyers → won calls land on TrackDrive source 1127 (MyLocalPlumberPro, 833-835-1569, sub ID cslrp)",
    hours: "Buyer hours · Eastern", note: "The CallScaler plumbing buyer must not be allowed on source 1127 (no buying from and selling back to CallScaler)." },
  { id: "callscaler-buy-pest", name: "CallScaler Marketplace · Pest control", kind: "Marketplace", role: "We buy calls", trades: ["Pest control"], status: "ready",
    path: "CallScaler pings /api/cs/pest/ping → priced live by TrackDrive pest buyers → won calls land on TrackDrive source 1130 (PestGuardCo, 855-424-9709, sub ID cslre)",
    hours: "Buyer hours · Eastern", note: "22% margin, CallScaler minimum bid $35." },
  { id: "callscaler-buy-water", name: "CallScaler Marketplace · Water damage", kind: "Marketplace", role: "We buy calls", trades: ["Water damage"], status: "ready",
    path: "CallScaler pings /api/cs/water/ping → priced live by TrackDrive water damage buyers → won calls land on TrackDrive source 1124 (MyLocalWaterDamagePros, 844-990-0433, sub ID cslrw)",
    hours: "Buyer hours · Eastern", note: "22% margin." },
  { id: "own-sites", name: "Our sites", kind: "Owned", role: "Calls from our own websites and ads", trades: ["HVAC", "Plumbing", "Pest control", "Roofing", "Water damage", "Bath", "Gutters", "Fire"], status: "live",
    path: "Site phone numbers → TrackDrive offers by trade", hours: "Buyer hours", note: "Google/Bing ads run per site." },
  { id: "partners", name: "Partner sources", kind: "Partners", role: "Calls sent by partner networks", trades: ["HVAC", "Pest control", "Plumbing", "Roofing"], status: "live",
    path: "Partners ping TrackDrive → same buyer auction", hours: "Buyer hours", note: "Each partner is its own TrackDrive traffic source." },
];
export const BUYERS = [
  { id: "elocal", name: "eLocal", via: "TrackDrive RTB", trades: ["HVAC"], status: "live", pays: "Revenue share of the live top bid", billable: "130 s", note: "Ping needs caller_id to avoid eLocal duplicate replies." },
  { id: "networx", name: "Networx", via: "TrackDrive RTB", trades: ["HVAC"], status: "live", pays: "Live bid per call", billable: "90 s", note: "" },
  { id: "soleo", name: "Soleo", via: "TrackDrive RTB", trades: ["HVAC"], status: "limited", pays: "Live bid per call", billable: "—", note: "Rate-limits high volume; keep off marketplace sources." },
  { id: "callscaler-plumbing", name: "CallScaler · Plumbing", via: "TrackDrive RTB → CallScaler", trades: ["Plumbing"], status: "ready",
    pays: "Live bid per call (test: Dallas $36.54)", billable: "Set per call (test: 132 s)", note: "Offer: Plumbing Pay Per Call Listing. Connected as a TrackDrive buyer that pings CallScaler; endpoint and secret stay in TrackDrive.",
    spec: "POST caller + zip · header X-RTB-Secret · reply: accepted, bid, phone, min_duration_seconds, ttl 15 min" },
  { id: "callscaler-more", name: "CallScaler · other trades", via: "RTB ping", trades: ["HVAC", "Roofing", "Pest control", "Water damage", "Bath"], status: "paused",
    pays: "Live bid per call", billable: "Set per campaign", note: "Each trade needs its own CallScaler campaign endpoint." },
];
