// PlanPrice static site generator — reads data/products.json, renders the whole site.
// Idempotent: output depends only on data + SITE_HOST. No timestamps in output.
//
// HAND-MAINTAINED PAGES (Batch 2, 2026-11-13): the generator must never
// write or resurrect these. price-changes.html (its Check Type column and
// spot check rows come from the verification log, not the sweep diffs),
// verified.html, guides.html and the article guides under guides/,
// authors/mike.html, reports/canadian-saas-pricing-2026.html (a hand built
// first party data publication; the generator has no reports template),
// and every page deleted in Batch 2 (marketing.html,
// the 5 ads-arbitrage guides, and the 9 category guides under guides/
// whose content merged into categories/*.html as How to Choose sections,
// now stored in data/page-extras.json as categories-howto/<slug>).
// data/guides.json is intentionally an empty list since that merge: the
// generator writes no guides/<slug>.html pages at all (see the loud log
// line at the guides write loop).
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startPriceNumeric, startPriceText } from "./price-parse.mjs";
import { slugify } from "./slugify.mjs";
import { tierSavings, allSavings, firstYear, seatYearCosts, fmtMoney, TEAM_SIZES, billedSeats, numOf, sigilOf } from "./savings.mjs";
import { rankByAvg, rankByReviews } from "./review-rank.mjs";
import { fmtDate, isStale } from "./freshness.mjs";
import { PRICES_VERIFIED_DATE, comparePageDate } from "./site-data.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOST = process.env.SITE_HOST || "staging.planprice.local";
const SITE_URL = `https://${HOST}`;
const CHECKED = PRICES_VERIFIED_DATE;
/* Last FULL sweep date (Batch 2): the most recent monthly full sweep was
 * completed 2026-09-30 (see verified.html and data/verification-log.json).
 * The 2026-10-25 pass was a set of spot checks, not a full sweep, so this
 * is a named editorial constant, not the registry CHECKED date. Update it
 * only when a new full sweep completes. */
const LAST_FULL_SWEEP = "2026-09-30";

const data = JSON.parse(readFileSync(join(ROOT, "data", "products.json"), "utf8"));
const products = data.products;

/* ---- Third-party review scores (PP-REVIEW-SCORES) ----
 * data/review-scores.json: {checked: "YYYY-MM-DD", scores: {<slug>: {g2?: {score, reviews, url}, capterra?: {...}}}}.
 * A source object exists only when it was verified on a source page; a missing
 * product or missing source renders nothing (honest gap, never a guess). */
const reviewScores = JSON.parse(readFileSync(join(ROOT, "data", "review-scores.json"), "utf8"));

/* ---- Committed-only page content absorbed at PP-GEN-DRIFT (2026-11-10) ----
 * data/page-images.json: {"<page key>": ["<figure class=\"post-figure\">…</figure>", …]}
 * extracted verbatim from the committed (live) pages; figFor() returns the
 * page's figures glued the way the committed pages glue them (figure block
 * + two blank lines), or "" when the page has none.
 * data/page-extras.json: {"<page key>": "<section …>…</section>"} — the
 * hand-written guide/guidance sections the committed listing pages carry
 * (category buying-guidance, canadian/deals/free/compare/top-rated guides),
 * extracted verbatim; emitted at the committed position per page type. */
const pageImages = JSON.parse(readFileSync(join(ROOT, "data", "page-images.json"), "utf8"));
const pageExtras = JSON.parse(readFileSync(join(ROOT, "data", "page-extras.json"), "utf8"));
const figFor = (key) => {
  const figs = pageImages[key];
  return figs && figs.length ? figs.join("\n") + "\n\n" : "";
};
const extraFor = (key) => (pageExtras[key] ? "\n    " + pageExtras[key] : "");

/* data/compare-vendors.json: vendor-summary rows whose "start" field is the
 * committed deals-index price convention (see the deals-index writer). */
const compareVendors = new Map(
  JSON.parse(readFileSync(join(ROOT, "data", "compare-vendors.json"), "utf8")).map((e) => [e.slug, e])
);

/* ---- Head-to-head compare sets (PP-SECTIONS) ----
 * data/compare.json: {sets: [{slug, title, products}]}. Membership is
 * explicit and authorable; new products in products.json do NOT auto-join.
 * Build FAILS on: unknown product slug, cross-category set, duplicate or
 * non-kebab slug, wrong member count (2–4), or a title that is not the
 * mechanical " vs "-join of the product names (no editorial wording).
 * PP-GEN-DRIFT (2026-11-10): sets flagged "editorial": true are the 12
 * hand-written pair pages under compare/ (editorial H1s and prose, NOT
 * generated columns). They are validated and listed on the compare index
 * like the generated sets, but the generator NEVER writes their pages
 * (same treatment as the article guides, R4e) and they do not create
 * head-to-head links on deal/category pages. compareSets below holds only
 * the generated sets; allCompareSets holds all 15 for the index. */
const productBySlug = new Map(products.map((p) => [p.slug, p]));
const compareSets = [];
const allCompareSets = [];
{
  const cfg = JSON.parse(readFileSync(join(ROOT, "data", "compare.json"), "utf8"));
  const seen = new Set();
  for (const set of cfg.sets || []) {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(set.slug || ""))
      throw new Error(`compare.json: invalid set slug "${set.slug}"`);
    if (seen.has(set.slug))
      throw new Error(`compare.json: duplicate set slug "${set.slug}"`);
    seen.add(set.slug);
    const slugs = set.products || [];
    if (slugs.length < 2 || slugs.length > 4)
      throw new Error(`compare.json: set "${set.slug}" must list 2-4 products, got ${slugs.length}`);
    const members = slugs.map((s) => {
      const p = productBySlug.get(s);
      if (!p)
        throw new Error(`compare.json: set "${set.slug}" references unknown product slug "${s}"`);
      return p;
    });
    const cats = [...new Set(members.map((p) => p.category))];
    if (cats.length > 1)
      throw new Error(`compare.json: set "${set.slug}" spans categories: ${cats.join(", ")}`);
    const mechanicalTitle = members.map((p) => p.name).join(" vs ");
    if (set.title !== mechanicalTitle)
      throw new Error(
        `compare.json: set "${set.slug}" title is not the mechanical vs-join of product names`
      );
    const entry = {
      slug: set.slug,
      title: set.title,
      products: members,
      category: members[0].category,
      editorial: !!set.editorial,
    };
    allCompareSets.push(entry);
    if (!entry.editorial) compareSets.push(entry);
  }
}

// Compare set containing the product slug, or null for non-participants.
// Map built once at load (same pattern as productBySlug). Keep-first
// semantics match the old compareSets.find() on overlapping membership.
const setByProductSlug = new Map();
for (const s of compareSets)
  for (const p of s.products)
    if (!setByProductSlug.has(p.slug)) setByProductSlug.set(p.slug, s);
const setForSlug = (slug) => setByProductSlug.get(slug) || null;
// Distinct categories, sorted (used by category pages and the homepage chips).
const categories = [...new Set(products.map((p) => p.category))].sort();
// Compare sets whose members all belong to the category (banner lookup).
const setsForCategory = (cat) => compareSets.filter((s) => s.category === cat);

/* ---- Buyer's guides + glossary (PP-ADSENSE-READINESS) ----
 * data/guides.json: [{category (exact match of products[].category),
 * slug (kebab, MUST equal slugify(category)), title, meta_description,
 * intro[1-3 paragraphs], sections[{h2, body[1-4 paragraphs]}],
 * checklist[4-8 items], updated: "YYYY-MM-DD"}]. Copy is original prose
 * written by the content-creator (verified, never invented by the
 * developer) — the generator only validates and renders it.
 * data/glossary.json: [{term, slug (kebab-case), definition (1-2
 * sentences), why_it_matters (1 paragraph, pricing-comparison angle),
 * related_slugs[] (product slugs from products.json, may be empty)}].
 * Build FAILS on: unknown category, slug != slugify(category), duplicate
 * slugs, empty intro/section body, short checklist, invalid term slug,
 * unknown related_slug. A renamed category or product slug must break the
 * build, not ship a dead link. */
const guidesData = JSON.parse(readFileSync(join(ROOT, "data", "guides.json"), "utf8"));
const glossaryData = JSON.parse(readFileSync(join(ROOT, "data", "glossary.json"), "utf8"));
const guideBySlug = new Map();
const termBySlug = new Map();
{
  const categorySet = new Set(products.map((p) => p.category));
  for (const g of guidesData) {
    if (!categorySet.has(g.category))
      throw new Error(`guides.json: unknown category "${g.category}"`);
    if (g.slug !== slugify(g.category))
      throw new Error(`guides.json: slug "${g.slug}" != slugify("${g.category}")`);
    if (guideBySlug.has(g.slug))
      throw new Error(`guides.json: duplicate guide slug "${g.slug}"`);
    if (!Array.isArray(g.intro) || !g.intro.length)
      throw new Error(`guides.json: guide "${g.slug}" has empty intro`);
    for (const s of g.sections || []) {
      if (!Array.isArray(s.body) || !s.body.length)
        throw new Error(`guides.json: guide "${g.slug}" section "${s.h2}" has empty body`);
    }
    if (!Array.isArray(g.checklist) || g.checklist.length < 4)
      throw new Error(`guides.json: guide "${g.slug}" checklist needs 4+ items`);
    guideBySlug.set(g.slug, g);
  }
  for (const t of glossaryData) {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(t.slug || ""))
      throw new Error(`glossary.json: invalid term slug "${t.slug}"`);
    if (termBySlug.has(t.slug))
      throw new Error(`glossary.json: duplicate term slug "${t.slug}"`);
    for (const s of t.related_slugs || []) {
      if (!productBySlug.has(s))
        throw new Error(`glossary.json: term "${t.slug}" references unknown product slug "${s}"`);
    }
    termBySlug.set(t.slug, t);
  }
}

/* ---- Affiliate state (PP-AFFILIATE-CLARITY) ----
 * affiliateLive(p) is true only when a product's affiliate status is "live".
 * Until programs are approved every product is "pending-approval", and the
 * site renders the INTERIM disclosure wording: no affiliate links exist yet,
 * deal-page CTAs are plain outbound vendor links, and no commissions are being earned.
 * The moment a product flips to "live", its deal page gets the blunt live
 * disclosure plus a real affiliate link. */
const affiliateLive = (p) => !!(p.affiliate && p.affiliate.status === "live");
const affiliateNone = (p) => !!(p.affiliate && p.affiliate.status === "none");
const anyAffiliateLive = products.some(affiliateLive);

const AFFILIATE_BLUNT =
  "The product links on PlanPrice are affiliate links: if you buy through them, we may earn a commission at no extra cost to you.";
const AFFILIATE_INTERIM =
  "PlanPrice earns no affiliate commissions today. The plan is to fund the site through affiliate commissions in the future, but our affiliate partnerships are still being set up, so every link on this site is currently a plain link to the vendor and buying through it earns PlanPrice nothing. When affiliate links go live, this page and our affiliate disclosure will say so, and buying through them will never cost you extra.";

/* ---- Freshness flags (PP-PRICE-DROP-FLAGS) ----
 * Diff current prices/deals against the most recent monthly sweep snapshot
 * strictly BEFORE the current CHECKED month. The first-ever snapshot is the
 * baseline: with no prior sweep there is nothing to diff, so no flags
 * render — an honest "no flags" beats invented ones. */
function loadPriorSweep() {
  const dir = join(ROOT, "data", "sweeps");
  if (!existsSync(dir)) return null;
  const curMonth = CHECKED.slice(0, 7); // "2026-09"
  const files = readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}\.json$/.test(f) && f.slice(0, 7) < curMonth)
    .sort();
  if (!files.length) return null;
  return JSON.parse(readFileSync(join(dir, files[files.length - 1]), "utf8"));
}

const priorSweep = loadPriorSweep();

/* ---- Price history (PP-GEN-DRIFT) ----
 * Every deal page carries a Price history table built from ALL sweep files
 * in data/sweeps/ whose sweep_date is on or before the site CHECKED date
 * (the 2026-11-02 snapshot postdates the 2026-10-25 verification date and,
 * per the site-data registry note, is a carried-forward snapshot, not a
 * verification sweep — including it would fabricate a 2026-11-02 check).
 * Rows sorted by sweep date; a product absent from a sweep gets no row. */
const allSweeps = (() => {
  const dir = join(ROOT, "data", "sweeps");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")))
    .filter((s) => s.sweep_date && s.sweep_date <= CHECKED)
    .sort((a, b) => (a.sweep_date < b.sweep_date ? -1 : 1));
})();

/* Batch 2 history corrections (2026-11-13, from data/verification-log.json):
 * the QuickBooks 2026-10-25 sweep row recorded a plan name and list price
 * that do not exist in QuickBooks Online Canada; the shipped price history
 * tables carry the corrected headline, so the row is corrected here rather
 * than in the sweep snapshot (the snapshot stays as recorded, and the
 * verification log keeps the correction entry). The Xero 2026-11-13 spot
 * check is not a sweep file, so its history row is appended here. */
const HISTORY_CORRECTIONS = {
  quickbooks: { replaceHeadline: { "2026-10-25": "90% off for 6 months for new subscribers (EasyStart C$3/mo, list C$30)" } },
  xero: { append: [{ date: "2026-11-13", start_price_text: "From $10 per month", deal_headline: "80% off your first 3 months for new customers", start_price_numeric: 10 }] },
};

// slug -> sweep rows, built once (priceHistorySection looks up, never rescans).
const sweepRowsBySlug = (() => {
  const map = new Map();
  for (const s of allSweeps) {
    for (const e of s.products || []) {
      if (!map.has(e.slug)) map.set(e.slug, []);
      map.get(e.slug).push({
        date: s.sweep_date,
        start_price_text: e.start_price_text,
        deal_headline: e.deal_headline,
        start_price_numeric: e.start_price_numeric,
      });
    }
  }
  for (const [slug, corr] of Object.entries(HISTORY_CORRECTIONS)) {
    const rows = map.get(slug) || [];
    for (const row of rows) {
      if (corr.replaceHeadline && corr.replaceHeadline[row.date]) row.deal_headline = corr.replaceHeadline[row.date];
    }
    for (const extra of corr.append || []) rows.push({ ...extra });
    rows.sort((a, b) => (a.date < b.date ? -1 : 1));
    map.set(slug, rows);
  }
  return map;
})();

function priceHistorySection(p, batch = false) {
  const rows = (sweepRowsBySlug.get(p.slug) || []).map((e) => `<tr>
      <th scope="row">${esc(e.date)}</th>
      <td>${esc(e.start_price_text)}</td>
      <td>${esc(e.deal_headline || "No public promo")}</td>
    </tr>`);
  if (!rows.length) return "";
  return `<section class="section price-history">
      <h2>Price history</h2>
      <p>What our verification snapshots recorded for ${esc(p.name)}. Snapshots are taken in the monthly full sweep and in any spot check between sweeps, they are not a continuous feed. A change between two snapshot dates happened somewhere in between. Each snapshot row records the starting price and promotion status checked on that date; the full price table was verified on the date at the top of this page.</p>
      <div class="table-scroll">
      <table class="tiers">
        <caption>${esc(p.name)}. PlanPrice verification snapshots.</caption>
        <thead><tr><th scope="col">Checked</th><th scope="col">Starting price</th><th scope="col">Promo recorded</th></tr></thead>
        <tbody>${rows.join("\n")}
</tbody>
      </table>
      </div>${batch ? "\n      <p class=\"fine\">First PlanPrice snapshot for this vendor. The monthly full sweep adds a new snapshot point for every tracked vendor.</p>" : p.history_stable_fine ? "\n      <p class=\"fine\">No price changes recorded since Sep 2026, the starting price and promo status above have been stable across every snapshot we hold.</p>" : ""}
    </section>`;
}
const PRICE_DROP_MIN_RATIO = 0.99; // flag a drop only at 1%+ below the prior snapshot
const priceFlags = {}; // slug -> array of "price-drop" | "new-deal"
if (!priorSweep) {
  console.log(
    `Price-drop flags: no sweep snapshot before ${CHECKED.slice(0, 7)} — no flags rendered (first snapshot is the baseline).`
  );
} else {
  const prev = new Map(priorSweep.products.map((s) => [s.slug, s]));
  let flagged = 0;
  for (const p of products) {
    const s = prev.get(p.slug);
    if (!s) continue;
    const f = [];
    const curNum = startPriceNumeric(p);
    /* A price-drop flag needs a material drop of at least 1 percent
     * (PRICE_DROP_MIN_RATIO): a display rounding step such as Semrush
     * $139.95 to $139 must not render as a price drop. */
    if (
      typeof curNum === "number" &&
      typeof s.start_price_numeric === "number" &&
      curNum <= s.start_price_numeric * PRICE_DROP_MIN_RATIO
    )
      f.push("price-drop");
    const curDeal = p.deal ? p.deal.headline : null;
    if (
      (s.deal_headline == null && curDeal != null) ||
      (s.deal_headline != null && curDeal != null && s.deal_headline !== curDeal)
    )
      f.push("new-deal");
    if (f.length) {
      priceFlags[p.slug] = f;
      flagged++;
    }
  }
  console.log(`Price-drop flags: ${flagged} product(s) flagged against ${priorSweep.sweep_month} sweep.`);
}

