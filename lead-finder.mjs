#!/usr/bin/env node
/**
 * lead-finder: find local businesses on Google Maps that have NO website,
 * only a social page, a broken site, or an outdated site (e.g. footer
 * copyright <= 2025). Uses the official Google Places API (New).
 *
 * Zero dependencies. Requires Node 18+.
 */
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { parseArgs } from "node:util";

const PLACES_URL = "https://places.googleapis.com/v1/places:searchText";
const FIELD_MASK = [
  "places.id",
  "places.displayName",
  "places.formattedAddress",
  "places.nationalPhoneNumber",
  "places.internationalPhoneNumber",
  "places.websiteUri",
  "places.rating",
  "places.userRatingCount",
  "places.googleMapsUri",
  "places.businessStatus",
  "places.primaryTypeDisplayName",
  "nextPageToken",
].join(",");

// Hosts that mean "they don't really have their own website".
const SOCIAL_HOSTS = [
  "facebook.com", "fb.com", "instagram.com", "linktr.ee", "wa.me", "whatsapp.com",
  "twitter.com", "x.com", "tiktok.com", "linkedin.com", "yelp.com",
  "business.site", // Google Business Profile sites - shut down in 2024, now dead
  "g.page", "google.com", "sites.google.com", "youtube.com",
];

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

// ---------------------------------------------------------------- CLI

const HELP = `
Usage:
  node lead-finder.mjs --categories "plumber,electrician" --locations "Raleigh NC,Cary NC"
  node lead-finder.mjs --query "hair salon in North Hills Raleigh NC" --query "dentist in Garner NC"
  node lead-finder.mjs --queries-file queries.txt
  node lead-finder.mjs --check-url https://example.com      (test the site checker only)

Options:
  --categories, -c   Comma-separated business types
  --locations,  -l   Comma-separated areas (combined with every category)
  --query,      -q   A raw search query (repeatable)
  --queries-file     Text file, one query per line
  --cutoff-year      Sites whose latest copyright year is <= this are "outdated" (default: last year)
  --pages            Result pages per query, 20 results each, max 3 (default: 3)
  --out, -o          Output CSV path (default: leads-<date>.csv)
  --include-ok       Also write businesses whose site looks fine
  --concurrency      Parallel website checks (default: 8)
  --api-key          Google API key (or set GOOGLE_MAPS_API_KEY env var / .env file)
  --monthly-limit    Stop after this many Google requests per month (default: 500,
                     half of Google's 1,000 free). Tracked in usage.json.
  --usage            Show how many requests you've used this month and exit
`;

