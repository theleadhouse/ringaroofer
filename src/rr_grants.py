"""Stronger-roof (FORTIFIED) grant programs by state, verified Dec 29 2026 against the program pages and
IBHS / Smart Home America / Brookings summaries. Wording follows the site's banned list."""

SRC = {
 "fh": ("FORTIFIED (IBHS)", "FORTIFIED grant programs", "https://fortifiedhome.org/article/fortified-grant-programs/"),
 "sha": ("Smart Home America", "FORTIFIED funding opportunities", "https://www.smarthomeamerica.org/funding-opportunities"),
 "brk": ("Brookings Institution", "What incentives are states offering to make houses less vulnerable to extreme weather?", "https://www.brookings.edu/articles/what-incentives-are-states-offering-to-make-houses-less-vulnerable-to-extreme-weather-damage/"),
 "al": ("State of Alabama", "Strengthen Alabama Homes", "https://fortifiedhome.org/incentives-alabama/"),
 "ky": ("Commonwealth of Kentucky", "Strengthen Kentucky Homes", "https://skh.ky.gov/home.aspx"),
 "la": ("State of Louisiana", "Louisiana Fortify Homes Program", "https://ldi.la.gov/fortifyhomes"),
 "ms": ("State of Mississippi", "Strengthen Mississippi Homes", "https://www.mid.ms.gov/smh/"),
 "nc1": ("North Carolina", "Strengthen Your Roof", "https://www.strengthenyourroof.com/"),
 "nc2": ("North Carolina", "Strengthen Your Coastal Roof", "https://strengthenyourcoastalroof.com/"),
 "ok": ("State of Oklahoma", "Strengthen Oklahoma Homes", "https://www.oid.ok.gov/okready"),
 "sc": ("State of South Carolina", "SC Safe Home", "https://doi.sc.gov/safehome"),
 "fl": ("State of Florida", "My Safe Florida Home", "https://mysafeflhome.com/"),
 "me": ("State of Maine", "Fortify Maine", "https://www.maine.gov/pfr/insurance/fortify-maine"),
 "fhlb": ("Federal Home Loan Bank of Dallas", "FORTIFIED Fund", "https://www.fhlb.com/community-programs/homeownership-and-homebuyer-programs/fhlb-dallas-fortified-fund"),
}
FHLB = "The Federal Home Loan Bank of Dallas FORTIFIED Fund offers grants of up to $15,000 toward a FORTIFIED Roof for income-qualified homeowners (at or under 120% of the area median income), applied for through participating member banks."

# code: (program name, one-line amount, details list, source keys)
G = {
 "AL": ("Strengthen Alabama Homes", "Grants of up to $10,000",
        ["Pays toward a roof upgraded to the FORTIFIED Roof standard on owner-occupied, single-family homes.", "Opens county by county on a rolling schedule, so check whether your county is open.", "Alabama also offers a separate state tax credit of up to $3,000 in the year a grant is received."], ["al", "brk"]),
 "KY": ("Strengthen Kentucky Homes", "Grants of up to $10,000",
        ["Launched in 2026 for homeowners statewide who upgrade their roof to the FORTIFIED standard against wind and hail.", "The first application round closed on October 1, 2026. Watch the program page for the next round."], ["ky", "brk"]),
 "LA": ("Louisiana Fortify Homes Program", "Grants of up to $10,000",
        ["Pays toward repairing or replacing a roof to the FORTIFIED Roof standard on a primary residence.", "Grants are awarded by lottery, and the state added more funding for 2026 to 2027.", FHLB], ["la", "brk", "fhlb"]),
 "MS": ("Strengthen Mississippi Homes", "Grants of up to $10,000",
        ["For eligible homeowners covered by the Mississippi wind pool who re-roof to the FORTIFIED standard.", FHLB], ["ms", "fh", "fhlb"]),
 "NC": ("Strengthen Your Roof and Strengthen Your Coastal Roof", "Grants of up to $10,000 on the coast",
        ["Strengthen Your Roof: up to $10,000 for eligible homes on the Outer Banks and barrier islands.", "Strengthen Your Coastal Roof: up to $6,000 for eligible homes in 18 more coastal counties.", "Both use the FORTIFIED Roof standard and are run through North Carolina's coastal property pool."], ["nc1", "nc2", "brk"]),
 "OK": ("Strengthen Oklahoma Homes", "Grants of up to $10,000, statewide",
        ["Open statewide since January 2026 for owner-occupied, primary-residence single-family homes.", "The roof must earn a FORTIFIED Roof High Wind designation with the Hail Supplement, which suits Oklahoma's hail season."], ["ok", "sha"]),
 "SC": ("SC Safe Home", "Grants of $3,000 to $7,500 on the coast",
        ["For owner-occupied, single-family homes in eligible coastal counties.", "Covers wind-mitigation upgrades, including FORTIFIED Roof upgrades."], ["sc", "sha"]),
 "FL": ("My Safe Florida Home", "Matching grants of up to $10,000",
        ["Run by the Florida CFO office for hurricane-resistant upgrades to a home, including roofs.", "Matching means the homeowner pays part of the upgrade."], ["fl", "sha"]),
 "MN": ("Strengthen Minnesota Homes", "Pilot program, launched 2026",
        ["A pilot launched in 2026 so the state can test the program before opening it more widely.", "Aimed at roofs built to the FORTIFIED standard against wind and hail."], ["fh", "brk"]),
 "ME": ("Fortify Maine", "In development",
        ["Maine is setting up grants for wind and hail upgrades that meet FORTIFIED standards. Check the program page for its start date."], ["me", "sha"]),
 "AR": ("FORTIFIED Fund (regional)", "Grants of up to $15,000, income-qualified", [FHLB], ["fhlb", "sha"]),
 "TX": ("FORTIFIED Fund (regional)", "Grants of up to $15,000, income-qualified", [FHLB, "Texas has no statewide stronger-roof grant yet, so this regional fund is the main option to check."], ["fhlb", "sha"]),
 "NM": ("FORTIFIED Fund (regional)", "Grants of up to $15,000, income-qualified", [FHLB], ["fhlb", "sha"]),
}