// Optional display fields (defaults per brief §5); all other fields are
// read exactly as stored in products.json — never invented.
const sortPriority = (p) => (typeof p.sort_priority === "number" ? p.sort_priority : 999);

// A deal is expired when a real vendor-sourced end date exists in the data
// AND it is earlier than the check date. No end_date → not expired (nothing
// is invented; this renders nothing today).
const isExpiredDeal = (p) =>
  !!(p.deal && p.deal.end_date && p.deal.end_date < CHECKED);

// Deals that are live right now: non-null and not expired.
const liveDeals = (ps) => ps.filter((p) => p.deal && !isExpiredDeal(p));

/* ---- Vendor reviews (PP-VENDOR-REVIEWS) ----
 * Optional per-product `reviews` object in products.json: {strengths, weaknesses}.
 * Rendered as a "What users report" section on deal pages only when present
 * and non-empty. Kept off the compare table (stays scannable). */
const hasReviews = (p) =>
  !!(
    p.reviews &&
    ((p.reviews.strengths || []).length || (p.reviews.weaknesses || []).length)
  );

function reviewsSection(p) {
  if (!hasReviews(p)) return "";
  const list = (items) =>
    items.map((x) => `      <li>${esc(x)}</li>`).join("\n");
  const strengths = p.reviews.strengths || [];
  const weaknesses = p.reviews.weaknesses || [];
  return `<section class="section reviews">
      <h2>What users report</h2>
      ${strengths.length ? `<h3>Commonly praised</h3>\n      <ul class="review-list pros">\n${list(strengths)}\n      </ul>` : ""}
      ${weaknesses.length ? `<h3>Commonly criticized</h3>\n      <ul class="review-list cons">\n${list(weaknesses)}\n      </ul>` : ""}
      <p class="fine">Summarized from user reviews on G2 and Capterra; not a PlanPrice rating.</p>
    </section>`;
}

/* ---- Review scores (PP-REVIEW-SCORES) ----
 * Per-product third-party aggregate ratings in data/review-scores.json.
 * Rendered as a "Review scores" section on deal pages only when the product
 * has at least one verified source. Each source line shows the score, the
 * review count (when known), and links to the source's review page.
 * Kept off the compare table and directory rows (stays scannable), like
 * reviewsSection. Everything from the data file goes through esc(). */
function scoreSection(p) {
  const entry = reviewScores.scores[p.slug];
  if (!entry) return "";
  const sources = [
    ["G2", entry.g2],
    ["Capterra", entry.capterra],
  ].filter(([, s]) => s && typeof s.score === "number" && typeof s.url === "string");
  if (!sources.length) return "";
  const reviewsText = (n) =>
    typeof n === "number" ? ` (${n.toLocaleString("en-US")} reviews)` : "";
  const lis = sources
    .map(
      ([label, s]) =>
        `      <li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(label)}</a>: <strong>${esc(String(s.score))}/5</strong>${esc(reviewsText(s.reviews))}</li>`
    )
    .join("\n");
  return `<section class="section scores">
      <h2>Review scores</h2>
      <ul class="score-list">
${lis}
      </ul>
      <p class="fine">Scores are aggregate user ratings from third-party review sites, checked ${esc(reviewScores.checked)}. They are not PlanPrice ratings.</p>
    </section>`;
}

/* ---- Canadian vendors (PP-CANADIAN-VENDORS) ----
 * Optional per-product `canadian` object: {founded?, founded_place, hq}.
 * The framing is about the VENDOR being Canadian, never "for Canadian customers".
 * Full sentence on deal pages; a small badge on directory rows. Kept off the
 * compare table (stays scannable). */
function canadianLine(p) {
  if (!p.canadian) return "";
  const c = p.canadian;
  const founded = c.founded
    ? `founded in ${esc(c.founded_place)} (${esc(c.founded)})`
    : `founded in ${esc(c.founded_place)}`;
  return `<p class="canadian-note">🇨🇦 Canadian company, ${founded}, headquartered in ${esc(c.hq)}.</p>`;
}

function canadianBadge(p) {
  if (!p.canadian) return "";
  return ` <span class="badge canadian">🇨🇦 Canadian company</span>`;
}

function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// Starting-price line: "From $X per month" — or plain "Custom quote" for
// quote-based pricing (no "From $").
// PP-SERP-DESC-PAGES (2026-10-11): guard for products with no pricing_tiers
// (6 new-vendor products added 2026-10-09 lack tiers) — previously the
// generator CRASHED on these and the committed pages shipped a broken
// "From " with no price. Honest "Pricing on request" instead of a guess.
// Price display modes for fromPrice(): STANDARD is the full line, PAREN keeps
// the compare-vendors parenthetical, AMOUNT shows the amount alone with a
// trailing space (the batch generation's related-row convention).
const PRICE_MODE = { STANDARD: false, PAREN: "paren", AMOUNT: "amount" };

function fromPrice(p, strong = true, mode = PRICE_MODE.STANDARD) {
  // PP-GEN-DRIFT: the committed site derives the starting-price line from
  // data/compare-vendors.json "start" (paren suffix stripped, amount bolded)
  // wherever a CV entry exists — that convention, not the pricing_tiers
  // cadence text, is what the committed facts strips and directory rows
  // show (e.g. Wave "From $0 free", Sage 50 "From C$916 per year").
  const cvEntry = compareVendors.get(p.slug);
  if (cvEntry && typeof cvEntry.start === "string") {
    const start = mode === PRICE_MODE.PAREN ? cvEntry.start : cvEntry.start.replace(/\s*\(.*?\)\s*$/, "");
    const m = start.match(/^(C?\$[\d,.]+(?:\s*\+\s*\S+)?|[\d.]+%(?:\s*\+\s*\S+)?)/);
    if (m) {
      // Batch-template related rows show the amount alone plus a trailing
      // space ("From $139.95 ") — a distinct convention of that generation.
      // PP-PRICE-DISPLAY still applies to flag amounts (a % rate or $0 is
      // THE price, not a floor): those rows drop the "From" too.
      if (mode === PRICE_MODE.AMOUNT) {
        const restAmt = start.slice(m[0].length);
        const isFlagAmt = /^[\d.]+%/.test(m[0]) || /^C?\$0(?:\.00)?$/.test(m[0]) || /free/i.test(restAmt);
        return isFlagAmt ? `<strong>${esc(m[0])}</strong> ` : `From <strong>${esc(m[0])}</strong> `;
      }
      const price = strong ? `<strong>${esc(m[0])}</strong>` : esc(m[0]);
      // PP-PRICE-DISPLAY: "From" reads wrong on single/flag values — a $0
      // or free starting price and a transaction rate are THE price, not a
      // range floor. Drop the prefix for those; keep it for tiered prices.
      const rest = start.slice(m[0].length);
      const isFlag = /^[\d.]+%/.test(m[0]) || /^C?\$0(?:\.00)?$/.test(m[0]) || /free/i.test(rest);
      return isFlag ? `${price}${esc(rest)}` : `From ${price}${esc(rest)}`;
    }
    if (mode === PRICE_MODE.AMOUNT) {
      const w = start.match(/^[A-Za-z]+/);
      if (w) return `From <strong>${esc(w[0])}</strong> `;
    }
  }
  if (!p.pricing_tiers || !p.pricing_tiers.length) return "Pricing on request";
  const t = p.pricing_tiers[0];
  if (t.cadence === "quote") return esc(t.price);
  const price = strong ? `<strong>${esc(t.price)}</strong>` : esc(t.price);
  // PP-PRICE-DISPLAY: same flag rule on the tier-derived line.
  if (t.cadence === "free" || /^C?\$0(?:\.00)?$/.test(t.price)) return `${price} ${esc(t.cadence)}`;
  return `From ${price} ${esc(t.cadence)}`;
}

// Short badge used inline in rows and at the top of deal pages.
function dealBadge(p) {
  if (p.deal && !isExpiredDeal(p)) {
    return `<span class="badge deal">${esc(p.deal.headline.split("(")[0].trim())}</span>`;
  }
  return `<span class="badge none">No current promo</span>`;
}

function vendorHost(url) {
  return esc(new URL(url).hostname);
}

// ---------------------------------------------------------------------------
// Homepage blocks
// ---------------------------------------------------------------------------

/* Price/freshness flag badges (PP-PRICE-DROP-FLAGS). Rendered only when the
 * sweep diff actually produced a flag for the slug — never invented. */
function flagBadges(p) {
  const flags = priceFlags[p.slug] || [];
  return flags
    .map((f) =>
      f === "price-drop"
        ? `<span class="badge flag">Price dropped since last check</span>`
        : `<span class="badge flag">New deal</span>`
    )
    .join(" ");
}

function dirRow(p, priceFn = null) {
  const live = p.deal && !isExpiredDeal(p);
  const flags = flagBadges(p);
  return `<li class="dir-row${live ? " has-deal" : ""}" data-slug="${esc(p.slug)}">
    <div class="dir-row-main">
      <h3 class="dir-row-name"><a href="/deals/${esc(p.slug)}.html">${esc(p.name)}</a></h3>
      <p class="dir-row-tag">${esc(p.tagline)}</p>
      <p class="dir-row-best"><strong>Best for:</strong> ${esc(p.best_for)}</p>
    </div>
    <div class="dir-row-side">
      <p class="dir-row-price">${priceFn ? priceFn(p) : fromPrice(p)}</p>
      <p class="dir-row-badge">${dealBadge(p)}${flags ? " " + flags : ""}${canadianBadge(p)} <span class="verified-pill">✓ Verified ${esc(p.last_verified)}</span></p>
    </div>
  </li>`;
}

/* ---- Deal filter UI (PP-DEAL-FILTER) ----
 * Progressive enhancement only: the form ships with `hidden` so no-JS
 * visitors (and crawlers) see the full static list untouched. filter.js
 * fetches /data/deals-index.json, reveals the form, and shows/hides/reorders
 * rows — it never adds deal content. All deal content stays in the static
 * HTML for SEO; the JSON index just makes rows addressable by slug.
 *
 * The filter.js facets are declarative: to add a new facet (e.g. a
 * "Canadian only" toggle), add the control's markup below and one entry in
 * its FACETS array — the UI structure doesn't need rebuilding. */
/* Category pages (PP-SECTIONS) pass includeCategory=false: a single-category
 * page ships no #f-category control, and filter.js skips the missing facet
 * instead of throwing (fail-safe rule).
 * Phase 2 (PP-SECTIONS-PHASE2) adds the `facets` option: {dealsOnly, canadian}
 * booleans toggle the Deals-only and Canadian-only checkboxes, for pages
 * where a facet would be vacuous (e.g. every row on /deals.html is a deal). */
/* filterForm() is the bare filter form (no wrapper). The 11 filter pages
 * (9 category pages, /deals.html, /canadian.html) drop it directly into
 * their own <div class="wrap"> so it is never double-wrapped. */