const { values: args } = parseArgs({
  options: {
    categories: { type: "string", short: "c" },
    locations: { type: "string", short: "l" },
    query: { type: "string", short: "q", multiple: true },
    "queries-file": { type: "string" },
    "cutoff-year": { type: "string" },
    pages: { type: "string", default: "3" },
    out: { type: "string", short: "o" },
    "include-ok": { type: "boolean", default: false },
    concurrency: { type: "string", default: "8" },
    "api-key": { type: "string" },
    "monthly-limit": { type: "string", default: "500" },
    usage: { type: "boolean", default: false },
    "check-url": { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

const CURRENT_YEAR = new Date().getFullYear();
const CUTOFF = Number(args["cutoff-year"] ?? CURRENT_YEAR - 1);

// ---------------------------------------------------------------- Usage guard
// Google won't let you lower the daily Text Search quota, so this script keeps
// its own monthly count and refuses to send requests past the free allowance.

const USAGE_PATH = new URL("./usage.json", import.meta.url);
const MONTHLY_LIMIT = Number(args["monthly-limit"]);
const usage = loadUsage();

class LimitReached extends Error {}

function loadUsage() {
  const month = new Date().toISOString().slice(0, 7);
  try {
    const u = JSON.parse(readFileSync(USAGE_PATH, "utf8"));
    if (u.month === month) return u;
  } catch {}
  return { month, requests: 0 };
}

/** Count a request BEFORE sending it, so a crash can only over-count (the safe direction). */
function takeRequest() {
  if (usage.requests >= MONTHLY_LIMIT) {
    throw new LimitReached(
      `Monthly limit reached: ${usage.requests}/${MONTHLY_LIMIT} requests used in ${usage.month}. ` +
        `Resets next month (or raise --monthly-limit if you accept paying $35 per 1,000).`
    );
  }
  usage.requests++;
  writeFileSync(USAGE_PATH, JSON.stringify(usage, null, 2));
}

// ---------------------------------------------------------------- Places API

async function searchPlaces(apiKey, query, maxPages) {
  const results = [];
  let pageToken;
  for (let page = 0; page < maxPages; page++) {
    try {
      takeRequest();
    } catch (e) {
      if (e instanceof LimitReached && results.length) return results; // keep partial pages
      throw e;
    }
    const body = { textQuery: query, pageSize: 20, ...(pageToken && { pageToken }) };
    const res = await fetch(PLACES_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": FIELD_MASK,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`Places API ${res.status}: ${(await res.text()).slice(0, 500)}`);
    }
    const data = await res.json();
    results.push(...(data.places ?? []));
    pageToken = data.nextPageToken;
    if (!pageToken) break;
    await sleep(1500); // next page token needs a moment to become valid
  }
  return results;
}

// ---------------------------------------------------------------- Website checker

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

function isSocial(url) {
  const h = hostOf(url);
  return SOCIAL_HOSTS.some((s) => h === s || h.endsWith("." + s));
}

/** Latest copyright year in the page, "dynamic" if set by JS, or null. */
function findCopyrightYear(html) {
  const marker = /(©|&copy;|&#169;|&#xa9;|copyright)/gi;
  let best = null;
  let dynamic = false;
  let m;
  while ((m = marker.exec(html))) {
    const snippet = html.slice(m.index, m.index + 120);
    if (/getFullYear|new Date\(|\{\{\s*year|date\(['"]Y/i.test(snippet)) dynamic = true;
    for (const y of snippet.matchAll(/\b(19[89]\d|20\d\d)\b/g)) {
      const year = Number(y[1]);
      if (year <= CURRENT_YEAR && (best === null || year > best)) best = year;
    }
  }
  if (best !== null) return best;
  return dynamic ? "dynamic" : null;
}

async function checkWebsite(url) {
  const out = { finalUrl: url, httpStatus: "", copyrightYear: "", lastModified: "", issues: [] };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  let res, html;
  try {
    res = await fetch(url, {
      redirect: "follow",
      signal: ctrl.signal,
      headers: { "User-Agent": UA, Accept: "text/html,*/*" },
    });
    html = (await res.text()).slice(0, 2_000_000);
  } catch (e) {
    out.issues.push(`unreachable (${e.cause?.code ?? e.name})`);
    return { ...out, verdict: "BROKEN" };
  } finally {
    clearTimeout(timer);
  }

  out.finalUrl = res.url;
  out.httpStatus = res.status;
  if (res.status >= 400) {
    out.issues.push(`HTTP ${res.status}`);
    return { ...out, verdict: "BROKEN" };
  }
  if (isSocial(res.url)) {
    out.issues.push("redirects to social/placeholder page");
    return { ...out, verdict: "SOCIAL_ONLY" };
  }

  // Parked / for-sale / expired domain pages
  if (/domain (is )?(for sale|parked|expired)|buy this domain|this domain may be for sale|parkingcrew|sedoparking/i.test(html)) {
    out.issues.push("parked/expired domain");
    return { ...out, verdict: "BROKEN" };
  }

  // --- Age signals
  const year = findCopyrightYear(html);
  out.copyrightYear = year ?? "";
  const lm = res.headers.get("last-modified");
  const lmYear = lm ? new Date(lm).getFullYear() : null;
  if (lmYear) out.lastModified = lmYear;

  let outdated = false;
  if (typeof year === "number" && year <= CUTOFF) {
    out.issues.push(`copyright ${year}`);
    outdated = true;
  } else if (year === null && lmYear && lmYear <= CUTOFF) {
    out.issues.push(`last-modified ${lmYear}`);
    outdated = true;
  }

  // --- Old-tech signals
  const tech = [];
  if (!res.url.startsWith("https://")) tech.push("no HTTPS");
  if (!/<meta[^>]+name=["']?viewport/i.test(html)) tech.push("not mobile-friendly (no viewport)");
  const jq = html.match(/jquery[.-]?v?([12])\.\d+(\.\d+)?(\.min)?\.js/i);
  if (jq) tech.push(`old jQuery ${jq[1]}.x`);
  if (/\.swf\b|shockwave-flash/i.test(html)) tech.push("uses Flash");
  const wp = html.match(/<meta[^>]+generator[^>]+WordPress\s*(\d+)\.(\d+)/i);
  if (wp && Number(wp[1]) < 6) tech.push(`old WordPress ${wp[1]}.${wp[2]}`);
  if (/<frameset|<marquee|<font\s/i.test(html)) tech.push("ancient HTML tags");
  if (/under construction|coming soon/i.test(html) && html.length < 20000) tech.push("under construction / placeholder");
  out.issues.push(...tech);

  if (outdated || tech.length >= 2) return { ...out, verdict: "OUTDATED" };
  return { ...out, verdict: "OK" };
}

// ---------------------------------------------------------------- Scoring

function scoreLead(verdict, issues, reviews) {
  const base = { NO_WEBSITE: 100, SOCIAL_ONLY: 90, BROKEN: 85, OUTDATED: 60, OK: 0 }[verdict];
  const issueBonus = verdict === "OUTDATED" ? Math.min(issues.length * 5, 25) : 0;
  // More reviews = established business with budget, worth calling first
  const activity = Math.min(Math.round((reviews ?? 0) / 10), 20);
  return base + issueBonus + activity;
}

// ---------------------------------------------------------------- Helpers

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

function csvCell(v) {
  const s = String(v ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function loadDotEnv() {
  const path = new URL("./.env", import.meta.url);
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

function buildQueries() {
  const q = [...(args.query ?? [])];
  if (args["queries-file"]) {
    q.push(...readFileSync(args["queries-file"], "utf8").split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith("#")));
  }
  const split = (s) => (s ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const cats = split(args.categories);
  const locs = split(args.locations);
  for (const c of cats) {
    if (locs.length) for (const l of locs) q.push(`${c} in ${l}`);
    else q.push(c);
  }
  return [...new Set(q)];
}

// ---------------------------------------------------------------- Main

async function main() {
  if (args.help) return console.log(HELP);
  if (args.usage) {
    return console.log(`${usage.month}: ${usage.requests}/${MONTHLY_LIMIT} Google requests used (${MONTHLY_LIMIT - usage.requests} left)`);
  }

  if (args["check-url"]) {
    const r = await checkWebsite(args["check-url"]);
    return console.log(JSON.stringify(r, null, 2));
  }

  loadDotEnv();
  const apiKey = args["api-key"] ?? process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) {
    console.error("Missing API key. Set GOOGLE_MAPS_API_KEY in .env or pass --api-key.\n" + HELP);
    process.exit(1);
  }
  const queries = buildQueries();
  if (!queries.length) {
    console.error("No queries given.\n" + HELP);
    process.exit(1);
  }

  const pages = Math.min(Math.max(Number(args.pages) || 3, 1), 3);
  const places = new Map();
  for (const query of queries) {
    if (usage.requests >= MONTHLY_LIMIT) {
      console.log(`\nMonthly limit of ${MONTHLY_LIMIT} requests reached; skipping remaining searches.`);
      break;
    }
    process.stdout.write(`Searching: ${query} ... `);
    try {
      const found = await searchPlaces(apiKey, query, pages);
      let added = 0;
      for (const p of found) {
        if (p.businessStatus && p.businessStatus !== "OPERATIONAL") continue;
        if (!places.has(p.id)) {
          places.set(p.id, { ...p, query });
          added++;
        }
      }
      console.log(`${found.length} found, ${added} new`);
    } catch (e) {
      console.log(`FAILED\n  ${e.message}`);
    }
  }

  const list = [...places.values()];
  const withSite = list.filter((p) => p.websiteUri && !isSocial(p.websiteUri)).length;
  console.log(`\n${list.length} unique businesses. Checking ${withSite} websites...`);

  let done = 0;
  const rows = await mapLimit(list, Number(args.concurrency) || 8, async (p) => {
    let check;
    if (!p.websiteUri) check = { verdict: "NO_WEBSITE", issues: ["no website on Google"] };
    else if (isSocial(p.websiteUri)) check = { verdict: "SOCIAL_ONLY", issues: [`website is ${hostOf(p.websiteUri)}`] };
    else {
      check = await checkWebsite(p.websiteUri);
      if (++done % 10 === 0) process.stdout.write(`  ${done}/${withSite}\r`);
    }
    return {
      status: check.verdict,
      score: scoreLead(check.verdict, check.issues, p.userRatingCount),
      name: p.displayName?.text ?? "",
      category: p.primaryTypeDisplayName?.text ?? "",
      phone: p.nationalPhoneNumber ?? p.internationalPhoneNumber ?? "",
      address: p.formattedAddress ?? "",
      website: p.websiteUri ?? "",
      copyright_year: check.copyrightYear ?? "",
      issues: check.issues.join("; "),
      rating: p.rating ?? "",
      reviews: p.userRatingCount ?? 0,
      maps_url: p.googleMapsUri ?? "",
      query: p.query,
    };
  });

  const leads = rows
    .filter((r) => args["include-ok"] || r.status !== "OK")
    .sort((a, b) => b.score - a.score);

  const outPath = args.out ?? `leads-${new Date().toISOString().slice(0, 10)}.csv`;
  const headers = Object.keys(rows[0] ?? { status: "" });
  const csv = [headers.join(","), ...leads.map((r) => headers.map((h) => csvCell(r[h])).join(","))].join("\n");
  writeFileSync(outPath, "﻿" + csv, "utf8"); // BOM so Excel opens UTF-8 correctly

  const count = (s) => rows.filter((r) => r.status === s).length;
  console.log(`\nResults:
  NO_WEBSITE   ${count("NO_WEBSITE")}
  SOCIAL_ONLY  ${count("SOCIAL_ONLY")}
  BROKEN       ${count("BROKEN")}
  OUTDATED     ${count("OUTDATED")}  (copyright <= ${CUTOFF} or old tech)
  OK           ${count("OK")}
\nWrote ${leads.length} leads to ${outPath}
Google requests this month: ${usage.requests}/${MONTHLY_LIMIT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