WHAT = ("FORTIFIED is a roofing standard from IBHS, a nonprofit building-safety research group. A FORTIFIED Roof adds stronger edge "
        "details, a sealed roof deck and ring-shank nails so the roof holds on in high wind and heavy rain. A trained evaluator checks the work "
        "and the home gets a FORTIFIED designation. More than 100,000 homes had one by May 2026.")

def srcs(keys):
    return '<ul class="srcs">' + "".join(f'<li><a href="{SRC[k][2]}" target="_blank" rel="noopener">{SRC[k][1]}</a> <span>{SRC[k][0]}</span></li>' for k in keys) + '</ul>'

def state_block(code, name):
    if code not in G: return "", []
    p, amt, det, s = G[code]
    html = (f'<h2 id="grants">Help paying for a stronger roof in {name}</h2>'
            f'<div class="grantbox"><p class="kick">{p}</p><p class="big"><b>{amt}</b></p><ul class="ticks">' + "".join(f"<li>{d}</li>" for d in det) + '</ul>'
            f'<p class="small">Program rules, open dates and funding change. Check the official program page before you plan a roof around it, and ask your roofer whether they can build to the FORTIFIED standard.</p>{srcs(s)}'
            f'<p><a href="/library/fortified-roof-grants-by-state/">See stronger-roof programs in every state</a></p></div>')
    faq = [(f"Is there a program that helps pay for a new roof in {name}?", f"{p}: {amt.lower()}. {det[0]} Check the official program page for current rules and open dates."),
           ("What is a FORTIFIED roof?", WHAT)]
    return html, faq

STATE_NAMES = {"AL": "Alabama", "KY": "Kentucky", "LA": "Louisiana", "MS": "Mississippi", "NC": "North Carolina", "OK": "Oklahoma", "SC": "South Carolina",
               "FL": "Florida", "MN": "Minnesota", "ME": "Maine", "AR": "Arkansas", "TX": "Texas", "NM": "New Mexico"}

def article():
    rows = "".join(f'<tr><td><a href="/coverage/{STATE_NAMES[c].lower().replace(" ", "-")}/">{STATE_NAMES[c]}</a></td><td>{G[c][0]}</td><td>{G[c][1]}</td></tr>' for c in G)
    body = (f'<p class="lead2">Several states now help homeowners pay for a roof built to the FORTIFIED standard, which holds up better in high wind, hurricanes and hail. Here is every program we could verify, as of December 2026.</p>'
            f'<h2>What a FORTIFIED roof is</h2><p>{WHAT}</p>'
            f'<h2>Programs by state</h2><div class="tbl"><table><thead><tr><th>State</th><th>Program</th><th>What it offers</th></tr></thead><tbody>{rows}</tbody></table></div>'
            f'<h2>How these programs usually work</h2><ol class="big"><li><b>Apply first.</b> Most programs require approval before any roofing work starts.</li><li><b>Use a trained roofer.</b> The roofer must build to the FORTIFIED standard, and an evaluator checks the work.</li><li><b>Get the designation.</b> The grant pays out after the work is done and the home earns its FORTIFIED designation.</li></ol>'
            f'<h2>Before you start</h2><ul class="ticks"><li>Check the official program page: rules, counties and open dates change often.</li><li>Many programs are for owner-occupied, single-family homes only.</li><li>Ask roofers whether they have built FORTIFIED roofs before.</li><li>Keep photos of your roof before and after the work.</li></ul>'
            f'<div class="srcbox"><h3>Sources</h3>{srcs(list(SRC.keys()))}<p class="small">Checked December 29, 2026. RingaRoofer is not part of any of these programs and cannot apply for you.</p></div>')
    faq = [("What is a FORTIFIED roof?", WHAT),
           ("Which states help pay for a FORTIFIED roof?", "As of December 2026: Alabama, Kentucky, Louisiana, Mississippi, North Carolina (coast), Oklahoma, South Carolina (coast) and Florida, with pilots or programs in development in Minnesota and Maine, plus a regional fund for income-qualified homeowners in Arkansas, Louisiana, Mississippi, New Mexico and Texas."),
           ("How much do these programs pay?", "Most state programs pay up to $10,000. South Carolina's ranges from $3,000 to $7,500, North Carolina's coastal program pays up to $6,000, and the regional Federal Home Loan Bank of Dallas fund pays up to $15,000 for income-qualified homeowners."),
           ("Can I get the grant after my roof is already replaced?", "Usually not. Most programs require you to apply and be approved before work starts. Check your state's program page."),
           ("Does any roofer qualify?", "The roofer has to build to the FORTIFIED standard and the work is checked by an evaluator, so ask roofers whether they have done FORTIFIED roofs before."),
           ("Does RingaRoofer run these programs?", "No. RingaRoofer is a referral service that connects homeowners with independent local roofing companies. The programs are run by states and other organizations listed on this page.")]
    return dict(slug="fortified-roof-grants-by-state", title="FORTIFIED Roof Grants by State (2026): Up to $10,000 | RingaRoofer",
                h1="Stronger-roof (FORTIFIED) grants by state", desc="Which states help pay for a FORTIFIED roof in 2026: Alabama, Kentucky, Louisiana, Mississippi, North Carolina, Oklahoma, South Carolina, Florida and more, with amounts and official links.",
                lead="Every state program we could verify, with amounts and official links.", photo="aerial", body=body, faq=faq)