function filterForm(includeCategory = true, facets = {}) {
  const showDealsOnly = facets.dealsOnly !== false;
  const showCanadian = facets.canadian !== false;
  let catField = "";
  if (includeCategory) {
    const cats = categories;
    const opts = [`<option value="all">All categories</option>`]
      .concat(cats.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`))
      .join("\n          ");
    catField = `<label class="filter-field">Category
          <select id="f-category" name="category">
          ${opts}
          </select>
        </label>\n        `;
  }
  const dealsField = showDealsOnly
    ? `<label class="filter-check"><input type="checkbox" id="f-deals" name="deals-only"> Deals only</label>\n        `
    : "";
  const canadianField = showCanadian
    ? `<label class="filter-check"><input type="checkbox" id="f-canadian" name="canadian-only"> 🇨🇦 Canadian only</label>\n        `
    : "";
  return `<form class="filter-ui" id="deal-filter" hidden aria-label="Filter and sort deals">
      <div class="filter-controls">
        ${catField}${dealsField}${canadianField}<label class="filter-field">Sort by
          <select id="f-sort" name="sort">
            <option value="featured">Featured</option>
            <option value="price-asc">Price: low to high</option>
            <option value="name-asc">Name A, Z</option>
          </select>
        </label>
      </div>
      <p class="filter-count" id="f-count" aria-live="polite"></p>
    </form>`;
}

function indexPage() {
  // PP-GEN-DRIFT (R5): the committed 2026-10-11 homepage restructure is the
  // template (hero, featured-deal editorial cards, tools grid, guide list,
  // category chips, how-we-verify, page-local <style>, and its own header
  // nav). Dynamic slots only: product count in the meta description, the
  // live-deal count in the hero CTA and trust strip, the registry CHECKED
  // date, the hero figure (page-images.json), and the category chips with
  // computed counts. Featured cards are editorial picks and stay static.
  const homeChips = categories
    .map((c) => `        <li><a href="/categories/${slugify(c)}.html">${esc(c)} (${products.filter((p) => p.category === c).length})</a></li>`)
    .join("\n");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>PlanPrice | Verified B2B Software Deals &amp; Pricing</title>
<meta name="description" content="PlanPrice tracks list prices and promotions for ${products.length} B2B software products, re-checked in a full sweep once a month against each vendor's own site.">
<link rel="canonical" href="${SITE_URL}/">
<!-- Open Graph / Twitter cards (PP-OG-IMAGE, 2026-10-04) -->
<meta property="og:type" content="website">
<meta property="og:site_name" content="PlanPrice">
<meta property="og:title" content="PlanPrice | Verified B2B Software Deals &amp; Pricing">
<meta property="og:description" content="PlanPrice tracks list prices and promotions for ${products.length} B2B software products, re-checked in a full sweep once a month against each vendor's own site.">
<meta property="og:url" content="${SITE_URL}/">
<meta property="og:image" content="${SITE_URL}/og-image.jpg">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="PlanPrice | Verified B2B Software Deals &amp; Pricing">
<meta name="twitter:description" content="PlanPrice tracks list prices and promotions for ${products.length} B2B software products, re-checked in a full sweep once a month against each vendor's own site.">
<meta name="twitter:image" content="${SITE_URL}/og-image.jpg">
<link rel="stylesheet" href="/style.css">
<link rel="icon" type="image/png" href="/favicon.png">
<!-- AdSense account verification (Joseph's AdSense signup, 2026-10-01).
     Publisher ID is public by design — AdSense requires it in page source.
     Ad units and ads.txt only AFTER Google approves the account. -->
<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-9041438524909240"
     crossorigin="anonymous"></script>
<meta name='impact-site-verification' value='d3933dd0-8d52-4dd7-b099-5f505aec37fa'>
<script src="/filter.js" defer></script>
<!-- Cloudflare Web Analytics --><script type='module' src='https://static.cloudflareinsights.com/beacon.min.js' data-cf-beacon='{"token": "${CF_BEACON_TOKEN}"}'></script><!-- End Cloudflare Web Analytics -->
<style>
/* Homepage-only section styles (2026-10-11 restructure). Page-local: nothing
   here touches style.css or other pages. */
.tools-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 14px; margin: 18px 0; }
.tool-card { display: block; border: 1px solid var(--line, #e9dfc9); border-radius: 12px; padding: 16px; background: #fffdf8; }
.tool-card h3 { margin: 0 0 6px; font-size: 1.05rem; }
.tool-card p { margin: 0 0 10px; font-size: 0.95rem; }
.guide-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 12px; margin: 18px 0; list-style: none; padding: 0; }
.guide-list li { border: 1px solid var(--line, #e9dfc9); border-radius: 10px; padding: 12px 14px; background: #fff; }
.guide-list a { font-weight: 700; }
.guide-list p { margin: 6px 0 0; font-size: 0.92rem; }
.cat-chips { display: flex; flex-wrap: wrap; gap: 8px; margin: 14px 0 4px; list-style: none; padding: 0; }
.cat-chips a { display: inline-block; padding: 8px 14px; border: 1px solid var(--line, #e9dfc9); border-radius: 999px; background: #fff; text-decoration: none; font-size: 0.92rem; }
.cat-chips a:hover { border-color: #166534; }

.hero-ctas { display: flex; gap: 12px; flex-wrap: wrap; margin: 20px 0 6px; }
.btn-secondary { background: transparent; color: #166534; border: 2px solid #166534; }
.btn-secondary:hover { background: #166534; color: #fff; }
.hero .post-figure img { max-height: 420px; object-fit: cover; width: 100%; }
.featured-deals { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin: 18px 0 4px; }
.featured-deal { border: 1px solid var(--line, #e9dfc9); border-radius: 12px; padding: 18px; background: #fffdf8; }
.featured-deal h3 { margin: 0 0 6px; font-size: 1.15rem; }
.featured-deal .src { font-size: .85rem; color: #6b6252; }
@media (max-width: 700px) { .featured-deals { grid-template-columns: 1fr; } }
.tool-card { transition: border-color .18s ease, transform .18s ease; }
.tool-card:hover { border-color: #166534; transform: translateY(-3px); }
.tool-icon { font-size: 1.6rem; line-height: 1.3; }
.guide-list li { transition: border-color .18s ease; }
.guide-list li:hover { border-color: #166534; }
.verify-strip-list { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
.verify-strip-list li { font-size: .93rem; }
@media (max-width: 700px) { .verify-strip-list { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<div class="disclosure-bar">PlanPrice is setting up affiliate partnerships, right now, links on this page are plain vendor links. <a href="/disclosure.html">Read our affiliate disclosure</a>.</div>
<header class="site-header">
  <div class="wrap header-inner">
    <a class="brand" href="/"><img src="/logo.svg" alt="PlanPrice" height="34"></a>
    <nav class="main-nav">
      <a href="/deals.html" class="active">Deals</a>
      <a href="/canadian.html">Canadian</a>
      <a href="/free.html">Free</a>
      <a href="/top-rated.html">Top rated</a>
      <a href="/compare.html">Compare</a>
      <a href="/guides.html">Guides</a>
      <a href="/glossary.html">Glossary</a>
      <a href="/tools.html">Tools</a>
      <a href="/calculators.html">Calculators</a>
      <a href="/about.html">About</a>
    </nav>
  </div>
</header>
<section class="hero">
  <div class="wrap">
    <p class="kicker">Verified Pricing · Last Full Sweep ${LAST_FULL_SWEEP}</p>
    <h1>B2B software deals, with the receipts.</h1>
    <p class="lead">Real list prices and current promotions, every deal claim links to the vendor's own page so you can check it yourself.</p>
    <div class="hero-ctas"><a class="btn" href="/deals.html">Browse ${liveDeals(products).length} verified deals</a><a class="btn btn-secondary" href="/tools/deal-verifier.html">Verify a deal free</a></div>${figFor("index").trim()}


  </div>
</section>
<div class="trust-strip">
  <div class="wrap trust-strip-inner">
    <span class="trust-stat"><strong>${products.length}</strong> products tracked</span>
    <span class="trust-dot" aria-hidden="true">·</span>
    <span class="trust-stat"><strong>${liveDeals(products).length}</strong> live deals</span>
    <span class="trust-dot" aria-hidden="true">·</span>
    <span class="trust-stat">Last Full Price Sweep <time datetime="${LAST_FULL_SWEEP}">${LAST_FULL_SWEEP}</time> · Spot Checks Logged Between Sweeps</span>
  </div>
</div>
<main>
    <section class="section" aria-label="Featured report">
    <div class="wrap">
      <h2 class="section-title">From Our Own Price Checks</h2>
      <p class="section-sub">Our first party data publication: the <a href="/reports/canadian-saas-pricing-2026.html">Canadian SaaS Pricing Report 2026</a> reports what our dated price checks across 184 tracked vendors actually showed, including the five real list price changes of fall 2026. The 184 counts every vendor in our research store; the 49 products tracked on this page are the ones with full verified deal pages.</p>
    </div>
</section>
    <section class="section featured" aria-label="Featured deals">
    <div class="wrap">
      <h2 class="section-title">Featured deals</h2>
      <p class="section-sub">Live promotions we've confirmed on the vendor's own site. <a href="/deals.html">See all current promos</a>.</p>
      <div class="featured-deals">
        <div class="featured-deal">
          <p class="kicker">Deal spotlight</p>
          <h3><a href="/deals/freshbooks.html">FreshBooks</a></h3>
          <p><strong>80% off for 4 months</strong> for new subscribers</p>
          <p>Simple invoicing and accounting built for Canadian freelancers and small teams.</p>
          <p class="src">✓ Vendor-verified <time datetime="2026-10-25">2026-10-25</time>, source: <a href="https://www.freshbooks.com/en-ca/pricing" target="_blank" rel="noopener">www.freshbooks.com</a>.</p>
          <p><a class="btn" href="/deals/freshbooks.html">See pricing &amp; deal</a></p>
        </div>
        <div class="featured-deal">
          <p class="kicker">Verified promo</p>
          <h3><a href="/deals/quickbooks.html">QuickBooks Online</a></h3>
          <p><strong>90% off for 6 months</strong> for new subscribers (EasyStart C$3/mo, list C$30)</p>
          <p>The accounting suite most Canadian accountants already know.</p>
          <p class="src">✓ Vendor-verified <time datetime="2026-10-25">2026-10-25</time>, details on the deal page.</p>
          <p><a class="btn" href="/deals/quickbooks.html">See pricing &amp; deal</a></p>
        </div>
        <div class="featured-deal">
          <p class="kicker">New promo</p>
          <h3><a href="/deals/xero.html">Xero</a></h3>
          <p><strong>80% off your first 3 months</strong> for new customers</p>
          <p>Cloud accounting with unlimited users on every plan.</p>
          <p class="src">✓ Spot-checked <time datetime="2026-11-13">2026-11-13</time>, source: <a href="https://www.xero.com/ca/pricing-plans" target="_blank" rel="noopener">www.xero.com</a>. Last full sweep ${LAST_FULL_SWEEP}.</p>
          <p><a class="btn" href="/deals/xero.html">See pricing &amp; deal</a></p>
        </div>
        <div class="featured-deal">
          <p class="kicker">New promo</p>
          <h3><a href="/deals/shopify.html">Shopify</a></h3>
          <p><strong>$1/month for 3 months</strong> for new merchants (Basic, Grow and Advanced)</p>
          <p>The default storefront platform for selling online.</p>
          <p class="src">✓ Vendor-verified <time datetime="2026-10-25">2026-10-25</time>, source: <a href="https://www.shopify.com" target="_blank" rel="noopener">www.shopify.com</a>.</p>
          <p><a class="btn" href="/deals/shopify.html">See pricing &amp; deal</a></p>
        </div>
        <div class="featured-deal">
          <p class="kicker">New promo</p>
          <h3><a href="/deals/mailchimp.html">Mailchimp</a></h3>
          <p><strong>15% off your first 12 months</strong> (accounts with 10,000+ contacts)</p>
          <p>Email and SMS marketing for growing lists.</p>
          <p class="src">✓ Vendor-verified <time datetime="2026-10-25">2026-10-25</time>, source: <a href="https://mailchimp.com" target="_blank" rel="noopener">mailchimp.com</a>.</p>
          <p><a class="btn" href="/deals/mailchimp.html">See pricing &amp; deal</a></p>
        </div>

      </div>
    </div>
  </section>
  <section class="section tools-feature" aria-label="Free pricing tools">
    <div class="wrap">
      <h2 class="section-title">Free pricing tools</h2>
      <p class="section-sub">Free interactive tools built on our verified pricing data, plus twenty-two small business calculators. No sign-up, everything runs in your browser. <a href="/tools.html">See all tools</a>.</p>
      <div class="tools-grid">
        <div class="tool-card">
          <div class="tool-icon" aria-hidden="true">🔍</div>
          <h3><a href="/tools/deal-verifier.html">Deal Verifier</a></h3>
          <p>A vendor claims "50% off"? See the real percentage off, the true annual cost, and red flags, checked against verified list prices.</p>
        </div>
        <div class="tool-card">
          <div class="tool-icon" aria-hidden="true">📈</div>
          <h3><a href="/tools/renewal-hike-checker.html">Renewal Hike Checker</a></h3>
          <p>Your renewal went up. Enter last year's and this year's totals for the real percentage change and a plain-English read.</p>
        </div>
        <div class="tool-card">
          <div class="tool-icon" aria-hidden="true">🧾</div>
          <h3><a href="/tools/fee-decoder.html">Fee Decoder</a></h3>
          <p>Paste pricing-page fine print; get hidden-cost phrases highlighted with plain-English explainers. Private by design.</p>
        </div>
        <div class="tool-card">
          <div class="tool-icon" aria-hidden="true">🧱</div>
          <h3><a href="/tools/stack-budget-builder.html">Stack Budget Builder</a></h3>
          <p>Pick one product per category and watch your whole software stack's monthly and annual cost add up.</p>
        </div>
        <div class="tool-card">
          <div class="tool-icon" aria-hidden="true">🎯</div>
          <h3><a href="/tools/tier-finder.html">Tier Finder</a></h3>
          <p>Six questions, one honest answer: free, starter, or professional tier, with the reasoning shown.</p>
        </div>
        <div class="tool-card">
          <div class="tool-icon" aria-hidden="true">🧮</div>
          <h3><a href="/tools/true-cost-calculator.html">True Cost Calculator</a></h3>
          <p>Compare per-seat vs flat-rate pricing for your team size, with CAD conversion and year-two projections.</p>
        </div>
        <div class="tool-card">
          <div class="tool-icon" aria-hidden="true">📊</div>
          <h3><a href="/calculators.html">Small Business Calculators</a></h3>
          <p>Twenty-two free calculators beyond software pricing: break-even, Canadian payroll cost, HST/GST, freelance rates, CAC, LTV, runway, and more.</p>
        </div>
      </div>
    </div>
  </section>
  <section class="section home-guides" aria-label="Buying guides">
    <div class="wrap">
      <h2 class="section-title">Buying guides</h2>
      <p class="section-sub">The playbooks behind the tools, how to negotiate, when vendors discount, and where the hidden fees live. <a href="/guides.html">All 141 guides</a>.</p>
      <ul class="guide-list">
        <li><a href="/guides/negotiate-saas-renewal.html">How to Negotiate Your SaaS Renewal (and What Discounts to Ask For)</a><p>When to start, what to ask for, and realistic discount ranges for Canadian small businesses.</p></li>
        <li><a href="/guides/stack-saas-discounts.html">How to Stack SaaS Discounts Without Breaking Terms</a><p>Which discounts legitimately combine: annual billing, promo codes, nonprofit pricing, referral credits.</p></li>
        <li><a href="/guides/saas-discount-calendar.html">When SaaS Actually Goes on Sale: A Deal-Timing Guide</a><p>Black Friday season, fiscal year-end, new year, back-to-school, the vendor discount calendar.</p></li>
        <li><a href="/guides/annual-vs-monthly-math.html">Annual vs Monthly Billing: The Prepay Math for Small Businesses</a><p>Break-even months, effective discount rates, and the cash-flow trade-off of paying annually.</p></li>
        <li><a href="/guides/hidden-payment-fees.html">Hidden Fees in Payment Processing (What Canadian Businesses Actually Pay)</a><p>Beyond the headline rate: the fees that inflate what Canadian businesses actually pay.</p></li>
        <li><a href="/guides/per-seat-vs-flat-pricing.html">Per-Seat vs Flat-Rate Pricing: Which Actually Costs Less?</a><p>Real math on per-seat, flat-rate, and usage-based pricing, and the crossover point.</p></li>
      </ul>
    </div>
  </section>
    <section class="section browse" aria-label="Browse by category">
    <div class="wrap">
      <h2 class="section-title">Browse by category</h2>
      <p class="section-sub">${products.length} products across ${categories.length} categories. <a href="/deals.html">See all ${products.length} products on Deals →</a></p>
      <ul class="cat-chips">
${homeChips}
      </ul>
    </div>
  </section>
  <section class="verify-steps section">
  <div class="wrap">
    <h2 class="section-title">How we verify</h2>
    <ol class="verify-steps-list verify-strip-list">
      <li><strong>Check the vendor's own pricing page.</strong> We read current list prices straight from the vendor's public pricing page, not a review, not an aggregator.</li>
      <li><strong>Link every deal claim.</strong> When a vendor runs a public promotion, the headline links to the vendor's own page so you can confirm the offer yourself.</li>
      <li><strong>Re-check once a month, in full.</strong> PlanPrice re-checks every tracked product's list prices and promotions in a full sweep once a month. Each page shows the date of the last full sweep that covered it, and any spot check since then is logged as a spot check.</li>
    </ol>
  </div>
</section>
  
</main>
${footer()}`;
}

// ---------------------------------------------------------------------------
// Deal pages
// ---------------------------------------------------------------------------

/* F3 verification-freshness (PP-OVERNIGHT-5): the Verified row renders the
 * product's last_verified as an absolute date ("Sep 30, 2026" — idempotent,
 * never "days ago"). The optional `extra` slot lets compare pages append
 * the F5 first-year-cost item without touching deal pages. */
function factsStrip(p, extra = "", batch = false) {
  const promo = p.deal && !isExpiredDeal(p)
    ? `<span class="badge deal">${esc(p.deal.headline)}</span>`
    : "No public promo, standard list prices";
  const flags = flagBadges(p);
  const expiry = p.deal && p.deal.end_date
    ? `<div class="facts-item"><dt>Offer ends</dt><dd><time datetime="${esc(p.deal.end_date)}">${esc(p.deal.end_date)}</time></dd></div>`
    : "";
  return `<dl class="facts-strip">
    <div class="facts-item"><dt>Starting price</dt><dd>${fromPrice(p, true, p.hand_built ? PRICE_MODE.PAREN : PRICE_MODE.STANDARD)}</dd></div>
    <div class="facts-item"><dt>Current promo</dt><dd>${promo}${flags ? " " + flags : ""}</dd></div>
    <div class="facts-item"><dt>Category</dt><dd>${esc(p.category)}</dd></div>
    <div class="facts-item"><dt>Verified</dt><dd>Prices verified <time datetime="${esc(p.last_verified)}">${esc(fmtDate(p.last_verified))}</time></dd></div>
    <div class="facts-item"><dt>Vendor</dt><dd><a href="${esc(p.vendor_homepage)}" target="_blank" rel="noopener">${vendorHost(p.vendor_homepage)}</a></dd></div>${expiry || extra ? `
    ${expiry}${extra}
  </dl>` : batch ? `
  </dl>` : `
    
  </dl>`}`;
}

/* F3: "Deal verified <date>" for deals with a verified_date; when the deal
 * is more than 45 days older than the build CHECKED date, a staleness badge
 * renders instead of silent trust. isStale() is pure (freshness.mjs) so the
 * comparator is unit-testable. */
function dealVerifiedLine(p) {
  if (!(p.deal && p.deal.verified_date)) return "";
  const vd = p.deal.verified_date;
  const badge = isStale(vd, CHECKED)
    ? ` <span class="badge stale">Re-check before buying, last verified ${esc(fmtDate(vd))}</span>`
    : "";
  return `<p class="deal-verified">Deal verified <time datetime="${esc(vd)}">${esc(fmtDate(vd))}</time>${badge}</p>`;
}

/* F5 first-year cost (PP-OVERNIGHT-5): compare pages only — starting-tier
 * price × 12, labeled. Returns "" (renders nothing) for quote/free/
 * per-transaction starting tiers: an honest gap, never a guess. */
function firstYearItem(p) {
  const fy = firstYear(p);
  if (!fy) return "";
  return `<div class="facts-item"><dt>First-year cost (starting tier)</dt><dd>${esc(fy.text)}</dd></div>`;
}

function verificationBox(p, batch = false) {
  const base = `<aside class="verify">
      <h2>Deal verification</h2>`;
  if (p.deal && !isExpiredDeal(p)) {
    const expiry = p.deal.end_date
      ? `<p class="verify-expiry">Vendor offer ends <time datetime="${esc(p.deal.end_date)}">${esc(p.deal.end_date)}</time>.</p>`
      : "";
    return `${base}
      <p class="verify-headline">${esc(p.deal.headline)}</p>
      ${dealVerifiedLine(p)}
      <p class="verify-src">Source: <a href="${esc(p.deal.source_url)}" target="_blank" rel="noopener">${vendorHost(p.deal.source_url)}</a>.</p>
      ${expiry}<p class="verify-note">Promotions change. Confirm the current offer on the vendor's page before buying.</p>
    </aside>`;
  }
  if (p.deal && isExpiredDeal(p)) {
    return `${base}
      <p class="verify-headline">${esc(p.deal.headline)}</p>
      ${dealVerifiedLine(p)}
      <p class="verify-note">This promotion ended <time datetime="${esc(p.deal.end_date)}">${esc(p.deal.end_date)}</time>. Prices below are standard list.</p>
    </aside>`;
  }
  return `${base}
      <p>No public promotion found (checked ${batch ? esc(p.batch_checked_date || p.last_verified) : CHECKED}). Prices ${batch ? "shown are" : "below are"} standard list.</p>
    </aside>`;
}

// Conditional per §11: rendered only when a vendor-sourced claim
// instruction exists in the data (deal.claim). Absent today.
function claimBlock(p) {
  if (!(p.deal && p.deal.claim)) return "";
  return `<section class="section claim">
      <h2>How to claim this offer</h2>
      <p>${esc(p.deal.claim)}</p>
    </section>`;
}

/* F1 annual-billing savings (PP-OVERNIGHT-5): a callout renders under a
 * tier's notes ONLY when the notes match one of the P1–P4 shapes in
 * tools/savings.mjs. No match → no callout (honest gap, never an estimate).
 * `~N% off` notes (semrush) render verbatim with no dollar figure. The
 * callout is derived in savings.mjs so the lint can pin the exact strings. */
function annualCallout(t) {
  const sv = tierSavings(t);
  if (!sv) return "";
  return `\n      <p class="annual-callout">${esc(sv.callout)}</p>`;
}

// PP-SERP-DESC-PAGES (2026-10-11): products without pricing_tiers get an
// honest "pricing on request" block instead of crashing the generator.
function pricingTable(p) {
  if (!p.pricing_tiers || !p.pricing_tiers.length) {
    return `<section class="section pricing">
      <h2>Pricing</h2>
      <p>Pricing is not published on the vendor's site — contact the vendor for a quote.</p>
    </section>`;
  }
  const rows = p.pricing_tiers.map(t => `<tr>
      <th scope="row">${esc(t.name)}</th>
      <td class="price">${esc(t.price)}</td>
      <td>${esc(t.cadence)}</td>
      <td>${esc(t.notes)}${annualCallout(t)}</td>
    </tr>`).join("\n");
  return `<section class="section pricing">
      <h2>Pricing</h2>
      <div class="table-scroll">
      <table class="tiers">
        <caption>${esc(p.name)} list prices, verified ${esc(p.last_verified)}.</caption>
        <thead><tr><th scope="col">Plan</th><th scope="col">Price</th><th scope="col">Cadence</th><th scope="col">Notes</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      </div>
      <p class="fine">Always confirm on the vendor's pricing page before purchasing, plans and prices change.</p>
    </section>`;
}

/* PP-NON-AFFILIATE-VENDORS: products with affiliate status "none" get a
 * plain outbound button — never "sponsored", never an affiliate URL — plus a
 * blunt no-relationship line. PP-GEN-DRIFT (2026-11-10, R2): every other
 * non-live product (pending-approval, or no affiliate object at all) renders
 * the plain vendor-link form the committed tree uses — a real link to the
 * vendor homepage plus the direct-link fine print. The old inert "#"
 * placeholder button is gone; it never matched the live site. */
function cta(p, batch = false) {
  if (affiliateLive(p)) {
    if (p.affiliate.url) {
      return `<a href="${esc(p.affiliate.url)}" class="btn affiliate-cta" data-program="${esc(p.affiliate.program)}" target="_blank" rel="sponsored noopener">Check the current price</a>
    <p class="fine">${AFFILIATE_BLUNT} See our <a href="/disclosure.html">affiliate disclosure</a>.</p>`;
    }
    console.warn(`WARN: ${p.slug} has a live affiliate status but no affiliate URL in data — rendering the plain vendor-link CTA.`);
  }
  if (affiliateNone(p)) {
    return `<a href="${esc(p.vendor_homepage)}" class="btn vendor-cta" target="_blank" rel="noopener">Visit ${esc(p.name)} →</a>
    <p class="fine no-affiliate">PlanPrice has no affiliate relationship with ${esc(p.name)}, we earn nothing if you choose them.</p>`;
  }
  return `${batch ? "" : `<!-- AFFILIATE PLACEHOLDER: light when Joseph approves -->
    `}<a href="${esc(p.vendor_homepage)}" class="btn" target="_blank" rel="noopener">Check the current price</a>
    <p class="fine">Direct link to the vendor site. See our <a href="/disclosure.html">affiliate disclosure</a>.</p>`;
}

function relatedRows(p, batch = false) {
  const rel = products
    .filter((q) => q.slug !== p.slug)
    .sort((a, b) => Number(b.category === p.category) - Number(a.category === p.category))
    .slice(0, 3)
    .map((r) => `<li class="dir-row">
    <div class="dir-row-main">
      <h3 class="dir-row-name"><a href="/deals/${esc(r.slug)}.html">${esc(r.name)}</a></h3>
      <p class="dir-row-tag">${esc(r.tagline)}</p>
    </div>
    <div class="dir-row-side">
      <p class="dir-row-price">${batch ? fromPrice(r, true, p.batch_amount_related ? PRICE_MODE.AMOUNT : PRICE_MODE.PAREN) : fromPrice(r)}</p>
      <p class="dir-row-badge">${dealBadge(r)}</p>
    </div>
  </li>`)
    .join("\n");
  // Head-to-head link (PP-SECTIONS): participants only — non-participants
  // get nothing. Link copy is mechanical ("Head-to-head: <vs-join title>").
  const set = setForSlug(p.slug);
  const h2h = set
    ? `<p class="h2h-link"><a href="/compare/${esc(set.slug)}.html">Head-to-head: ${esc(set.title)}</a></p>`
    : "";
  return `<aside class="section related">
        <h2>Related deals</h2>
        ${h2h}<ul class="dir-rows">${rel}</ul>
      </aside>`;
}

function dealPage(p) {
  const batch = !!p.batch_template;
  const slotBare = batch || !!p.hand_built;
  const canLine = canadianLine(p);
  return `${head(
    `${p.name} Pricing & Deals (Verified ${p.last_verified}) | PlanPrice`,
    // PP-GEN-DRIFT (R10): the committed SERP copy wins. products.json carries
    // a per-product meta_description extracted verbatim from the committed
    // deal pages (incl. the " Checked <date> by Mike, editor of PlanPrice."
    // suffix on 37 of them); the PP-SERP-DESC-PAGES formula remains only as
    // the fallback for a future product that has no extracted meta yet.
    p.meta_description || `${p.name} verified list pricing and current promotions. ${p.tagline}`,
    `/deals/${p.slug}.html`,
    "",
    { bare: batch, noTrunc: !!p.meta_description }
  )}
${header(batch ? null : "/")}
<main>
  <div class="wrap">
    <p class="breadcrumbs"><a href="/">All deals</a> › ${esc(p.name)}</p>
    <article class="product">
      <p class="card-cat">${esc(p.category)}</p>
      <h1>${esc(p.name)}</h1>
      <p class="lead">${esc(p.lead || p.tagline)}</p><p class="byline">By <a href="/authors/mike.html">Mike</a>, Editor · Prices on this page are checked against the vendor's own pricing page. See <a href="/methodology.html">How PlanPrice verifies</a>.</p>${figFor(`deals/${p.slug}`)}${canLine ? `
      ${canLine}` : slotBare ? "" : "\n      "}
      <div class="facts-wrap">
        ${factsStrip(p, "", batch)}
      </div>
      <section class="section overview">${p.similar_to ? `
        <p class="similar-to">Think of it as: <strong>${esc(p.similar_to)}</strong>.</p>` : slotBare ? "" : "\n        "}
        <p>${esc(p.description)}</p>
        <p><strong>Best for:</strong> ${esc(p.best_for)}</p>${p.canadian_note ? `
        <p><strong>Canadian note:</strong> ${esc(p.canadian_note)}</p>` : ""}
      </section>
      ${batch ? pricingTable(p).replace("</tr></tbody>", "</tr>\n</tbody>") : pricingTable(p)}${!batch && pageExtras[`deals/${p.slug}`] ? `
      ${pageExtras[`deals/${p.slug}`]}` : ""}${meterSection(p)}${batch ? `
      ${extraFor(`deals/${p.slug}`).trimStart()}
      ${verificationBox(p, true)}
      ${priceHistorySection(p, true)}` : `
      ${reviewsSection(p)}
      ${scoreSection(p)}
      ${verificationBox(p)}
      ${claimBlock(p)}
      ${priceHistorySection(p)}`}
      <section class="section cta-block">${batch ? `
    ${cta(p, batch)}` : `
        ${cta(p, batch)}`}
      </section>
      ${relatedRows(p, batch)}
    </article>
  </div>
</main>
${footer()}${batch ? "\n" : ""}`;
}

// ---------------------------------------------------------------------------
// Category pages + head-to-head compare pages (PP-SECTIONS)
// ---------------------------------------------------------------------------

/* "Head-to-head" banner for a category page: rendered only when a compare
 * set exists for the category (Accounting / Payments & POS / SEO &
 * Marketing today). Categories with no set get no banner. */
function h2hBannerLink(c) {
  const sets = setsForCategory(c);
  if (!sets.length) return "";
  return `<p class="h2h-banner">${sets
    .map((s) => `<a href="/compare/${esc(s.slug)}.html">Head-to-head: ${esc(s.title)}</a>`)
    .join("\n")}</p>`;
}

/* One page per distinct products[].category. H1 is the category name
 * verbatim; the intro line is a mechanical count/date — no category
 * descriptions exist in the data, so none are written. Rows reuse dirRow()
 * (with data-slug for no-JS addressability); the filter ships with only
 * #f-deals, #f-canadian, #f-sort — no category facet. */
function categoryPage(c) {
  const items = products
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => p.category === c)
    .sort((a, b) => sortPriority(a.p) - sortPriority(b.p) || a.i - b.i);
  const rows = items.map(({ p }) => dirRow(p)).join("\n");
  const n = items.length;
  const plural = n === 1 ? "" : "s";
  return `${head(
    `${c} Pricing & Deals | PlanPrice`,
    `${c} software: verified pricing and current promotions. ${n} product${plural} tracked, checked ${CHECKED}.`,
    `/categories/${slugify(c)}.html`,
    '\n<script src="/filter.js" defer></script>'
  )}
${header(null)}
<main>
  <div class="wrap" id="all-deals">
    <p class="breadcrumbs"><a href="/">All deals</a> › ${esc(c)}</p>
    <h1 class="page-title">${esc(c)}</h1>
    <p class="section-sub">${n} product${plural} tracked · Last Full Sweep ${LAST_FULL_SWEEP} · Each Row Shows Its Own Check Date</p>${figFor(`categories/${slugify(c)}`).trimEnd()}
    ${h2hBannerLink(c)}${extraFor(`categories/${slugify(c)}`)}
    ${filterForm(false)}
    <section class="dir-cat" id="cat-${slugify(c)}" aria-label="${esc(c)}">
      <ul class="dir-rows">${rows}</ul>
    </section>${pageExtras[`categories-howto/${slugify(c)}`] ? "\n\n    " + pageExtras[`categories-howto/${slugify(c)}`] : ""}
    ${transparencySection(c)}
  </div>
</main>
${footer()}`;
}

/* Compare index: mechanical list of the 3 sets. Set titles are the
 * vs-joined product names (validated mechanical in the loader above). */
function compareIndexPage() {
  const items = allCompareSets
    .map((s) => `<li class="compare-row">
      <h2 class="compare-row-title"><a href="/compare/${esc(s.slug)}.html">${esc(s.title)}</a></h2>
      <p class="compare-row-meta">${s.editorial ? s.category : esc(s.category)} · ${s.products.length} products</p>
    </li>`)
    .join("\n");
  return `${head(
    "Compare | PlanPrice",
    `Head-to-head comparisons of rival B2B software: verified pricing, current deals, and user feedback side by side. ${allCompareSets.length} comparisons tracked.`,
    "/compare.html"
  )}
${header("/compare.html")}
<main>
  <div class="wrap">
    <p class="breadcrumbs"><a href="/">All deals</a> › Compare</p>
    <h1 class="page-title">Compare</h1>
    <p class="section-sub">${allCompareSets.length} head-to-head comparisons tracked</p>${extraFor("compare-index")}
    <ul class="compare-rows">${items}</ul>
  </div>
</main>
${footer()}`;
}

/* "Consider X if…" is the ONLY fit guidance on compare pages: the verbatim
 * best_for string per product. No synthesis, no verdict, no winner language. */
function fitBlock(p) {
  return `<section class="section fit">
      <h2>Consider ${esc(p.name)} if…</h2>
      <p><strong>Best for:</strong> ${esc(p.best_for)}</p>
    </section>`;
}

/* One page per compare set: per-product columns reusing factsStrip(),
 * pricingTable(), reviewsSection() (only when hasReviews(p)) and
 * scoreSection() (renders nothing on a missing entry) — the identical
 * components and strings as the deal pages. The F5 first-year-cost item is
 * appended to each column's facts strip (compare pages only). */

/* ---- Compare-page additions (PP-FIRSTYEAR-COST, FEAT-PP-ALTERNATIVES-TABLE,
 * PP-VERIFY-TABLE) ----
 * All three render only from verified data already on the page's inputs
 * (products.json tiers, review-scores.json). Gaps render as honest labels,
 * never estimates. */

// Aggregate review row per scored product (review-rank rules: mean of the
// available G2/Capterra scores, total review count), keyed by slug.
const scoreRowBySlug = new Map(rankByAvg(products, reviewScores).map((r) => [r.slug, r]));

function alternativesSection(set) {
  const inSet = new Set(set.products.map((p) => p.slug));
  const alts = products
    .filter((p) => p.category === set.category && !inSet.has(p.slug))
    .map((p) => ({ p, row: scoreRowBySlug.get(p.slug) || null }))
    .sort((a, b) => {
      if (a.row && b.row)
        return b.row.avg - a.row.avg || b.row.totalReviews - a.row.totalReviews || a.p.name.localeCompare(b.p.name);
      if (a.row) return -1;
      if (b.row) return 1;
      return a.p.name.localeCompare(b.p.name);
    });
  if (!alts.length) return "";
  const rows = alts
    .map(({ p, row }) => `<tr>
      <th scope="row"><a href="/deals/${esc(p.slug)}.html">${esc(p.name)}</a></th>
      <td>${fromPrice(p, false)}</td>
      <td>${row ? `${esc(row.avgText)} average · ${row.totalReviews.toLocaleString("en-US")} reviews` : "Not enough reviews"}</td>
      <td>${esc(p.best_for || "")}</td>
    </tr>`)
    .join("\n");
  return `<section class="section alternatives">
      <h2>Other ${esc(set.category)} options to compare</h2>
      <p>Same category, not part of this comparison. Starting prices are verified list prices. Review scores average each product's G2 and Capterra ratings, checked ${esc(reviewScores.checked)}.</p>
      <div class="table-scroll">
      <table class="tiers">
        <caption>Other ${esc(set.category)} products tracked by PlanPrice.</caption>
        <thead><tr><th scope="col">Product</th><th scope="col">Starting price</th><th scope="col">Review score</th><th scope="col">Best for</th></tr></thead>
        <tbody>${rows}
</tbody>
      </table>
      </div>
    </section>`;
}

function firstYearSection(set) {
  const sized = [];
  const excluded = [];
  for (const p of set.products) {
    const r = seatYearCosts(p);
    if (!r) continue;
    if (r.excluded === "usage-metered") excluded.push(`${p.name} (priced by usage meter)`);
    else if (r.excluded === "per-transaction") excluded.push(`${p.name} (per-transaction pricing)`);
    else if (r.excluded === "user-banded") excluded.push(`${p.name} (priced in user bands)`);
    else if (r.excluded === "composite-price") excluded.push(`${p.name} (base plus per-person pricing)`);
    else if (r.excluded) excluded.push(p.name);
    else sized.push({ p, r });
  }
  if (!sized.length) return "";
  const rows = sized
    .map(({ p, r }) => `<tr>
      <th scope="row"><a href="/deals/${esc(p.slug)}.html">${esc(p.name)}</a> (${esc(r.tier)})</th>
      ${TEAM_SIZES.map((s) => `<td class="price">${esc(fmtMoney(r.sigil, r.costs[s]))}</td>`).join("")}
    </tr>`)
    .join("\n");
  const note = excluded.length
    ? `\n      <p class="fine">Not shown: ${esc(excluded.join("; "))}. Their first-year cost depends on usage, so no seat-based figure is honest. See the pricing tables above.</p>`
    : "";
  return `<section class="section first-year">
      <h2>First-year cost at standard team sizes</h2>
      <p>Each product's starting paid tier at list price, before taxes, for a full first year. Flat-rate plans cost the same at every size shown; per-seat plans scale with the team.</p>
      <div class="table-scroll">
      <table class="tiers">
        <caption>First-year list cost by team size. PlanPrice, from verified pricing.</caption>
        <thead><tr><th scope="col">Product (starting paid tier)</th>${TEAM_SIZES.map((s) => `<th scope="col">${s} seats</th>`).join("")}</tr></thead>
        <tbody>${rows}
</tbody>
      </table>
      </div>${note}
    </section>`;
}

/** PP-SPONSOR-DISCLOSE: short "how other directories rank" explainer for
 * compare pages. Facts are from the directories' own published pages,
 * checked 2026-11-10: Capterra's transparency page states it earns referral
 * fees for sponsored profiles and that sponsored profiles may appear first
 * on its product listings; G2's own plan pages state it sells advertising
 * in sponsored positions on category and competitor pages, and that paying
 * does not change its organic ranking or Grid scores. No other claims. */
function directoriesSection() {
  return `<section class="section directories">
      <h2>How other directories rank</h2>
      <p>On Capterra, vendors pay referral fees for sponsored profiles, and Capterra's own transparency page says sponsored profiles may appear first on its product listings. On G2, vendors can buy advertising in sponsored positions on category and competitor pages; G2 says paying does not change its organic ranking or Grid scores. On PlanPrice, no vendor can pay for placement: listings run in our editorial featured order, every listing shows its verified starting price or is marked Custom where no list price is published, and our full method is on the <a href="/methodology.html">methodology page</a>.</p>
    </section>`;
}

const transparencyCache = new Map();
/* "What counts toward the price" sections (Batch F: PP-METER-DEFINITION,
 * PP-ENTRY-CAP-REAL-PRICE, PP-GUEST-AUTOCHARGE, PP-SEAT-BUCKET-COST).
 * Rendered only for products carrying the verified data fields; every
 * statement comes from the field text, which is sourced from the vendor's
 * own pricing or help pages with a check date (see data/products.json). */
function meterSection(p) {
  const blocks = [];
  if (p.meter) {
    blocks.push(`      <section class="section meter">
        <h2>What counts toward the price</h2>
        <p><strong>Meter:</strong> ${esc(p.meter.unit)}. ${esc(p.meter.counts)}</p>
        <p><strong>Seats:</strong> ${esc(p.meter.seats)}</p>
        <p class="section-sub">Meter definition checked ${esc(p.meter.checked)} against the vendor's published pricing and help pages.</p>
      </section>`);
  }
  if (p.entry_cap) {
    const next = (p.pricing_tiers || []).find((t) => t.name === p.entry_cap.next_tier);
    const nextLine = next ? `<p><strong>Real entry price:</strong> if you regularly pass the cap, budget for ${esc(next.name)} at ${esc(next.price)}${/^\//.test(next.cadence || "") ? esc(next.cadence) : ` ${esc(next.cadence || "")}`} instead of the entry price.</p>` : "";
    blocks.push(`      <section class="section meter">
        <h2>The entry plan cap</h2>
        <p>${esc(p.entry_cap.cap)} ${esc(p.entry_cap.counting)}</p>
        ${nextLine}
        <p class="section-sub">Cap rules checked ${esc(p.entry_cap.checked)} against the vendor's published pricing page.</p>
      </section>`);
  }
  if (p.guest_billing) {
    blocks.push(`      <section class="section meter">
        <h2>Guest billing: an invite can add a paid seat</h2>
        <p>${esc(p.guest_billing.included)}</p>
        <p>${esc(p.guest_billing.autocharge)}</p>
        <p>${esc(p.guest_billing.internal)}</p>
        <p class="section-sub">Guest billing rules checked ${esc(p.guest_billing.checked)} against the vendor's published help pages.</p>
      </section>`);
  }
  if (p.seat_buckets) {
    const seatTiers = (p.pricing_tiers || [])
      .filter((t) => /per seat/.test(t.cadence || "") && Number.isFinite(numOf(t.price)))
      .map((t) => ({ name: t.name, amount: numOf(t.price), sigil: sigilOf(t.price) }));
    const top = seatTiers[seatTiers.length - 1];
    let table = "";
    if (seatTiers.length && top) {
      const head = seatTiers.map((t) => `<th>${esc(t.name)} per month</th>`).join("");
      const rows = [];
      for (let n = 1; n <= 25; n++) {
        const b = billedSeats(n);
        const cells = seatTiers.map((t) => `<td>${fmtMoney(t.sigil, b * t.amount)}</td>`).join("");
        const eff = fmtMoney(top.sigil, (b * top.amount) / n);
        rows.push(`<tr><td>${n}</td><td>${b}</td>${cells}<td>${eff}</td></tr>`);
      }
      table = `
        <div class="table-scroll"><table class="price-table bucket-table">
          <thead><tr><th>People on the team</th><th>Seats billed</th>${head}<th>Effective cost per person on ${esc(top.name)}</th></tr></thead>
          <tbody>
${rows.join("\n")}
          </tbody>
        </table></div>
        <p class="section-sub">Monthly totals use the per seat prices billed annually from the pricing table above. Effective cost per person divides the ${esc(top.name)} monthly total by the people actually using it.</p>`;
    }
    blocks.push(`      <section class="section meter">
        <h2>Seat buckets: billed seats vs people</h2>
        <p>${esc(p.seat_buckets.rule)}</p>${table}
        <p class="section-sub">Bucket rule checked ${esc(p.seat_buckets.checked)} against the vendor's published support pages.</p>
      </section>`);
  }
  if (p.seat_reduction) {
    blocks.push(`      <section class="section meter">
        <h2>Seat reductions: when the count can go down</h2>
        <p><strong>Mid term:</strong> ${esc(p.seat_reduction.mid_term)}</p>
        <p><strong>Reduction window:</strong> ${esc(p.seat_reduction.window)}</p>
        <p><strong>Scheduled for renewal:</strong> ${esc(p.seat_reduction.schedule_ahead)}</p>
        <p><strong>What flexibility costs:</strong> ${esc(p.seat_reduction.flexibility_premium)}</p>
        <p>${esc(p.seat_reduction.worked_example)}</p>
        <p class="section-sub">Seat reduction rules checked ${esc(p.seat_reduction.checked)} against the vendor's published terms and CSP partner guides. Source: ${esc(p.seat_reduction.source)}.</p>
      </section>`);
  }
  return blocks.join("\n");
}

/* One-line flags for compare pages: members carrying any Batch F field. */
function compareMeterLines(set) {
  const lines = [];
  for (const entry of set.products || []) {
    const p = typeof entry === "object" ? entry : productBySlug.get(entry);
    if (!p) continue;
    if (p.meter) lines.push(`<li><strong>${esc(p.name)}:</strong> metered on ${esc(p.meter.unit.toLowerCase())}; ${esc(p.meter.counts)}</li>`);
    if (p.entry_cap) lines.push(`<li><strong>${esc(p.name)}:</strong> ${esc(p.entry_cap.cap)} ${esc(p.entry_cap.counting)}</li>`);
    if (p.guest_billing) lines.push(`<li><strong>${esc(p.name)}:</strong> ${esc(p.guest_billing.autocharge)}</li>`);
    if (p.seat_buckets) lines.push(`<li><strong>${esc(p.name)}:</strong> ${esc(p.seat_buckets.rule)}</li>`);
    if (p.seat_reduction) lines.push(`<li><strong>${esc(p.name)}:</strong> seat reductions: ${esc(p.seat_reduction.window)}</li>`);
  }
  if (!lines.length) return "";
  return `
    <section class="section meter-flags">
      <h2>What counts toward the price</h2>
      <ul>
${lines.join("\n")}
      </ul>
    </section>`;
}

function transparencySection(category) {
  if (transparencyCache.has(category)) return transparencyCache.get(category);
  const members = products.filter((p) => p.category === category);
  if (!members.length) return "";
  const rows = members
    .map((p) => {
      const tiers = p.pricing_tiers || [];
      const publishes = tiers.some((t) => t.cadence !== "quote" && /\d/.test(String(t.price)));
      return `<tr>
      <th scope="row"><a href="/deals/${esc(p.slug)}.html">${esc(p.name)}</a></th>
      <td>${publishes ? "Yes, list prices published" : "Quote only"}</td>
      <td>${fromPrice(p, false)}</td>
      <td><time datetime="${esc(p.last_verified || "")}">${esc(p.last_verified || "")}</time></td>
    </tr>`;
    })
    .join("\n");
  const html = `<section class="section transparency">
      <h2>Who publishes pricing in ${esc(category)}</h2>
      <p>Whether each vendor posts list prices on its own pricing page, from PlanPrice's verification records. Verified pricing, not vendor-submitted list prices: every figure here was read from the vendor's published page on the date shown.</p>
      <div class="table-scroll">
      <table class="tiers">
        <caption>${esc(category)} pricing transparency. PlanPrice verification records.</caption>
        <thead><tr><th scope="col">Vendor</th><th scope="col">Publishes list prices?</th><th scope="col">Verified starting price</th><th scope="col">Prices verified</th></tr></thead>
        <tbody>${rows}
</tbody>
      </table>
      </div>
    </section>`;
  transparencyCache.set(category, html);
  return html;
}

function compareSetPage(set) {
  /* Batch 2 Deploy 2 (2026-11-13): a set whose slug has a compare/<slug>
   * entry in data/page-extras.json renders that entry as the page body
   * (original comparison content only: verdict, summary price table,
   * worked scenario, FAQ) instead of the per-product columns below,
   * which duplicated the deal pages verbatim. The shell (head, header,
   * breadcrumbs, H1, figure, footer) stays generated, and the set stays
   * non-editorial so deal pages keep their head-to-head links. Sets
   * without an entry keep the column rendering. */
  const override = pageExtras[`compare/${set.slug}`];
  if (override) {
    const pageDate = comparePageDate(set.slug);
    return `${head(
      `${set.title} | PlanPrice`,
      `${set.title}: compare verified pricing, current deals, and user feedback side by side. Prices checked ${pageDate}.`,
      `/compare/${set.slug}.html`
    )}
${header("/compare.html")}
<main>
  <div class="wrap">
    <p class="breadcrumbs"><a href="/compare.html">Compare</a> › ${esc(set.title)}</p>
    <h1 class="page-title">${esc(set.title)}</h1>
    <p class="section-sub">${set.products.length} products, side by side · Each Section Shows Its Own Check Date</p>${figFor(`compare/${set.slug}`)}
    ${override}
  </div>
</main>
${footer()}`;
  }
  const pageDate = comparePageDate(set.slug);
  const cols = set.products
    .map((p) => `<section class="compare-col" id="cmp-${esc(p.slug)}" aria-label="${esc(p.name)}">
      <h2 class="compare-col-name"><a href="/deals/${esc(p.slug)}.html">${esc(p.name)}</a></h2>
      ${fitBlock(p)}
      ${factsStrip(p, firstYearItem(p))}
      ${pricingTable(p)}
      ${reviewsSection(p)}
      ${scoreSection(p)}
    </section>`)
    .join("\n");
  return `${head(
    `${set.title} | PlanPrice`,
    `${set.title}: compare verified pricing, current deals, and user feedback side by side. Prices checked ${pageDate}.`,
    `/compare/${set.slug}.html`
  )}
${header("/compare.html")}
<main>
  <div class="wrap">
    <p class="breadcrumbs"><a href="/compare.html">Compare</a> › ${esc(set.title)}</p>
    <h1 class="page-title">${esc(set.title)}</h1>
    <p class="section-sub">${set.products.length} products, side by side · Each Section Shows Its Own Check Date</p>${figFor(`compare/${set.slug}`)}
    <div class="compare-cols">
      ${cols}
    </div>
    ${firstYearSection(set)}
    ${alternativesSection(set)}${compareMeterLines(set)}
    ${transparencySection(set.category)}
    ${directoriesSection()}
  </div>
</main>
${footer()}`;
}

// ---------------------------------------------------------------------------
// Deals + Canadian vendors pages (PP-SECTIONS-PHASE2)
// ---------------------------------------------------------------------------

/* F1 "biggest annual-billing savings" strip (PP-OVERNIGHT-5): the top 5
 * tier-level savings site-wide, each "Product — Tier: save $X/yr (per
 * seat)". Rendered on /deals.html (directory intent); the homepage carries
 * a one-line pointer (see indexPage). Derived in savings.mjs. */
function saversStrip() {
  const top = allSavings(products).slice(0, 5);
  const items = top
    .map(
      (s) =>
        `<li class="saver-row"><a href="/deals/${esc(s.slug)}.html">${esc(s.name)}</a>. ${esc(s.tier)}: ${esc(s.saveText)}</li>`
    )
    .join("\n");
  return `<section class="section savers" id="biggest-savers" aria-label="Biggest annual-billing savings">
  <div class="wrap">
    <h2 class="section-title">Biggest annual-billing savings</h2>
    <p class="section-sub">Top 5 tier-level savings when billed annually, computed from verified list prices.</p>
    <ol class="saver-rows">
    ${items}
    </ol>
  </div>
</section>`;
}

/* /deals.html — "Current promos". Every product with a current, non-expired
 * promo (reuses liveDeals() / isExpiredDeal()). Intro line is a mechanical
 * count/date. Empty state (zero promos) is honest: no invented urgency, no
 * placeholders. Facets: #f-canadian + #f-sort only (no category facet, no
 * deals-only facet — every row is a deal). */
function dealsPage() {
  const items = liveDeals(products)
    .map((p, i) => ({ p, i }))
    .sort((a, b) => sortPriority(a.p) - sortPriority(b.p) || a.i - b.i);
  const n = items.length;
  const plural = n === 1 ? "" : "s";
  const rows = items.map(({ p }) => dirRow(p)).join("\n");
  const body = items.length
    ? `<ul class="dir-rows">${rows}</ul>`
    : `<p class="section-sub">No active promos right now — check back after the next price sweep.</p>`;
  return `${head(
    "Current promos | PlanPrice",
    `Current promotions on B2B software: ${n} active promo${plural}, verified against vendor sites. Checked ${CHECKED}.`,
    "/deals.html",
    '\n<script src="/filter.js" defer></script>'
  )}
${header("/deals.html")}
<main>
  <div class="wrap" id="all-deals">
    <p class="breadcrumbs"><a href="/">All deals</a> › Current promos</p>
    <h1 class="page-title">Current promos</h1>
    <p class="section-sub">${n} Active Promo${plural} · Last Full Sweep ${LAST_FULL_SWEEP} · Each Card Shows Its Own Check Date</p>${extraFor("deals")}
    ${saversStrip()}
    ${filterForm(false, { dealsOnly: false })}
    <section class="dir-cat" id="cat-deals" aria-label="Current promos">
      ${body}
    </section>
  </div>
</main>
${footer()}`;
}

/* /canadian.html — "Canadian vendors". Every product whose `country` field
 * is "CA" in the data index (p.canadian ? "CA" : null — the same mapping the
 * index and the 🇨🇦 badge use; nulls are excluded, never guessed). Filter
 * view, not an essay: mechanical intro, no editorial claims. Facets:
 * #f-deals + #f-sort (no category facet; the canadian-only facet would be
 * vacuous on a page where every row is Canadian). */
function canadianPage() {
  const items = products
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => p.canadian)
    .sort((a, b) => sortPriority(a.p) - sortPriority(b.p) || a.i - b.i);
  const n = items.length;
  const plural = n === 1 ? "" : "s";
  const rows = items.map(({ p }) => dirRow(p)).join("\n");
  return `${head(
    "Canadian vendors | PlanPrice",
    `Canadian B2B software vendors: ${n} verified Canadian ${n === 1 ? "company" : "companies"}, list prices and promos checked ${CHECKED}.`,
    "/canadian.html",
    '\n<script src="/filter.js" defer></script>'
  )}
${header("/canadian.html")}
<main>
  <div class="wrap" id="all-deals">
    <p class="breadcrumbs"><a href="/">All deals</a> › Canadian vendors</p>
    <h1 class="page-title">Canadian vendors</h1>
    <p class="section-sub">${n} Canadian vendors · each row shows its own verification date</p>${extraFor("canadian")}
    ${filterForm(false, { canadian: false })}
    <section class="dir-cat" id="cat-canadian" aria-label="Canadian vendors">
      <ul class="dir-rows">${rows}</ul>
    </section>
  </div>
</main>
${footer()}`;
}

/* ---- Buyer's guides + glossary (PP-ADSENSE-READINESS) ----
 * All copy comes from data/guides.json and data/glossary.json (original
 * prose, content-creator owned, validated at load). Every interpolated
 * string is esc()'d. No prices, no verdicts, no vendor capability claims
 * beyond what products.json already states. New pages go through the same
 * head() + header() + footer() chrome — never forked. No JS on these
 * pages (works with JS disabled). */

/* /free.html — "Free to start" (PP-OVERNIGHT-5, F2). The products with a
 * $0 tier: one card each showing the product's name, its tagline verbatim,
 * and each $0 tier's name + notes verbatim. No computed strings on the
 * cards — anything not in the data renders as nothing. */
function freePage() {
  const items = products
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => (p.pricing_tiers || []).some((t) => t.price === "$0"))
    .sort((a, b) => sortPriority(a.p) - sortPriority(b.p) || a.i - b.i);
  const n = items.length;
  const cards = items
    .map(({ p }) => {
      const freeTiers = p.pricing_tiers.filter((t) => t.price === "$0");
      const tierBlocks = freeTiers
        .map(
          (t) =>
            `<p class="free-tier"><strong>${esc(t.name)}</strong>, ${esc(t.price)}</p>\n      <p class="free-notes">${esc(t.notes)}</p>`
        )
        .join("\n      ");
      return `<li class="dir-row free-card" data-slug="${esc(p.slug)}">
      <div class="dir-row-main">
        <h3 class="dir-row-name"><a href="/deals/${esc(p.slug)}.html">${esc(p.name)}</a></h3>
        <p class="dir-row-tag">${esc(p.tagline)}</p>
        ${tierBlocks}
      </div>
    </li>`;
    })
    .join("\n");
  return `${head(
    "Free to start | PlanPrice",
    `Start free: ${n} products with a $0 tier, verified pricing, checked ${CHECKED}.`,
    "/free.html"
  )}
${header("/free.html")}
<main>
  <div class="wrap" id="all-deals">
    <p class="breadcrumbs"><a href="/">All deals</a> › Free to start</p>
    <h1 class="page-title">Free to start</h1>
    <p class="section-sub">${n} Products With a Free Tier · Each Row Shows Its Own Check Date</p>${extraFor("free")}
    <section class="dir-cat" id="cat-free" aria-label="Free to start">
      <ul class="dir-rows">${cards}</ul>
    </section>
  </div>
</main>
${footer()}`;
}

/* /top-rated.html — leaderboard (PP-OVERNIGHT-5, F4). Products ranked by
 * the average of their available G2/Capterra scores (rowFor in
 * tools/review-rank.mjs), then a second list ranked by total review count.
 * Products with no verified scores are excluded entirely — never
 * zero-filled. Rank numbers come from CSS counters, not text. */
function topRatedPage() {
  const byAvg = rankByAvg(products, reviewScores);
  const byReviews = rankByReviews(products, reviewScores);
  const n = byAvg.length;
  const SCORES_CHECKED = reviewScores.checked;
  // R4d: the committed "How this leaderboard is built" section, with its
  // hard-coded date/counts parameterized from the live score data.
  const monday = byReviews.find((r) => r.slug === "monday");
  const plausible = byAvg.find((r) => r.slug === "plausible");
  const ratedGuide = (pageExtras["top-rated"] || "")
    .replace("the 16 products PlanPrice currently tracks, and every score was re-checked on 2026-09-30, the date is printed", `the ${n} tracked products that carry a review score, out of the ${products.length} products PlanPrice tracks. Every score was re-checked on ${SCORES_CHECKED}. The date is printed`)
    .replace("23,267 (Monday.com)", monday ? `${monday.totalReviews.toLocaleString("en-US")} (Monday.com)` : "23,267 (Monday.com)")
    // The worked example in the prose ("A 4.6 average built on 12 reviews
    // (Plausible) ... a 4.7 built on ...") must track the same rank rows the
    // leaderboard renders, or the guide contradicts the page it sits on.
    .replace("A 4.6 average built on 12 reviews (Plausible)", plausible ? `A ${plausible.avgText} average built on ${plausible.totalReviews} reviews (Plausible)` : "A 4.6 average built on 12 reviews (Plausible)")
    .replace("than a 4.7 built on", monday ? `than a ${monday.avgText} built on` : "than a 4.7 built on");
  const avgRows = byAvg
    .map((r) => `<li class="rated-row">${esc(r.line)}</li>`)
    .join("\n      ");
  const revRows = byReviews
    .map((r) => `<li class="rated-row">${esc(r.mostLine)}</li>`)
    .join("\n      ");
  return `${head(
    "Top rated | PlanPrice",
    `The highest-rated B2B software by verified G2 and Capterra scores: ${n} products ranked. Scores checked ${SCORES_CHECKED}.`,
    "/top-rated.html"
  )}
${header("/top-rated.html")}
<main>
  <div class="wrap">
    <p class="breadcrumbs"><a href="/">All deals</a> › Top rated</p>
    <h1 class="page-title">Top rated</h1>
    <p class="section-sub">${n} products ranked by average G2/Capterra score · scores checked <time datetime="${SCORES_CHECKED}">${SCORES_CHECKED}</time></p>${ratedGuide ? "\n    " + ratedGuide : ""}
    <section class="section rated" aria-label="Highest average score">
      <h2 class="section-title">Highest average score</h2>
      <ol class="rated-list">
      ${avgRows}
      </ol>
    </section>
    <section class="section rated" aria-label="Most reviewed">
      <h2 class="section-title">Most reviewed</h2>
      <ol class="rated-list">
      ${revRows}
      </ol>
    </section>
    <p class="fine">Averages are the mean of each product's available G2 and Capterra scores, not a PlanPrice rating. Scores checked ${SCORES_CHECKED}.</p>
  </div>
</main>
${footer()}`;
}

function guidePage(g) {
  const c = g.category;
  const items = products
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => p.category === c)
    .sort((a, b) => sortPriority(a.p) - sortPriority(b.p) || a.i - b.i);
  // Directory-not-ad-page rule: link ALL products in the category,
  // regardless of affiliate status.
  const productLinks = items
    .map(({ p }) => `<li><a href="/deals/${esc(p.slug)}.html">${esc(p.name)}</a></li>`)
    .join("\n");
  const paras = (arr) => arr.map((t) => `<p>${esc(t)}</p>`).join("\n");
  const sections = g.sections
    .map((s) => `<h2>${esc(s.h2)}</h2>\n${paras(s.body)}`)
    .join("\n");
  return `${head(g.title, g.meta_description, `/guides/${g.slug}.html`)}
${header("/guides.html")}
<main>
  <div class="wrap wrap-prose">
    <p class="breadcrumbs"><a href="/">All deals</a> › <a href="/guides.html">Buyer's guides</a> › ${esc(c)}</p>
    <h1 class="page-title">${esc(g.title)}</h1>
    <p class="section-sub">${g.published ? `Published <time datetime="${esc(g.published)}">${esc(g.published)}</time> · ` : ""}Last updated <time datetime="${esc(g.updated)}">${esc(g.updated)}</time></p>${figFor(`guides/${g.slug}`)}
    ${paras(g.intro)}
    ${sections}
    <h2>Quick checklist</h2>
    <ul>
      ${g.checklist.map((li) => `<li>${esc(li)}</li>`).join("\n")}
    </ul>
    <h2>${esc(c)} products on PlanPrice</h2>
    <p>Every ${esc(c)} product we track, see verified pricing and current promotions on each deal page:</p>
    <ul>
      ${productLinks}
    </ul>
    <p><a href="/categories/${slugify(c)}.html">Browse all ${esc(c)} software →</a></p>
  </div>
</main>
${footer()}`;
}

function glossaryTermPage(t) {
  const related = (t.related_slugs || []).map((s) => productBySlug.get(s));
  const relatedSection = related.length
    ? `<h2>Related products</h2>
    <p>PlanPrice tracks verified pricing for these products:</p>
    <ul>
      ${related.map((p) => `<li><a href="/deals/${esc(p.slug)}.html">${esc(p.name)}</a></li>`).join("\n")}
    </ul>`
    : "";
  // PP-SERP-DESC-PAGES (2026-10-11): word-boundary truncation (was a raw
  // slice(0,157)+"…" = 158 chars, often mid-word).
  const metaDesc = truncMeta(t.definition);
  return `${head(
    `${t.term} | Pricing glossary | PlanPrice`,
    metaDesc,
    `/glossary/${t.slug}.html`
  )}
${header("/glossary.html")}
<main>
  <div class="wrap wrap-prose">
    <p class="breadcrumbs"><a href="/">All deals</a> › <a href="/glossary.html">Glossary</a> › ${esc(t.term)}</p>
    <h1 class="page-title">${esc(t.term)}</h1>
    <p class="glossary-definition"><strong>Definition:</strong> ${esc(t.definition)}</p>
    <h2>Why it matters when comparing prices</h2>
    <p>${esc(t.why_it_matters)}</p>${t.extra_html || ""}
    ${relatedSection}
    <p><a href="/glossary.html">← All glossary terms</a></p>
  </div>
</main>
${footer()}`;
}

function glossaryIndexPage() {
  const terms = [...glossaryData].sort((a, b) => a.term.localeCompare(b.term));
  const items = terms
    .map((t) => `<li class="glossary-row">
      <h2 class="glossary-row-title"><a href="/glossary/${esc(t.slug)}.html">${esc(t.term)}</a></h2>
      <p>${esc(t.definition)}</p>
    </li>`)
    .join("\n");
  return `${head(
    "B2B Software Pricing Glossary | PlanPrice",
    "Plain-English definitions of B2B software pricing terms: seat-based pricing, tiered pricing, usage-based pricing, freemium, SLAs, and more.",
    "/glossary.html"
  )}
${header("/glossary.html")}
<main>
  <div class="wrap">
    <p class="breadcrumbs"><a href="/">All deals</a> › Glossary</p>
    <h1 class="page-title">B2B software pricing glossary</h1>
    <p class="section-sub">${glossaryData.length} terms · plain-English definitions</p>
    <ul class="glossary-rows">${items}</ul>
  </div>
</main>
${footer()}`;
}

// ---------------------------------------------------------------------------
// Shared chrome — disclosure banner + footer text are byte-identical to v1.
// ---------------------------------------------------------------------------

// PP-SERP-DESC-PAGES (2026-10-11): SERP-safe truncation. Meta descriptions are
// capped at 155 chars at a word boundary so no page can ever ship with an
// over-long <meta name="description"> again (Google truncates ~155-160).
function truncMeta(s, max = 155) {
  s = String(s || "").trim().replace(/\s+/g, " ");
  if (s.length <= max) return s;
  let cut = s.slice(0, max - 1); // leave room for the ellipsis
  const lastSpace = cut.lastIndexOf(" ");
  if (lastSpace > 0) cut = cut.slice(0, lastSpace);
  return cut + "…";
}

function head(title, description, path, extraHead = "", opts = {}) {
  // PP-GEN-DRIFT: opts.noTrunc keeps an extracted committed meta verbatim
  // (the batch deal pages carry untruncated SERP copy); opts.bare omits the
  // OG/AdSense HTML comments (the batch deal-page template never had them).
  if (!opts.noTrunc) description = truncMeta(description);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(SITE_URL + path)}">${opts.bare ? "" : "\n<!-- Open Graph / Twitter cards (PP-OG-IMAGE, 2026-10-04) -->"}
<meta property="og:type" content="website">
<meta property="og:site_name" content="PlanPrice">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(SITE_URL + path)}">
<meta property="og:image" content="${esc(SITE_URL + '/og-image.jpg')}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${esc(SITE_URL + '/og-image.jpg')}">
<link rel="stylesheet" href="/style.css">
<link rel="icon" type="image/png" href="/favicon.png">
${opts.bare ? "" : `<!-- AdSense account verification (Joseph's AdSense signup, 2026-10-01).
     Publisher ID is public by design — AdSense requires it in page source.
     Ad units and ads.txt only AFTER Google approves the account. -->
`}<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-9041438524909240"
     crossorigin="anonymous"></script>${extraHead}${beaconTag()}
</head>`;}

/* Cloudflare Web Analytics beacon (PP-ANALYTICS). Returns "" while
 * CF_BEACON_TOKEN is empty — the beacon is inert until Joseph pastes the
 * token, and empty-token output stays byte-identical to pre-beacon builds. */
function beaconTag() {
  if (!CF_BEACON_TOKEN) return "";
  return `\n<!-- Cloudflare Web Analytics --><script type='module' src='https://static.cloudflareinsights.com/beacon.min.js' data-cf-beacon='{"token": "${esc(CF_BEACON_TOKEN)}"}'></script><!-- End Cloudflare Web Analytics -->`;
}

// Impact site-verification tag (Joseph's affiliate work, 2026-09-30).
// Rendered on the homepage <head> only, byte-verbatim — do not alter.
const IMPACT_TAG = `<meta name='impact-site-verification' value='d3933dd0-8d52-4dd7-b099-5f505aec37fa'>`;

/* ---- Cloudflare Web Analytics beacon (PP-ANALYTICS) ----
 * CF_BEACON_TOKEN is the public-by-design token from the Cloudflare
 * dashboard (Web Analytics → Add site → planprice.ca). Joseph pastes it
 * here when he adds the site; until then it stays "" and head() renders
 * no beacon tag at all (output stays byte-identical to pre-beacon builds). */
const CF_BEACON_TOKEN = "6ff87ae657ed400c827b091d871dc609";

/* Header nav (PP-SECTIONS-PHASE2): "/" was labeled "Deals" in phase 1, which
 * would collide with the new /deals.html "Deals" entry — so the homepage
 * link is "All deals" (matching the existing breadcrumb copy), and the nav
 * gains "Deals" → /deals.html and "Canadian" → /canadian.html. */
function header(active) {
  const nav = (href, label) =>
    `<a href="${href}"${active === href ? ' class="active"' : ""}>${label}</a>`;
  return `<body>
<div class="disclosure-bar">${
  anyAffiliateLive
    ? `PlanPrice may earn a commission if you buy through links on this page. <a href="/disclosure.html">Read our affiliate disclosure</a>.`
    : `PlanPrice is setting up affiliate partnerships, right now, links on this page are plain vendor links. <a href="/disclosure.html">Read our affiliate disclosure</a>.`
}</div>
<header class="site-header">
  <div class="wrap header-inner">
    <a class="brand" href="/"><img src="/logo.svg" alt="PlanPrice" height="34"></a>
    <nav class="main-nav">
      ${nav("/", "All deals")}
      ${nav("/deals.html", "Deals")}
      ${nav("/canadian.html", "Canadian")}
      ${nav("/free.html", "Free")}
      ${nav("/top-rated.html", "Top rated")}
      ${nav("/compare.html", "Compare")}
      ${nav("/guides.html", "Guides")}
      ${nav("/glossary.html", "Glossary")}
      ${nav("/search.html", "Search")}
      ${nav("/disclosure.html", "Disclosure")}
      ${nav("/about.html", "About")}
    </nav>
  </div>
</header>`;
}

function footer() {
  return `<footer class="site-footer">
  <div class="wrap">
    <p class="ai-disclosure">Built with <a href="https://muse.ai/join">Muse</a>.</p>
    <p class="footer-brand">PlanPrice, verified B2B software pricing and deals.</p>
    <nav class="footer-nav">
      <a href="/about.html">About</a>
      <a href="/contact.html">Contact</a>
      <a href="/guides.html">Guides</a>
      <a href="/glossary.html">Glossary</a>
      <a href="/verified.html">Verification log</a>
      <a href="/methodology.html">Methodology</a>
      <a href="/price-changes.html">Price changes</a>
      <a href="/disclosure.html">Affiliate disclosure</a>
      <a href="/privacy-policy.html">Privacy</a>
      <a href="/terms.html">Terms</a>
    </nav>
    <p class="fine">Prices are re-checked in a full sweep once a month by Mike, editor of PlanPrice. Each page shows the date its prices were last checked. Always confirm current pricing on the vendor's own site before buying. ${
      anyAffiliateLive
        ? "PlanPrice may earn a commission on qualifying purchases."
        : "PlanPrice currently earns no affiliate commissions, partnerships are still being set up."
    }</p>
  </div>
</footer>
</body>
</html>`;
}

// Static-page bodies are byte-identical to v1 (new CSS containers only).
/* ---- Static-page bodies (PP-AFFILIATE-CLARITY) ----
 * The funding paragraph on about.html and the disclosure.html body switch
 * between the INTERIM wording (partnerships being set up, zero commissions
 * being earned) and the LIVE wording (affiliate links exist) based on
 * affiliate state, so rebuilds always keep the wording honest. */
function aboutBody() {
  const funding = anyAffiliateLive
    ? `<p>PlanPrice is funded by affiliate commissions: when you buy through a link on this site, we may earn a commission at no extra cost to you. See our <a href="/disclosure.html">affiliate disclosure</a> for the full explanation.</p>`
    : `<p>${AFFILIATE_INTERIM}</p>`;
  // PP-GEN-DRIFT (R4a): body extracted verbatim from the committed about.html
  // (incl. the How we verify prices / What PlanPrice doesn't do / AI
  // disclosure sections). Only one dynamic slot: the funding paragraph
  // (affiliate-state conditional, as before). Batch 2 (2026-11-13) removed
  // the single site-wide verification date claim and the monthly-sweep
  // score claim; the Meet The Editor section was added. The body below is
  // the Batch 2 text verbatim.
  return `<section class="section"><div class="wrap">
      <p>PlanPrice is a deals directory for business software. We track list prices and current promotions for the tools small businesses actually buy, accounting, CRM, ecommerce, point of sale, scheduling, and more.</p>
      <p><strong>Our standard:</strong> every discount headline on this site links to the vendor's own page. If we couldn't find a public promotion, the page says so plainly instead of dressing up standard list prices as a deal.</p>
      <p><strong>Review scores:</strong> deal pages show aggregate user ratings from third-party review sites (G2 and Capterra), these are not PlanPrice's own ratings. Review scores are checked on their own schedule, separately from the monthly price sweep. Each score shows its source and the date it was last checked.</p>
      <p>Prices are checked by Mike, editor of PlanPrice, and dated. Vendors change prices and promotions without notice, so always confirm on the vendor's pricing page before purchasing.</p>
      ${funding}
    </div></section><section class="section"><div class="wrap">
      <h2>How we verify prices</h2>
      <p>Every price on PlanPrice is checked against the vendor's own pricing page by Mike, editor of PlanPrice, and the check date printed next to each price is the date of the last full sweep that covered that product, or the date of a later spot check where the log says so. There is no single site wide verification date, because products are covered sweep by sweep and page by page. When a vendor runs a public promotion, the deal page shows the promo terms and links to the vendor's own offer page; when no public promotion exists, the page says so plainly instead of dressing up list prices as a deal. Prices are re-checked in a full sweep once a month, and a page's verified date moves only when a full sweep covers that product, or when a spot check re-reads that product's full list pricing and the log records it as one.</p>
      <p>Review scores are labelled with their source and their own check date, separately from pricing. A score date is never presented as a price verification date. Scores describe other users' experience; they don't include pricing, and a high score on an expensive tool doesn't make it the right tool for a tight budget.</p>
      <h2>What PlanPrice doesn't do</h2>
      <p>PlanPrice doesn't sell software and doesn't take a cut of anything you buy, right now our affiliate partnerships are still being set up, so every outbound link is a plain link to the vendor (see the <a href="/disclosure.html">affiliate disclosure</a>). We don't invent prices, fabricate promotions, or publish "deals" we couldn't find on the vendor's own site. And we're a pricing directory, not an advisor: nothing here is financial or tax advice, and the final price is always whatever the vendor's own checkout shows.</p>
      <p>Spot something wrong? A price that changed, a promo that ended, a product we should track, <a href="/contact.html">tell us</a>. Corrections get re-checked against the vendor's site, and the page gets updated when the correction checks out.</p>
    <h2>Meet The Editor</h2>
      <p>PlanPrice is edited by <a href="/authors/mike.html">Mike</a>, a retail IT professional who has spent more than ten years in IT vendor management.</p>
      <p>That background is the working basis for this site. Vendor management means reading vendor pricing pages, plan tiers, and contract terms as a day job, and comparing what vendors publish against what they actually charge. PlanPrice applies the same reading to the business software prices and promotions tracked here.</p>
      <p>Mike directs what PlanPrice covers and reviews the prices, guides, and deal pages before they are published. When a reader reports a price that looks wrong, the correction comes to Mike, gets re-checked against the vendor's own site, and the page is updated when the correction checks out. See the <a href="/contact.html">Contact page</a> for how to send a correction.</p>
      <p>The checking work is also published as data in its own right: the <a href="/reports/canadian-saas-pricing-2026.html">Canadian SaaS Pricing Report 2026</a> is built entirely from PlanPrice's own dated price checks.</p>
    <h2>AI disclosure</h2>
      <p>AI tools assist with content production on this site. Mike, the editor of PlanPrice, directs that work and reviews the content before it is published.</p>
    </div></section>`;
}

function disclosureBody() {
  const status = anyAffiliateLive
    ? `<p>PlanPrice is reader-supported. ${AFFILIATE_BLUNT}</p>`
    : `<p><strong>Current status: no affiliate links are live yet.</strong> PlanPrice is reader-supported: our plan is to fund the site through affiliate commissions. Right now our affiliate partnerships are still being set up, so the links on this site are plain links to vendors, no commissions are being earned. When affiliate links go live, this page will say so, and buying through them will never cost you extra.</p>`;
  const statusBullet = anyAffiliateLive
    ? `<li>We label affiliate links as affiliate links. If a link earns us a commission, the page says so.</li>`
    : `<li>Right now, zero commissions are being earned. Deal-page buttons are plain outbound links to vendors we have no affiliate relationship with, no commissions are earned, and outbound links go straight to the vendor.</li>`;
  return `<section class="section"><div class="wrap">
      ${status}
      <p><strong>What this means in practice:</strong></p>
      <ul>
        ${statusBullet}
        <li>Commissions never change the prices we list. The prices shown are the vendor's own list prices.</li>
        <li>Commissions never create deals out of thin air. Every promotion we headline links to the vendor's own page, and pages with no public promotion say so explicitly.</li>
        <li>Our verification standard (a live source link for every deal claim) applies whether or not we have an affiliate relationship with a vendor.</li>
      </ul>
      <p>As of our current check (${CHECKED}), ${
        anyAffiliateLive
          ? "affiliate partnerships are active and earning commissions."
          : "affiliate partnerships are still being established and no commissions are being earned yet. Buttons on deal pages are plain outbound links that go straight to the vendor, they are not placeholders."
      }</p>
      <p>If you have questions about how we make money: ${
        anyAffiliateLive
          ? "this page is the answer — affiliate commissions, fully disclosed, never at your expense."
          : "the plan is affiliate commissions, fully disclosed, never at your expense. Until then, the site runs with no commission income at all."
      }</p>
    </div></section>`;
}

/* ---- Privacy policy analytics wording (PP-ANALYTICS) ----
 * Conditional on CF_BEACON_TOKEN: while the token is empty the Cloudflare
 * Web Analytics beacon is inert, so the page keeps the old "no analytics"
 * wording. The new wording (naming Cloudflare Web Analytics) ships ONLY
 * when a token is set — never ship it while the beacon is inert. */
function privacyBody() {
  // Batch 2 (P12, 2026-11-13): body extracted verbatim from the committed
  // privacy-policy.html, including the Advertising And Cookies section
  // and the literal Last updated date (the policy date moves only when
  // the policy text changes, not with the registry CHECKED date). The
  // Cloudflare Web Analytics wording below matches the live beacon
  // (CF_BEACON_TOKEN is set); if the beacon is ever removed, this body
  // must be edited in the same change.
  return `<section class="section"><div class="wrap">
      <p><strong>Last updated: 2026-11-13.</strong></p>
      <p>PlanPrice is a static informational site. We collect almost nothing:</p>
      <ul>
        <li><strong>No accounts, no signups, no email capture.</strong> There is nothing to subscribe to and nothing to log into.</li>
        <li><strong>No cookies set by us.</strong> We measure site visits with Cloudflare Web Analytics, a cookieless, privacy-first measurement tool that sets no cookies and collects no personal data.</li>
        <li><strong>Third parties.</strong> Our hosting provider may log basic server data (IP address, pages requested) for security. Like most websites, PlanPrice and its hosting provider use log files. The information in log files includes internet protocol (IP) addresses, browser type, internet service provider, date and time stamps, and the pages visited, and it is used to operate and secure the site and to understand aggregate use. When affiliate links go live, clicking one takes you to the vendor's site, which is governed by that vendor's privacy policy, not ours.</li>
      </ul>
      <h2>Advertising And Cookies</h2>
      <p>We've signed up for Google AdSense and placed the account-verification code on our pages, but ads aren't showing yet, they start only if Google approves this site. When ads show on this site, third-party vendors, including Google, will use cookies to serve ads based on a user's prior visits to this website or other websites.</p>
      <p>Google's use of advertising cookies enables it and its partners to serve ads to visitors based on their visits to this site and to other sites on the internet. One of the cookies Google uses for this purpose is the DoubleClick cookie, also known as the DART cookie. The DART cookie is used by Google in the ads served on the websites of its partners, such as websites displaying AdSense ads, and Google uses information about visits to this and other websites, not including name, address, email address, or telephone number, to serve ads about goods and services of interest to visitors.</p>
      <p>Third-party ad servers and ad networks use technologies such as cookies, JavaScript, and web beacons in the advertisements and links that appear on this site, and those technologies are sent directly to a visitor's browser. The third-party servers automatically receive the visitor's IP address when this occurs. These technologies are used to measure the effectiveness of advertising campaigns and to personalise the advertising content a visitor sees on this and other websites. PlanPrice has no access to or control over the cookies and web beacons used by third-party advertisers.</p>
      <p>You can opt out of personalized advertising at <a href="https://www.google.com/settings/ads" target="_blank" rel="noopener">Google Ads Settings</a> or <a href="https://www.aboutads.info" target="_blank" rel="noopener">aboutads.info</a>. Visitors may opt out of the use of the DART cookie, and of Google's personalised advertising, by visiting Google Ads Settings at <a href="https://www.google.com/settings/ads" target="_blank" rel="noopener">https://www.google.com/settings/ads</a>. Visitors may also opt out of some third-party vendors' use of cookies for personalised advertising by visiting <a href="https://www.aboutads.info" target="_blank" rel="noopener">https://www.aboutads.info</a>, and may opt out of cookies used by members of the Network Advertising Initiative at <a href="https://optout.networkadvertising.org" target="_blank" rel="noopener">https://optout.networkadvertising.org</a>. Visitors can also disable cookies entirely in their own browser settings, although some parts of other websites may not work correctly without them.</p>
      <p>Other third-party vendors or ad networks may also use cookies to serve ads on this site. When any such vendor or network serves ads here, its use of cookies is governed by its own privacy policy, and visitors can opt out of its personalised advertising through the routes above and through the vendor's own website.</p>
      <p>Visitors in the European Economic Area, the UK, and Switzerland will see a consent message from Google's certified consent management platform before personalized ads can show.</p>
      <p>We do not sell personal information because we do not collect any. If you contact us about the site, we use your message only to respond.</p>
    </div></section>
`;
}

/* ---- Contact page (PP-ADSENSE-READINESS) ----
 * Static page, mailto link only — no form, no email capture, no
 * response-time promise (per brief open Q2/Q3). */
function contactBody() {
  // PP-GEN-DRIFT (R4a): body extracted verbatim from the committed contact.html.
  return `<section class="section"><div class="wrap">
      <p>The best way to reach the PlanPrice team is email: <a href="mailto:contact@planprice.ca">contact@planprice.ca</a>.</p>
      <p><strong>Good reasons to write:</strong></p>
      <ul>
        <li>A price or promotion on the site looks wrong or out of date</li>
        <li>A product or category you think we should track</li>
        <li>Questions about how we verify prices and review scores</li>
        <li>Feedback on the site itself</li>
      </ul>
      <p>We read every message. There is no contact form and no mailing list, just email.</p>
      <h2>What to include</h2>
      <p>For pricing corrections, include the vendor and plan name, the price you saw, the date you saw it, and a link to the vendor's pricing page where you saw it, that lets us re-check the correction in one pass instead of trading emails. A screenshot of the vendor's pricing page helps when the price differs by region or account type. For product or category suggestions, tell us the product name and what it does; for site feedback, tell us which page you were on and what was unclear or missing.</p>
      <p>The more specific the report, the faster the fix: "Vendor X's entry plan shows C$32/month on the vendor's Canadian pricing page as of October 6" is actionable in minutes, while "your QuickBooks price looks off" needs a full spot check of that product before anything can be corrected. If you're a vendor with a correction or a public promotion we missed, include a link to the public offer page, we only list promotions we can verify on the vendor's own site.</p>
      <h2>What happens next</h2>
      <p>Every message is read by a person on the PlanPrice team. Pricing corrections are handled as spot checks. The correction is re-checked against the vendor's own site and logged as a spot check with its date and scope. If the correction checks out, the price is updated. A spot check does not move a page's full sweep date unless it re-read that product's full list pricing. Product suggestions go onto the tracking shortlist, and site feedback gets folded into the next round of page improvements.</p>
      <p>There's no contact form, no mailing list, and no ticket system, just email, answered by the people who maintain the pages. We won't promise a reply time we can't guarantee, but corrections that affect a published price get priority, because an out-of-date price is the one thing this site can't afford to carry.</p>
    </div></section>`;
}

/** PP-SPONSOR-DISCLOSE + PP-POSITION-VERIFY: the methodology page. One page
 * carries both items: how listings are ordered and never sold, how affiliate
 * status is labelled, and the "About our data" verification explainer
 * (cadence, sources, quote-only flags, price-change tracking). Claims about
 * PlanPrice are limited to what the site actually does today; claims about
 * Capterra and G2 are the vendor-sourced facts noted at directoriesSection. */
function methodologyBody() {
  // Batch 2 (P5, 2026-11-13): body extracted verbatim from the committed
  // methodology.html (11 sections, Title Case). It carries no dynamic
  // slots: the old registry-date line and the affiliate list item are
  // gone by design. If affiliate links ever go live, the Affiliate Status
  // And Ordering section must be edited here in the same change.
  return `<section class="section"><div class="wrap">
      <h2>What PlanPrice Is</h2>
      <p>PlanPrice is a pricing directory for business software. It tracks list prices and current promotions for tools small businesses buy, in categories including accounting, CRM and marketing, ecommerce, point of sale and payments, scheduling, field service, HR and payroll, work management, and SEO and marketing tools.</p>
      <p>PlanPrice does not sell software. It reads the prices vendors publish, records them with the date they were checked, and shows buyers where each price came from. This page explains how that work is done, in the order it is done.</p>
      <h2>How Products Are Selected</h2>
      <p>Products are added when they are business software that small businesses buy on a subscription or per transaction basis and the vendor publishes pricing, or a clear quote only position, in public.</p>
      <p>Three rules govern the tracked list:</p>
      <ol>
        <li>The vendor must publish enough public information to check. If a vendor publishes no list price, the product can still be tracked, and its listing is marked Custom. If nothing about pricing can be verified in public, the product is not listed with a price.</li>
        <li>Products are tracked because buyers compare them, not because a vendor asked to be listed. No vendor can pay to be added, and no product is removed because a vendor asked for removal of an accurate price.</li>
        <li>Readers can suggest a product or a category through the <a href="/contact.html">Contact page</a>. Suggestions go onto a tracking shortlist and are added when they meet the first rule.</li>
      </ol>
      <h2>What Is Checked, And In What Order</h2>
      <p>Every product goes through the same checks. The order matters, because later steps rely on what the earlier steps recorded.</p>
      <p>Step 1, the vendor's own pricing page. The starting price and the price of each published plan tier are read from the vendor's own published pricing and recorded with the date of the check. Vendor submitted list prices, press releases, and third party price listings are not sources. If the vendor publishes no price, the listing is marked Custom and no price is estimated.</p>
      <p>Step 2, the current promotion. The vendor's own offer pages are checked for a public promotion. When a public promotion exists, the deal page shows the promotion terms and links to the vendor's own offer page. When no public promotion exists, the deal page says so plainly instead of presenting standard list prices as a deal.</p>
      <p>Step 3, the review scores. The product's aggregate user ratings on G2 and Capterra are recorded with the score, the number of reviews behind it, the source, and the date checked. How those scores are used, and how they are not used, is set out in the Review Scores section below.</p>
      <p>Step 4, publication with dates. The deal page is published or updated with the check date printed next to the price and next to the scores. A page keeps its older date wherever its pricing has not been re-checked. PlanPrice never re-dates a page it did not actually re-verify.</p>
      <p>Step 5, the public record. Each check is entered in the <a href="/verified.html">Verification Log</a> with the date, the product, the type of check, and what was found. Price and promotion changes between sweeps are recorded on the <a href="/price-changes.html">Price Changes page</a>, and every deal page carries its own price history table. The method is published worked, not just described: the <a href="/reports/canadian-saas-pricing-2026.html">Canadian SaaS Pricing Report 2026</a> applies it to the full store of dated checks.</p>
      <h2>Review Scores From G2 And Capterra</h2>
      <p>Deal pages show aggregate user ratings from two third party review sites, G2 and Capterra. Those scores are labelled with their source on every page where they appear, for three reasons:</p>
      <ol>
        <li>They are not PlanPrice ratings. They describe other users' experience of the product, collected by G2 and Capterra, not by PlanPrice.</li>
        <li>They are shown as found. PlanPrice records the average score and the review count and does not adjust, round in its own favour, or reweight them.</li>
        <li>They are checked on a date, like prices. Each score shows the date it was last checked, and scores are re-checked during the monthly sweep described below.</li>
      </ol>
      <p>How the scores are weighted in PlanPrice's own ordering: scores do not change any price shown on this site, and they do not decide the default order of the directory. They have exactly two jobs. First, they inform the reader, next to the price, because a cheap tool with poor user ratings and an expensive tool with strong ratings are different purchases. Second, alternatives tables on comparison pages are ordered by aggregate review score, and those tables say so. A high score on an expensive tool does not make it the right tool for a tight budget, and no score is presented as a recommendation on its own.</p>
      <h2>How Listings Are Ordered</h2>
      <p>Order is never sold. No vendor can pay to appear on PlanPrice, to rank higher, or to be featured. There are no sponsored placements anywhere on this site.</p>
      <p>The default order on category and directory pages is an editorial featured order set by the editor. PlanPrice does not use a weighted scoring formula, and this page will not present the order as one. What a reader can check on every listing is the verified starting price, or the Custom marker where the vendor publishes no list price, and a plain statement of what the tool is best for, so the order can be judged against the prices themselves.</p>
      <p>Two exceptions to the default order are mechanical and are labelled where they appear. The deals directory can be re-sorted by price by the reader. Alternatives tables on comparison pages are ordered by aggregate review score, as described above.</p>
      <p>What makes one product sit above another in the featured order is editorial judgement about fit for the small businesses this site serves, applied by the editor named below. It is never payment, never an affiliate relationship, and never the review score alone.</p>
      <h2>The Monthly Price Sweep</h2>
      <p>PlanPrice runs a full price sweep every month. In each sweep, the list price and promotion status of every tracked product are re-checked against the vendor's own pricing and offer pages, and the review scores are re-checked against G2 and Capterra.</p>
      <p>Deal pages show the date each price was last verified, per product. The <a href="/verified.html">Verification Log</a> keeps the full record of each sweep and of checks made between sweeps, including corrections and expired promotions. When a sweep finds that a vendor changed a starting price or ended a promotion, the change is recorded on the <a href="/price-changes.html">Price Changes page</a> with its date, and the affected deal page is updated with the new check date.</p>
      <p>Between sweeps, vendors can and do change prices and promotions without notice. That is why every price on this site carries its check date, and why the final price is always the one on the vendor's own checkout page.</p>
      <h2>Corrections</h2>
      <p>Corrections are welcome, and pricing corrections take priority over other reader mail because an out of date price is the one thing this site cannot afford to carry.</p>
      <p>To send a correction, use the <a href="/contact.html">Contact page</a> and include the vendor and plan name, the price you saw, the date you saw it, and a link to the vendor's pricing page where you saw it. A screenshot of the vendor's pricing page helps when a price differs by region or account type.</p>
      <p>Each correction is re-checked against the vendor's own site. If the correction checks out, the page is updated and its verified date moves. If the price shown here is still the price the vendor lists, the reply will say so. Corrections that change a price are entered in the <a href="/verified.html">Verification Log</a> like any other check.</p>
      <h2>Who Reviews What</h2>
      <p>PlanPrice is edited by <a href="/authors/mike.html">Mike</a>, a retail IT professional who has spent more than ten years in IT vendor management. His author page gives his role and background.</p>
      <p>Mike directs what PlanPrice covers and reviews the content before it is published, including the prices and scores recorded in the checks above and the check dates printed with them. AI tools assist with content production on this site. Mike directs that work and reviews the content before it is published.</p>
      <p>If a check cannot be supported by the vendor's own published information, it does not go on a page as a verified price. That rule produced the one public exception in PlanPrice's record to date: where a guide's prices could only be checked against published guides rather than a live vendor page, the guide says so on its face instead of claiming the standard check.</p>
      <h2>No Hands-On Testing</h2>
      <p>PlanPrice does not do hands-on product testing. It does not buy, install, or run the products it lists, and it publishes no test results of its own.</p>
      <p>What PlanPrice does is narrower, and it is the whole offer: it reads vendor published pricing carefully, dates every check, labels borrowed review scores with their source, and corrects the record in public when a price changes or a reader finds an error. Buyers who need hands-on evaluation should use free trials, which most tracked vendors offer, and the first party reviews on G2 and Capterra.</p>
      <h2>Affiliate Status And Ordering</h2>
      <p>Affiliate status is labelled per listing. No affiliate links are live today, so no listing earns PlanPrice a commission. When that changes, each affected listing will say so. The full position is set out in the <a href="/disclosure.html">Affiliate Disclosure</a>.</p>
      <p>Affiliate status, present or future, does not affect which products are tracked, the prices recorded, the scores shown, or the order of listings.</p>
      <h2>How Other Directories Rank</h2>
      <p>On Capterra, vendors pay referral fees for sponsored profiles, and Capterra's own transparency page says sponsored profiles may appear first on its product listings, identified by their link out buttons. On G2, vendors can buy advertising in sponsored positions on category and competitor pages; G2 says paying does not change its organic ranking or Grid scores. PlanPrice publishes those mechanics because buyers deserve to know how any directory they use makes its ordering decisions, including this one.</p>
    </div></section>
`;
}

/** PP-PRICE-CHANGE-TRACKER: the public change log. Derived from the same
 * sweep snapshots as the deal-page price history tables (allSweeps, sweep
 * dates on or before CHECKED). A price change means the recorded starting
 * price NUMBER changed between consecutive sweeps that both captured it;
 * wording refinements of the same price are our own capture edits, not
 * vendor changes, and transitions to or from an uncaptured sweep row are
 * gaps, not changes. Promotion changes are deal_headline diffs. */
function priceChangeEntries() {
  // Iterates sweepRowsBySlug (built once from allSweeps, rows in sweep-date
  // order) rather than rescanning the sweep files.
  const entries = [];
  for (const [slug, rows] of sweepRowsBySlug) {
    const p = productBySlug.get(slug);
    const name = p ? p.name : slug;
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1];
      const b = rows[i];
      if (a.start_price_numeric != null && b.start_price_numeric != null && a.start_price_numeric !== b.start_price_numeric) {
        entries.push({ date: b.date, slug, name, kind: "Starting price", from: a.start_price_text, to: b.start_price_text });
      }
      if ((a.deal_headline || null) !== (b.deal_headline || null)) {
        entries.push({ date: b.date, slug, name, kind: "Promotion", from: a.deal_headline || "No public promo", to: b.deal_headline || "No public promo" });
      }
    }
  }
  return entries.sort((x, y) => (x.date < y.date ? 1 : x.date > y.date ? -1 : x.name.localeCompare(y.name)));
}

function priceChangesPage() {
  const entries = priceChangeEntries();
  const firstDate = allSweeps.length ? allSweeps[0].sweep_date : CHECKED;
  const lastDate = allSweeps.length ? allSweeps[allSweeps.length - 1].sweep_date : CHECKED;
  const priceCount = entries.filter((e) => e.kind === "Starting price").length;
  const rows = entries
    .map((e) => `<tr>
      <th scope="row"><time datetime="${esc(e.date)}">${esc(e.date)}</time></th>
      <td><a href="/deals/${esc(e.slug)}.html">${esc(e.name)}</a></td>
      <td>${esc(e.kind)}</td>
      <td>${esc(e.from)}</td>
      <td>${esc(e.to)}</td>
    </tr>`)
    .join("\n");
  const table = entries.length
    ? `<div class="table-scroll">
      <table class="tiers">
        <caption>Recorded changes between PlanPrice verification sweeps.</caption>
        <thead><tr><th scope="col">Date recorded</th><th scope="col">Vendor</th><th scope="col">What changed</th><th scope="col">Before</th><th scope="col">After</th></tr></thead>
        <tbody>${rows}
</tbody>
      </table>
      </div>`
    : `<p>No changes recorded yet.</p>`;
  return `${head(
    "Price Changes | PlanPrice",
    "PlanPrice price changes: a dated log of starting-price and promotion changes for tracked B2B software vendors, from our verification sweeps.",
    "/price-changes.html"
  )}
${header("/price-changes.html")}
<main>
  <div class="wrap">
    <h1 class="page-title">Price and promotion changes</h1>
    <p class="section-sub">What changed, when we recorded it, and what it changed from. Sweeps on record: ${esc(firstDate)} to ${esc(lastDate)}.</p>
    <section class="section">
      <p>Our monthly sweeps re-read every tracked vendor's published starting price and current promotion. This page logs the differences between consecutive sweeps. A starting-price change means the recorded price itself moved; a promotion change means the vendor's headline offer rotated, started, or ended. Wording refinements in our own notes are not vendor changes and are never logged here.</p>
      <p><strong>Starting prices:</strong> ${
        priceCount
          ? `${priceCount} recorded change${priceCount === 1 ? "" : "s"} in the window on record.`
          : `no tracked vendor has changed its starting list price in the window on record (${esc(firstDate)} to ${esc(lastDate)}). Promotions rotate far more often than list prices move, which is exactly why both are logged.`
      }</p>
      ${table}
      <p class="fine">Each vendor's full sweep history, including unchanged checks, is in the price history table on its <a href="/deals.html">deal page</a>. How we verify is on the <a href="/methodology.html">methodology page</a>.</p>
    </section>
    <section class="section">
      <h2>Reading fee-change fine print</h2>
      <p>List prices are the visible part of a software bill. The changes that cost real money usually arrive as fee and term changes, announced in emails and help-centre notices rather than on pricing pages. When a vendor announces a change, five things are worth checking before the effective date:</p>
      <ul>
        <li><strong>Grandfathering.</strong> Does the change apply to your current plan, or only to new subscribers? Notices often say existing customers keep their rate for a period, sometimes until the next renewal. The period and its end date are the operative facts.</li>
        <li><strong>Renewal repricing.</strong> Many plans renew at the then-current rate. A price rise announced mid-term may not touch you until renewal, which makes the renewal date, not the announcement date, your decision deadline.</li>
        <li><strong>Per-transaction fees.</strong> Payment and usage fees can change separately from subscription prices: a percentage point here, a fixed cent amount there. On high transaction volume, a small fee change can outweigh a subscription change.</li>
        <li><strong>What counts toward your tier.</strong> Tiered plans reprice when a meter's definition changes, for example which contacts, seats, or transactions count. A definition change can move your bill without any price changing.</li>
        <li><strong>The notice itself.</strong> Change notices are usually binding under the terms you already accepted, and continued use after the effective date counts as acceptance. Save the notice, note the effective date, and compare at least one alternative before it arrives.</li>
      </ul>
      <p>PlanPrice records the published side of these changes: list prices and promotions on the dates we check them. Contract-specific terms, such as a negotiated rate or a grandfathered plan, live in your vendor agreement, which is always the final authority for your own bill.</p>
    </section>
  </div>
</main>
${footer()}`;
}

const STATIC_PAGES = {
  "about.html": {
    title: "About PlanPrice | PlanPrice",
    description: "What PlanPrice is: a B2B software deals directory where every price and promotion is verified against the vendor's own site.",
    path: "/about.html",
    h1: "About PlanPrice",
    body: aboutBody()
  },
  "disclosure.html": {
    title: "Affiliate Disclosure | PlanPrice",
    description: "PlanPrice's affiliate disclosure: how we earn money and what it means for our deal listings.",
    path: "/disclosure.html",
    h1: "Affiliate Disclosure",
    body: disclosureBody()
  },
  "methodology.html": {
    title: "How PlanPrice Ranks And Verifies | PlanPrice",
    description: "PlanPrice methodology: how products are selected, how every price and review score is checked, how listings are ordered, and how corrections are handled.",
    path: "/methodology.html",
    h1: "How PlanPrice Ranks And Verifies",
    looseMain: true,
    body: methodologyBody()
  },
  "privacy-policy.html": {
    title: "Privacy Policy | PlanPrice",
    description: "PlanPrice privacy policy: what data we collect (almost nothing), the cookies third party vendors including Google use to serve ads, and how to opt out.",
    path: "/privacy-policy.html",
    h1: "Privacy Policy",
    looseMain: true,
    body: privacyBody()
  },
  "terms.html": {
    title: "Terms of Use | PlanPrice",
    description: "PlanPrice terms of use: informational content, pricing accuracy, and affiliate relationships.",
    path: "/terms.html",
    h1: "Terms of Use",
    body: `<section class="section"><div class="wrap">
      <p><strong>Last updated: ${CHECKED}.</strong></p>
      <ul>
        <li><strong>Informational only.</strong> PlanPrice provides pricing information for reference. It is not financial, accounting, or purchasing advice.</li>
        <li><strong>Prices change.</strong> Vendors change prices and promotions without notice. We date every verification; the vendor's own pricing page is always the final authority.</li>
        <li><strong>Affiliate relationships.</strong> We may earn commissions on purchases made through links on this site, as described in our <a href="/disclosure.html">affiliate disclosure</a>.</li>
        <li><strong>No warranties.</strong> Content is provided as-is. We work to keep it accurate, but we make no guarantees about completeness or currentness.</li>
        <li><strong>Vendor trademarks</strong> belong to their respective owners. Mention of a product does not imply endorsement by the vendor.</li>
      </ul>
    </div></section>`
  },
  "contact.html": {
    title: "Contact PlanPrice | PlanPrice",
    description: "Contact the PlanPrice team by email.",
    path: "/contact.html",
    h1: "Contact PlanPrice",
    body: contactBody()
  }
};

function staticPage(file, cfg) {
  // Batch 2: methodology.html and privacy-policy.html were rebuilt with a
  // newline after <main> (cfg.looseMain); the other static pages keep the
  // one-line form. The body strings carry any trailing newline themselves.
  return `${head(cfg.title, cfg.description, cfg.path)}
${header(cfg.path)}
<main>${cfg.looseMain ? "\n" : ""}<div class="wrap wrap-prose"><h1 class="page-title">${esc(cfg.h1)}</h1></div>${cfg.body}</main>
${footer()}`;
}

function sitemap() {
  // PP-GEN-DRIFT (R4e): the sitemap preserves the EXISTING sitemap.xml's URL
  // set, order, and per-entry elements (changefreq/priority included) — the
  // committed sitemap lists ~150 article-guide URLs and the 12 editorial
  // compare pages that this generator does not write, and dropping them at
  // regen would de-index live pages. Batch 2 (2026-11-13): every entry's
  // lastmod was set editorially to the Batch 2 date, authors/mike.html was
  // added, search.html and the deleted guides were removed — so entries are
  // now preserved byte-verbatim, lastmod included; the generator no longer
  // rewrites any lastmod. On a tree with no existing sitemap, fall back to
  // the generated set.
  const generatedPaths = new Set([
    "/", "/about.html", "/disclosure.html", "/privacy-policy.html", "/terms.html",
    "/contact.html", "/deals.html", "/canadian.html", "/free.html", "/top-rated.html",
    "/methodology.html", "/price-changes.html",
    ...products.filter((p) => !p.hand_built).map((p) => `/deals/${p.slug}.html`),
    ...[...new Set(products.map((p) => `/categories/${slugify(p.category)}.html`))].sort(),
    "/compare.html",
    ...compareSets.filter((x) => !x.editorial).map((x) => `/compare/${x.slug}.html`),
    ...guidesData.map((g) => `/guides/${g.slug}.html`),
    "/glossary.html",
    ...glossaryData.map((t) => `/glossary/${t.slug}.html`),
  ]);
  const existingPath = join(ROOT, "sitemap.xml");
  if (existsSync(existingPath)) {
    const existing = readFileSync(existingPath, "utf8");
    const blocks = existing.match(/<url>[\s\S]*?<\/url>/g);
    if (blocks && blocks.length) {
      const out = blocks.map((b0) => "  " + b0);
      return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${out.join("\n")}\n</urlset>\n`;
    }
  }
  const paths = [...generatedPaths];
  const urls = paths.map((p) => `  <url>\n    <loc>${SITE_URL}${p}</loc>\n    <lastmod>${CHECKED}</lastmod>\n  </url>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

function robots() {
  return `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`;
}

let filesWritten = 0;
function write(path, content) {
  const full = join(ROOT, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
  filesWritten += 1;
}

write("index.html", indexPage());
// Hand-built deal pages (products.json hand_built) carry custom pricing tables
// the data model cannot reproduce (dual price columns, fee-schedule captions).
// Like the editorial compare pairs, the generator validates their data but
// never overwrites the committed page. PP-GEN-DRIFT ruling, 2026-11-10.
for (const p of products) {
  if (!p.hand_built) write(`deals/${p.slug}.html`, dealPage(p));
}
for (const [file, cfg] of Object.entries(STATIC_PAGES)) write(file, staticPage(file, cfg));

// Category browse pages (one per distinct products[].category), the compare
// index, and the head-to-head set pages (PP-SECTIONS).
for (const c of categories) write(`categories/${slugify(c)}.html`, categoryPage(c));
write("compare.html", compareIndexPage());
for (const s of compareSets) write(`compare/${s.slug}.html`, compareSetPage(s));
// Phase-2 section pages (PP-SECTIONS-PHASE2).
write("deals.html", dealsPage());
write("canadian.html", canadianPage());
// Overnight-5 collection pages (PP-OVERNIGHT-5): /free.html + /top-rated.html.
write("free.html", freePage());
write("top-rated.html", topRatedPage());
// Batch 2 (2026-11-13): price-changes.html is HAND-MAINTAINED. The Batch 2
// restructure gave it a Check Type column, spot check rows, and editorial
// rows (the Wagepoint plan ladder, the Xero tier changes, the QuickBooks
// correction note) sourced from data/verification-log.json, which the
// sweep-diff model in priceChangesPage() cannot derive. The generator no
// longer writes the page; priceChangesPage() is kept only as the record of
// the old derivation. Do not re-enable the write without porting the
// Batch 2 rows first.
console.log("price-changes.html: hand-maintained since Batch 2, not written.");
// AdSense-readiness content (PP-ADSENSE-READINESS): contact page (via
// STATIC_PAGES above), buyer's guides, and the pricing glossary.
for (const g of guidesData) write(`guides/${g.slug}.html`, guidePage(g));
if (!guidesData.length) {
  // Batch 2 (2026-11-13): data/guides.json is intentionally empty. The 9
  // category buyer's guides were merged into categories/*.html (How to
  // Choose sections, stored in data/page-extras.json) and their
  // guides/<slug>.html pages deleted; writing nothing here is what keeps
  // the generator from resurrecting them.
  console.log("guides.json is empty: no buyer's-guide pages written (category guides merged into category pages in Batch 2).");
}
// PP-GEN-DRIFT (R4e): guides.html is a hand-built grouped index of ~150
// article guides — the generator does NOT write it (or the article guide
// pages). The sitemap fallback builds its page inventory from guidesData
// directly; no rendered guides index is kept in the generator.
for (const t of glossaryData) write(`glossary/${t.slug}.html`, glossaryTermPage(t));
write("glossary.html", glossaryIndexPage());
write("sitemap.xml", sitemap());
write("robots.txt", robots());

/* Machine-readable deal index for the client-side directory filter
 * (PP-DEAL-FILTER). Enhancement only — every field also exists in the
 * static HTML; the index just makes rows addressable by slug so the
 * filter can show/hide/reorder them without re-rendering content. */
write(
  "data/deals-index.json",
  JSON.stringify(
    {
      check_date: CHECKED,
      // PP-GEN-DRIFT (R6b): the committed index derives priceText/priceSort
      // from data/compare-vendors.json "start" (paren suffix stripped,
      // "From " prefixed for price-like starts; non-price starts such as
      // "Custom" pass through). This reproduces the committed values for
      // all 22 legacy entries — including the 5 formerly tier-less products
      // and wagepoint, whose tier text differs — and extends the same
      // convention to the full 49. Fallback: price-parse on pricing_tiers.
      products: products.map((p) => {
        const cvEntry = compareVendors.get(p.slug);
        let priceText = startPriceText(p);
        let priceSort = startPriceNumeric(p);
        if (cvEntry && typeof cvEntry.start === "string" && cvEntry.start) {
          const start = cvEntry.start.replace(/\s*\(.*?\)\s*$/, "");
          const num = start.replace(/,/g, "").match(/\d+(?:\.\d+)?/);
          priceSort = num ? parseFloat(num[0]) : null;
          priceText = /^\$|^C\$|^\d/.test(start) ? `From ${start}` : start;
        }
        return {
        slug: p.slug,
        name: p.name,
        category: p.category,
        priceText,
        priceSort,
        dealHeadline: p.deal && !isExpiredDeal(p) ? p.deal.headline : null,
        country: p.canadian ? "CA" : null,
        url: `/deals/${p.slug}.html`,
        };
      }),
    },
    null,
    1
  ) + "\n"
);

console.log(`Generated ${filesWritten} files (HTML + sitemap.xml + robots.txt + data/deals-index.json) for host ${HOST}`);
