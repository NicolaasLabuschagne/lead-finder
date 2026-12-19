// The dashboard home: one card per area, and the Health sphere that sums them up.
//   Leads:    counts by stage; a stage with follow-ups due is an issue.
//   Websites: the client sites you look after, with the edits and problems on each. A site with an open
//             problem, something past its due date, or that isn't responding is an issue.
// Each website has a patch on the sphere that turns red when it has an issue. Stage issues show in the chips and the count.
// Once sites have more than one category, the sphere shows one patch per category instead; clicking one zooms in to
// that category's sites. A category holds at most GROUP_MAX sites on the sphere: the rest go to "Auto 2", "Auto 3"...
const STAGES = ["Not called", "No answer", "Interested", "Mockup sent", "Won"]; // same order and colours as the board
const ARCHIVED = "Not interested";
const KINDS = { problem: "Problem", edit: "Edit" };
const STATUS = { open: "Open", doing: "In progress", done: "Done" };
const CHECK_EVERY = 5 * 60 * 1000; // how often open dashboards check that each site responds
const GROUP_MAX = 12;   // sites per patch group: as many as the sphere shows at a good size
const CHIPS_MAX = 8;    // failing sites named under the sphere; the rest are one "+N more" chip

let db, core = null;
let leads = [], sites = [], items = [];
let sitesReady = true; // false until the website tables exist in Supabase
let panel = null; // { view: "site", id } | { view: "item", id } | { view: "newsite" }
let addKind = "problem";
let hasCategory = false; // false until supabase/add-categories-and-links.sql has run
let zoomed = null;       // the category group the sphere is zoomed into, by key
let zoomMove = null;     // the zoom to animate on the next render

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const today = () => new Date().toLocaleDateString("en-CA");
const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? u : "");
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u || ""; } };
const shortDate = (d) => new Date(d.length === 10 ? d + "T12:00" : d).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const timeOf = (d) => d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const stageOf = (r) => (!r.outcome ? "Not called" : [...STAGES, ARCHIVED].includes(r.outcome) ? r.outcome : null);
// Same rule as the board: due today or earlier, and not finished with
const isDue = (r) => !!r.follow_up && r.follow_up <= today() && !["Won", ARCHIVED, "Do not call"].includes(r.outcome);
const isLate = (i) => i.status !== "done" && !!i.due && i.due <= today();
const siteById = (id) => sites.find((s) => s.id === Number(id));
const itemById = (id) => items.find((i) => i.id === Number(id));
const CLOSE_ICON = `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m1 1 10 10M11 1 1 11"/></svg>`;
const TICK = `<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m1 5 3 3 5-6"/></svg>`;
const OUT = `<svg width="7" height="7" viewBox="0 0 7 7" fill="none" stroke="currentColor" aria-hidden="true"><path d="M1 6 6 1M2 1h4v4"/></svg>`;

// ---------- database
async function fetchAll(table, cols) {
  const all = [];
  let last = 0;
  for (;;) { // Supabase caps each response, so page until empty
    const { data, error } = await db.from(table).select(cols).gt("id", last).order("id").limit(1000);
    if (error) throw error;
    if (!data.length) return all;
    all.push(...data);
    last = data[data.length - 1].id;
  }
}
const missingTable = (e) => ["42P01", "PGRST205"].includes(e?.code) || /does not exist|could not find the table/i.test(e?.message || "");

async function loadAll() {
  const [l, s, i] = await Promise.allSettled([
    fetchAll("leads", "id,name,outcome,follow_up,category"),
    fetchAll("sites", "*"),
    fetchAll("site_items", "*"),
  ]);
  if (l.status === "rejected") throw l.reason;
  leads = l.value;
  const bad = [s, i].find((r) => r.status === "rejected");
  if (bad && missingTable(bad.reason)) { sitesReady = false; sites = []; items = []; return; }
  if (bad) throw bad.reason;
  sitesReady = true;
  sites = s.value; items = i.value;
  hasCategory = sites.length ? "category" in sites[0] : !(await db.from("sites").select("category").limit(1)).error;
}

// Saves, then updates the page. Returns the saved row, or null after saying what went wrong.
async function save(query) {
  const { data, error } = await query;
  if (error) { showError(`Not saved: ${error.message}`); core?.flash(); return null; }
  showError("");
  return data;
}

// ---------- is each site up?
// The check-sites function (supabase/functions) visits each site from a server every 5 minutes and saves the
// status code on the site, e.g. 200 or 500. Its answer always wins. Until that function is deployed, this page
// checks from your browser instead, which can only tell whether a site answers at all, not what it answered.
const checks = new Map(); // browser results: site id -> { state: "up" | "down" | "unknown", at, why }
const busy = new Set();   // sites being checked right now
let serverChecks = null;  // null = not tried yet, true = the function answers, false = not deployed yet

async function checkSite(s) {
  if (!s || !safeUrl(s.url)) return;
  const wasDown = verdict(s).state === "down";
  busy.add(s.id);
  renderAfterCheck(s);
  if (serverChecks !== false) {
    let res = {};
    try { res = await db.functions.invoke("check-sites", { body: { site_id: s.id } }); } catch (e) { res = { error: e }; }
    if (!res.error && res.data?.results) {
      serverChecks = true;
      for (const r of res.data.results) Object.assign(siteById(r.id) || {}, r);
    } else if (serverChecks === null) serverChecks = false; // not deployed yet
  }
  if (!s.checked_at) await browserCheck(s);
  busy.delete(s.id);
  if (!siteById(s.id)) return; // deleted while checking
  if (!wasDown && verdict(s).state === "down") core?.flash();
  renderAfterCheck(s);
}

async function browserCheck(s) {
  const url = safeUrl(s.url);
  if (location.protocol === "https:" && url.startsWith("http:")) {
    checks.set(s.id, { state: "unknown", at: new Date(), why: "Can't check http:// addresses from this page" });
    return;
  }
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 10000);
  try {
    await fetch(url, { mode: "no-cors", cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", signal: ctl.signal });
    checks.set(s.id, { state: "up", at: new Date() });
  } catch {
    checks.set(s.id, { state: "down", at: new Date(), why: ctl.signal.aborted ? "No answer in 10 seconds" : "Couldn't connect" });
  } finally { clearTimeout(timer); }
}

// Sites the server hasn't checked yet get checked from here. The rest refresh when the page reloads its data.
function checkAll() { if (sitesReady) for (const s of sites) if (!s.checked_at) checkSite(s); }
setInterval(() => { if (!document.hidden && db && !$("home").hidden) reload(true); }, CHECK_EVERY);

const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const when = (d) => (d.toDateString() === new Date().toDateString() ? timeOf(d) : `${shortDate(d.toISOString())}, ${timeOf(d)}`);
const STATE_TEXT = { up: "Responding", down: "Not responding", unknown: "Not checked", checking: "Checking...", none: "No web address" };

// What we know about a site right now: its state for the dot, a line of text, and a short reason when it's failing
function verdict(s) {
  if (!safeUrl(s.url)) return { state: "none", text: [STATE_TEXT.none] };
  const checking = busy.has(s.id);
  if (s.checked_at) {
    const at = `checked ${when(new Date(s.checked_at))}`;
    if (s.check_ok) return { state: "up", checking, text: [STATE_TEXT.up, s.check_status, s.check_ms != null && `${s.check_ms} ms`, at] };
    return { state: "down", checking, reason: s.check_status ? `error ${s.check_status}` : "not responding",
      text: [s.check_error || STATE_TEXT.down, s.failing_since && `since ${when(new Date(s.failing_since))}`, at] };
  }
  const c = checks.get(s.id);
  if (!c) return { state: "checking", checking: true, text: [STATE_TEXT.checking] };
  return { state: c.state, checking, reason: "not responding", text: [STATE_TEXT[c.state], c.why, `checked ${when(c.at)}`] };
}
const stateOf = (s) => verdict(s).state;
function checkText(s) {
  const v = verdict(s);
  return v.text.filter((x) => x || x === 0).join(" · ") + (v.checking && v.state !== "checking" ? " · checking again..." : "");
}
const dotFor = (s) => `<i class="state ${stateOf(s)}" aria-hidden="true"></i>`;

// ---------- what counts as an issue
function siteHealth(s) {
  const open = items.filter((i) => i.site_id === s.id && i.status !== "done");
  const problems = open.filter((i) => i.kind === "problem").length, edits = open.length - problems;
  const late = open.filter(isLate).length;
  const v = verdict(s), down = v.state === "down";
  const reasons = [down && v.reason, problems && plural(problems, "open problem"), late && `${plural(late, "item")} due`].filter(Boolean);
  return { problems, edits, late, down, reasons, alert: reasons.length > 0 };
}

// ---------- categories
// "food " and "Food" are one category, shown the way its oldest site spells it
const catRaw = (s) => (hasCategory && s.category?.trim()) || "";
function catName(s) {
  const k = catRaw(s).toLowerCase();
  if (!k) return "";
  let first = null;
  for (const x of sites) if (catRaw(x).toLowerCase() === k && (!first || x.id < first.id)) first = x;
  return first ? catRaw(first) : catRaw(s);
}
// Sites grouped by category, oldest first, so a group keeps its place on the sphere as sites are added.
// A category past GROUP_MAX splits: "Auto", "Auto 2"... Sites without one are "Other", or "Sites" if none have one.
function groupsOf(list) {
  const anyCat = list.some(catName), byCat = new Map();
  for (const s of [...list].sort((a, b) => a.id - b.id)) {
    const name = catName(s) || (anyCat ? "Other" : "Sites"), k = name.toLowerCase();
    if (!byCat.has(k)) byCat.set(k, { name, sites: [] });
    byCat.get(k).sites.push(s);
  }
  const out = [];
  for (const [k, { name, sites: ss }] of byCat)
    for (let n = 0; n * GROUP_MAX < ss.length; n++)
      out.push({ key: `${k}#${n + 1}`, name: n ? `${name} ${n + 1}` : name, cat: name, sites: ss.slice(n * GROUP_MAX, (n + 1) * GROUP_MAX) });
  return out.sort((a, b) => a.sites[0].id - b.sites[0].id);
}
const FAILING = "!failing"; // the group panel can also list every site with an issue
function groupByKey(key) {
  if (key === FAILING) return { key, name: "Sites with issues", sites: sites.filter((s) => siteHealth(s).alert).sort((a, b) => a.name.localeCompare(b.name)) };
  return groupsOf(sites).find((g) => g.key === key);
}
function zoomInto(key) {
  if (zoomed === key) return;
  const groups = groupsOf(sites); // the sphere flies to where this category sits among all of them, and stays there
  zoomMove = { via: "in", slot: [groups.findIndex((g) => g.key === key), groups.length] };
  zoomed = key;
  render();
}
function zoomOut() {
  if (!zoomed) return;
  zoomMove = { via: "out", to: `group:${zoomed}` };
  zoomed = null;
  render();
}
// A site's own patch if the sphere is showing it, else its category's
function burstSite(id) {
  if (zoomed || groupsOf(sites).length < 2) return core?.burst(`site:${id}`);
  const g = groupsOf(sites).find((x) => x.sites.some((s) => s.id === id));
  core?.burst(`group:${g?.key}`);
}

// ---------- cards
function render() {
  const per = STAGES.map((stage, i) => {
    const rows = leads.filter((r) => stageOf(r) === stage);
    return { stage, i, count: rows.length, due: rows.filter(isDue).length };
  });
  const siteRows = sites.map((s) => ({ s, h: siteHealth(s) }));
  renderHealth(per, siteRows);
  renderLeads(per);
  renderSites(siteRows);
  if (panel?.view === "group") renderGroupList();
}

function renderHealth(per, siteRows) {
  const health = new Map(siteRows.map((r) => [r.s.id, r.h]));
  const siteLabel = (s, h) => `${s.name}: ${h.alert ? h.reasons.join(", ") : "all good"}`;
  const groups = groupsOf(sites), grouped = groups.length > 1;
  if (!grouped || !groups.some((g) => g.key === zoomed)) zoomed = null; // its sites moved or went
  const zoomG = groups.find((g) => g.key === zoomed);
  const siteSec = (s) => ({ id: `site:${s.id}`, site: s.id, alert: health.get(s.id).alert, label: siteLabel(s, health.get(s.id)) });
  const groupSec = (g) => {
    const bad = g.sites.filter((s) => health.get(s.id).alert).length;
    return { id: `group:${g.key}`, group: g.key, alert: bad > 0, label: `${g.name}: ${bad ? `${plural(bad, "site")} with issues` : `${plural(g.sites.length, "site")}, all good`}` };
  };
  // only websites get patches on the sphere; stages stay in the chips below it
  const list = zoomG ? zoomG.sites.map(siteSec) : grouped ? groups.map(groupSec) : [...sites].sort((a, b) => a.id - b.id).map(siteSec);
  core?.setSections(list, zoomMove || { focus: !!zoomG });
  zoomMove = null;

  const issues = [...per.filter((s) => s.due).map((s) => `${s.stage}: ${plural(s.due, "follow-up")} due`), ...siteRows.filter((r) => r.h.alert).map((r) => siteLabel(r.s, r.h))];
  $("healthState").textContent = issues.length ? plural(issues.length, "issue") : "All clear";
  $("healthState").classList.toggle("bad", issues.length > 0);
  $("core").setAttribute("aria-label", `Health${zoomG ? `, showing ${zoomG.name}` : ""}: ${issues.length ? issues.join("; ") : "all clear"}`);
  $("zoomName").textContent = zoomG ? zoomG.name : "";
  $("zoomOut").hidden = !zoomG;

  // Under the sphere: only what needs you, plus the categories to find a site by
  const stages = per.filter((s) => s.due).map((s) => `<li><a href="leads/#due" class="bad" data-stage="${esc(s.stage)}" title="${plural(s.due, "follow-up")} due"><i class="dot s${s.i}" aria-hidden="true"></i>${esc(s.stage)} <b>${s.due} due</b></a></li>`);
  const cats = grouped ? groups.map((g) => {
    const bad = g.sites.filter((s) => health.get(s.id).alert).length;
    return `<li><button class="cat ${bad ? "bad" : ""}" data-group="${esc(g.key)}" aria-pressed="${g.key === zoomed}" title="${esc(`${plural(g.sites.length, "site")}${bad ? `, ${bad} with issues` : ""}`)}">${esc(g.name)} <b>${bad ? `${bad} of ${g.sites.length}` : g.sites.length}</b></button></li>`;
  }) : [];
  const failing = siteRows.filter((r) => r.h.alert).sort((a, b) => a.s.name.localeCompare(b.s.name));
  const fails = failing.slice(0, CHIPS_MAX).map(({ s, h }) => `<li><button class="bad" data-site="${s.id}" title="${esc(h.reasons.join(", "))}">${dotFor(s)}${esc(s.name)} <b>${esc(h.reasons[0])}</b></button></li>`);
  if (failing.length > CHIPS_MAX) fails.push(`<li><button class="bad" data-group="${FAILING}">+${failing.length - CHIPS_MAX} more with issues</button></li>`);
  const parts = [stages, cats, fails].filter((x) => x.length).map((x) => x.join(""));
  if (!parts.length && sites.length) parts.push(`<li class="calm">${plural(sites.length, "website")} · all good</li>`);
  $("legend").innerHTML = parts.join(`<li class="sep" aria-hidden="true"></li>`);
  $("legend").hidden = !parts.length;
}

function renderLeads(per) {
  const archived = leads.filter((r) => stageOf(r) === ARCHIVED).length, older = leads.filter((r) => !stageOf(r)).length;
  const onBoard = per.reduce((n, s) => n + s.count, 0), due = per.reduce((n, s) => n + s.due, 0);
  const most = Math.max(1, ...per.map((s) => s.count));
  $("leadStats").innerHTML = leads.length ? `
    <p class="total"><strong>${onBoard}</strong> ${onBoard === 1 ? "lead" : "leads"} on the board</p>
    <ul class="stagelist">${per.map((s) => `<li><i class="dot s${s.i}" aria-hidden="true"></i><span>${esc(s.stage)}</span>
      <span class="bar" aria-hidden="true"><i class="s${s.i}" style="width:${s.count ? `max(3px, ${(s.count / most) * 100}%)` : 0}"></i></span><b>${s.count}</b></li>`).join("")}</ul>
    ${due ? `<a class="due" href="leads/#due">${plural(due, "follow-up")} due</a>` : ""}
    ${archived || older ? `<p class="extra">${[archived && `${archived} not interested`, older && `${older} with an older outcome`].filter(Boolean).join(" · ")}</p>` : ""}`
    : `<p class="quiet">No leads yet. Open the board and import a CSV from the lead finder.</p>`;
}

function renderSites(siteRows) {
  $("addSite").hidden = !sitesReady;
  $("addSite").classList.toggle("primary", sitesReady && !sites.length); // the main action only while there's nothing here
  if (!sitesReady) {
    $("sitesBody").innerHTML = `<p class="quiet">One step left: in Supabase, open SQL Editor, paste <code>supabase/add-sites.sql</code> from this project and run it. Then refresh this page.</p>`;
    return;
  }
  if (!sites.length) {
    $("sitesBody").innerHTML = `<p class="quiet">No sites yet. Add the websites you look after, then log edits and problems against each one.</p>`;
    return;
  }
  const problems = siteRows.reduce((n, r) => n + r.h.problems, 0), edits = siteRows.reduce((n, r) => n + r.h.edits, 0);
  const down = siteRows.filter((r) => r.h.down).length;
  const rows = [...siteRows].sort((a, b) => b.h.alert - a.h.alert || a.s.name.localeCompare(b.s.name)); // problems first
  $("sitesBody").innerHTML = `
    <p class="total"><strong>${sites.length}</strong> ${sites.length === 1 ? "site" : "sites"}</p>
    <p class="sitesum">${[problems && `<span class="bad">${plural(problems, "open problem")}</span>`, down && `<span class="bad">${down} failing ${down === 1 ? "its check" : "their checks"}</span>`, edits && `${plural(edits, "edit")} to do`].filter(Boolean).join(" · ") || "Nothing open"}</p>
    <ul class="sitelist">${rows.map(({ s, h }) => siteRowHTML(s, h)).join("")}</ul>`;
}
const panelSite = () => panel && (panel.view === "site" ? panel.id : panel.view === "item" ? itemById(panel.id)?.site_id : null);
function siteRowHTML(s, h) {
  const sub = [safeUrl(s.url) ? hostOf(s.url) : STATE_TEXT.none, catName(s)].filter(Boolean).join(" · ");
  return `<li data-find="${esc(`${s.name} ${s.url || ""} ${catName(s)}`.toLowerCase())}"><button class="siterow ${h.alert ? "bad" : ""} ${panelSite() === s.id ? "sel" : ""}" data-site="${s.id}">
        ${dotFor(s)}<span class="sname"><span>${esc(s.name)}</span><small>${esc(sub)}</small></span>
        <span class="scount">${[h.down && `<b>${esc(cap(verdict(s).reason))}</b>`, h.problems && `<b>${plural(h.problems, "problem")}</b>`, h.edits && `<span>${plural(h.edits, "edit")}</span>`].filter(Boolean).join("") || `<span class="none">Nothing open</span>`}</span>
      </button></li>`;
}

// A check finishing only touches the status bits, so nothing you're typing in the panel is lost.
function renderAfterCheck(s) {
  render();
  if (panel?.view === "site" && panel.id === s.id) {
    const where = $("panel").querySelector(".where");
    if (where) where.innerHTML = `${dotFor(s)}<span>${esc(checkText(s))}</span>`;
  }
}

// ---------- side panel
let opener = null;
function openPanel(next, from) {
  if (from) opener = from;
  panel = next;
  renderPanel();
  render();
  $("panel").scrollTop = 0;
  $("panel").inert = false;
  document.body.classList.add("panel-open");
  const first = panel.view === "newsite" ? $("siteName") : panel.view === "site" ? $("itemTitle") : null;
  (first || $("panel")).focus({ preventScroll: true });
}
function closePanel() {
  if (!panel) return;
  if ($("panel").contains(document.activeElement)) document.activeElement.blur(); // saves a half-typed field
  const was = panel;
  panel = null;
  $("panel").inert = true;
  document.body.classList.remove("panel-open");
  render();
  const siteId = was.view === "site" ? was.id : was.view === "item" ? itemById(was.id)?.site_id : null;
  const back = (siteId && $("sitesBody").querySelector(`[data-site="${siteId}"]`)) || (opener?.isConnected ? opener : $("addSite"));
  back?.focus({ preventScroll: true });
}

function renderPanel() {
  if (!panel) return;
  if (panel.view === "group") {
    const g = groupByKey(panel.key);
    if (!g) return closePanel();
    $("panel").setAttribute("aria-label", g.name);
    $("panel").innerHTML = `<div class="phead"><span class="where" id="groupSum"></span><button class="icon" data-close aria-label="Close">${CLOSE_ICON}</button></div>
      <h2 class="title">${esc(g.name)}</h2>
      <input type="search" id="findSite" placeholder="Find a site" aria-label="Find a site" autocomplete="off">
      <ul class="sitelist plist" id="groupList"></ul>
      <p class="nothing" id="noMatch" hidden>No site matches.</p>`;
    renderGroupList();
    return;
  }
  if (panel.view === "newsite") {
    $("panel").setAttribute("aria-label", "Add a site");
    $("panel").innerHTML = newSiteHTML();
    return;
  }
  if (panel.view === "item") {
    const it = itemById(panel.id);
    if (!it) return closePanel();
    $("panel").setAttribute("aria-label", it.title);
    $("panel").innerHTML = itemHTML(it);
    return;
  }
  const s = siteById(panel.id);
  if (!s) return closePanel();
  $("panel").setAttribute("aria-label", s.name);
  $("panel").innerHTML = siteHTML(s);
}

// A category's sites (or every site with an issue), with a search box to find one quickly
function renderGroupList() {
  const g = groupByKey(panel.key), list = $("groupList");
  if (!list) return;
  const rows = (g?.sites || []).map((s) => ({ s, h: siteHealth(s) })).sort((a, b) => b.h.alert - a.h.alert || a.s.name.localeCompare(b.s.name));
  const bad = rows.filter((r) => r.h.alert).length;
  $("groupSum").innerHTML = rows.length ? `${plural(rows.length, "site")}${bad && panel.key !== FAILING ? ` · <b>${bad} with issues</b>` : ""}` : "Nothing here now";
  list.innerHTML = rows.map(({ s, h }) => siteRowHTML(s, h)).join("");
  filterGroupList();
}
function filterGroupList() {
  const q = ($("findSite")?.value || "").trim().toLowerCase();
  let shown = 0;
  for (const li of $("groupList").children) { li.hidden = !!q && !li.dataset.find.includes(q); shown += !li.hidden; }
  $("noMatch").hidden = shown > 0 || !$("groupList").children.length;
}
const catList = () => `<datalist id="cats">${[...new Set(sites.map(catName).filter(Boolean))].sort().map((c) => `<option value="${esc(c)}">`).join("")}</datalist>`;

function newSiteHTML() {
  const won = leads.filter((r) => r.outcome === "Won" && !sites.some((s) => s.lead_id === r.id)).sort((a, b) => a.name.localeCompare(b.name));
  return `<div class="phead"><h2>Add a site</h2><button class="icon" data-close aria-label="Close">${CLOSE_ICON}</button></div>
    <form id="newSite" class="fields">
      ${won.length ? `<label>From a won lead<select id="siteLead"><option value="">None</option>${won.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join("")}</select></label>` : ""}
      <label>Name<input id="siteName" required autocomplete="off"></label>
      <label>Web address<input id="siteUrl" inputmode="url" placeholder="example.com" autocomplete="off"></label>
      ${hasCategory ? `<label>Category<input id="siteCat" list="cats" value="${esc(groupByKey(zoomed)?.cat || "")}" placeholder="e.g. Auto repair" autocomplete="off"></label>${catList()}` : ""}
      <button class="primary">Add site</button>
    </form>`;
}

const byDue = (a, b) => (a.due || "9999").localeCompare(b.due || "9999") || a.id - b.id; // soonest first, undated last
function taskHTML(i) {
  const done = i.status === "done", late = isLate(i);
  const meta = [i.status === "doing" && "In progress", i.due && (late ? `Due ${shortDate(i.due)}` : `By ${shortDate(i.due)}`),
    done && i.done_at && `Done ${shortDate(i.done_at)}`, i.notes && "Has notes"].filter(Boolean).join(" · ");
  return `<div class="task ${i.kind} ${i.status} ${late ? "late" : ""}" data-item="${i.id}">
    <button class="tick" data-toggle aria-pressed="${done}" aria-label="${done ? "Reopen" : "Mark done"}: ${esc(i.title)}">${TICK}</button>
    <button class="tbody" data-open><span class="ttitle">${esc(i.title)}</span>${meta ? `<span class="tmeta">${esc(meta)}</span>` : ""}</button>
  </div>`;
}
const group = (title, list, empty) => `<h3>${title} <b>${list.length}</b></h3>${list.map(taskHTML).join("") || `<p class="nothing">${empty}</p>`}`;

function siteHTML(s) {
  const mine = items.filter((i) => i.site_id === s.id);
  const open = mine.filter((i) => i.status !== "done").sort(byDue);
  const done = mine.filter((i) => i.status === "done").sort((a, b) => (b.done_at || "").localeCompare(a.done_at || ""));
  const lead = s.lead_id && leads.find((r) => r.id === s.lead_id);
  const from = panel.from && groupByKey(panel.from);
  const where = `<span class="where">${dotFor(s)}<span>${esc(checkText(s))}</span></span>`;
  return `<div class="phead">${from ? `<button class="back" data-back>← ${esc(from.name)}</button>` : where}
      <span class="pbtns">${safeUrl(s.url) ? `<button class="plain" data-check>Check now</button>` : ""}<button class="icon" data-close aria-label="Close">${CLOSE_ICON}</button></span></div>
    <h2 class="title">${safeUrl(s.url) ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)} ${OUT}</a>` : esc(s.name)}</h2>
    ${safeUrl(s.url) ? `<p class="host">${esc(hostOf(s.url))}</p>` : ""}
    ${from ? `<p class="where wide">${dotFor(s)}<span>${esc(checkText(s))}</span></p>` : ""}

    <form id="addItem" class="add">
      <div class="seg" role="group" aria-label="Type">${Object.entries(KINDS).map(([k, l]) => `<button type="button" data-kind="${k}" aria-pressed="${k === addKind}">${l}</button>`).join("")}</div>
      <div class="addrow">
        <input id="itemTitle" required autocomplete="off" aria-label="${addKind === "problem" ? "What's wrong" : "What to change"}" placeholder="${addKind === "problem" ? "What's wrong?" : "What to change?"}">
        <input type="date" id="itemDue" aria-label="Due date (optional)" title="Due date (optional)">
        <button class="primary">Add</button>
      </div>
    </form>

    ${group("Problems", open.filter((i) => i.kind === "problem"), "No open problems")}
    ${group("Edits", open.filter((i) => i.kind === "edit"), "No edits to do")}
    ${done.length ? `<details class="donelist"><summary>${plural(done.length, "done item")}</summary>${done.map(taskHTML).join("")}</details>` : ""}

    <h3>Site</h3>
    <div class="fields">
      <label>Name<input data-sf="name" value="${esc(s.name)}" required autocomplete="off"></label>
      <label>Web address<input data-sf="url" value="${esc(s.url)}" inputmode="url" placeholder="example.com" autocomplete="off"></label>
      ${hasCategory ? `<label>Category<input data-sf="category" value="${esc(s.category)}" list="cats" placeholder="e.g. Auto repair" autocomplete="off"></label>${catList()}` : ""}
      <label>Notes<textarea data-sf="notes" rows="3" placeholder="Logins, hosting, who to contact">${esc(s.notes)}</textarea></label>
    </div>
    ${lead ? `<p class="hint from">From the lead <a href="leads/">${esc(lead.name)}</a></p>` : ""}
    <button class="danger" data-delsite>Delete site</button>`;
}

function itemHTML(it) {
  const s = siteById(it.site_id);
  const opt = (map, cur) => Object.entries(map).map(([k, l]) => `<option value="${k}" ${k === cur ? "selected" : ""}>${l}</option>`).join("");
  return `<div class="phead"><button class="back" data-back>← ${esc(s?.name || "Site")}</button><button class="icon" data-close aria-label="Close">${CLOSE_ICON}</button></div>
    <div class="fields">
      <label>Title<input data-if="title" value="${esc(it.title)}" required autocomplete="off"></label>
      <div class="pair">
        <label>Type<select data-if="kind">${opt(KINDS, it.kind)}</select></label>
        <label>Status<select data-if="status">${opt(STATUS, it.status)}</select></label>
      </div>
      <label>Due<input type="date" data-if="due" value="${esc(it.due)}" class="${isLate(it) ? "late" : ""}"></label>
      <label>Notes<textarea data-if="notes" rows="5" placeholder="Details, links, what the client said">${esc(it.notes)}</textarea></label>
    </div>
    <p class="hint stamp">Added ${esc(shortDate(it.created_at))}${it.done_at ? ` · done ${esc(shortDate(it.done_at))}` : ""}</p>
    <button class="danger" data-delitem>Delete</button>`;
}

// ---------- changes
const normUrl = (u) => { u = (u || "").trim(); return !u ? null : /^https?:\/\//i.test(u) ? u : `https://${u}`; };

async function addSite(e) {
  e.preventDefault();
  const btn = e.target.querySelector("button.primary");
  btn.disabled = true;
  const lead = $("siteLead")?.value;
  const rec = { name: $("siteName").value.trim(), url: normUrl($("siteUrl").value), lead_id: lead ? Number(lead) : null };
  if (hasCategory) rec.category = $("siteCat").value.trim() || null;
  const row = await save(db.from("sites").insert(rec).select().single());
  btn.disabled = false;
  if (!row) return;
  sites.push(row);
  checkSite(row);
  openPanel({ view: "site", id: row.id });
  toast(`${row.name} added`);
}

async function addItem(e) {
  e.preventDefault();
  const title = $("itemTitle").value.trim();
  if (!title) return;
  const btn = e.target.querySelector("button.primary");
  btn.disabled = true;
  const row = await save(db.from("site_items").insert({ site_id: panel.id, kind: addKind, title, due: $("itemDue").value || null }).select().single());
  btn.disabled = false;
  if (!row) return;
  items.push(row);
  renderPanel(); render();
  $("itemTitle").focus(); // ready for the next one
  burstSite(row.site_id);
}

async function updateItem(id, changes) {
  if ("status" in changes) changes.done_at = changes.status === "done" ? new Date().toISOString() : null;
  const row = await save(db.from("site_items").update(changes).eq("id", id).select().single());
  if (row) Object.assign(itemById(id), row);
  return row;
}

async function updateSite(id, changes) {
  const row = await save(db.from("sites").update(changes).eq("id", id).select().single());
  if (!row) return null;
  const s = siteById(id), urlChanged = s.url !== row.url;
  Object.assign(s, row);
  if (urlChanged) { checks.delete(id); checkSite(s); } // the old result was for the old address
  return row;
}

async function deleteItem(id) {
  const it = itemById(id);
  const { error } = await db.from("site_items").delete().eq("id", id);
  if (error) return showError(`Not deleted: ${error.message}`);
  items = items.filter((i) => i.id !== id);
  const { id: _, user_id: __, ...copy } = it;
  openPanel({ view: "site", id: it.site_id });
  toast(`Deleted “${it.title}”`, async () => {
    const row = await save(db.from("site_items").insert(copy).select().single());
    if (!row) return;
    items.push(row);
    renderPanel(); render();
  });
}

async function deleteSite(id) {
  const s = siteById(id), n = items.filter((i) => i.site_id === id).length;
  if (!confirm(`Delete ${s.name}${n === 1 ? " and its 1 edit or problem" : n ? ` and its ${n} edits and problems` : ""}? This can't be undone.`)) return;
  const { error } = await db.from("sites").delete().eq("id", id);
  if (error) return showError(`Not deleted: ${error.message}`);
  sites = sites.filter((x) => x.id !== id);
  items = items.filter((i) => i.site_id !== id);
  checks.delete(id);
  opener = null;
  closePanel();
  toast(`${s.name} deleted`);
}

// ---------- messages
let toastTimer, undo = null;
function toast(msg, onUndo) {
  const t = $("toast");
  t.querySelector("span").textContent = msg;
  undo = onUndo || null;
  t.querySelector("button").hidden = !undo;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, undo ? 8000 : 4000);
}
function hideToast() { $("toast").classList.remove("show"); undo = null; }
function showError(msg) { $("msg").textContent = msg; $("msg").hidden = !msg; }

// Leads change on the board (often in another tab), so reload when it says so or when you come back here.
let reloadTimer;
function reload(thenCheck) {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(async () => {
    const wasDown = new Set(sites.filter((s) => stateOf(s) === "down").map((s) => s.id));
    try {
      await loadAll(); render();
      if (sites.some((s) => stateOf(s) === "down" && !wasDown.has(s.id))) core?.flash();
      if (thenCheck) checkAll();
      else for (const s of sites) if (!s.checked_at && !checks.has(s.id) && !busy.has(s.id)) checkSite(s); // new since last time, e.g. a link pasted on the board
    } catch (e) { showError(`Couldn't load: ${e.message}`); }
  }, 250);
}

// ---------- session (shared with the board: sign in on one page and the other knows)
function showLogin() {
  closePanel(); hideToast();
  leads = []; sites = []; items = []; checks.clear(); zoomed = null;
  $("actions").hidden = $("home").hidden = true;
  $("login").hidden = false;
}

async function showHome() {
  $("login").hidden = true;
  $("actions").hidden = $("home").hidden = false;
  if (!core) core = createCore($("core"), {
    onSelect(section) { section.group ? zoomInto(section.group) : openPanel({ view: "site", id: section.site }); }, // a category patch zooms in
  });
  try { await loadAll(); showError(""); } catch (e) { showError(`Couldn't load: ${e.message}`); }
  render();
  checkAll();
}

async function start() {
  const { url, key } = window.SUPABASE_CONFIG || {};
  if (!url || !key) return showError("Not connected yet: add your Supabase URL and publishable key to shared/config.js.");
  if (key.startsWith("sb_secret_")) return showError("shared/config.js contains the secret key. Use the publishable key, and rotate the secret one if this page was ever online.");
  db = supabase.createClient(url, key);
  db.auth.onAuthStateChange((event) => { if (event === "SIGNED_OUT") showLogin(); });
  const { data } = await db.auth.getSession();
  data.session ? showHome() : showLogin();
}

// ---------- events
$("login").addEventListener("submit", async (e) => {
  e.preventDefault();
  showError("");
  const btn = e.target.querySelector("button");
  btn.disabled = true;
  const { error } = await db.auth.signInWithPassword({ email: $("email").value, password: $("password").value });
  btn.disabled = false;
  if (error) return showError(error.message);
  $("password").value = "";
  showHome();
});
$("signOut").addEventListener("click", () => db.auth.signOut({ scope: "local" }));
$("menu").addEventListener("click", (e) => { if (e.target.closest("div button")) $("menu").open = false; });
document.addEventListener("pointerdown", (e) => { if (!$("menu").contains(e.target)) $("menu").open = false; });
$("toast").querySelector("button").addEventListener("click", () => { const fn = undo; hideToast(); fn?.(); });
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if ($("menu").open) { $("menu").open = false; $("menu").querySelector("summary").focus(); } else if (panel) closePanel(); else zoomOut();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden || $("home").hidden) return;
  reload();
});

$("addSite").addEventListener("click", (e) => openPanel({ view: "newsite" }, e.currentTarget));
$("home").addEventListener("click", (e) => {
  const grp = e.target.closest("[data-group]");
  if (grp) {
    const key = grp.dataset.group;
    if (key !== FAILING) zoomInto(key);
    return panel?.view === "group" && panel.key === key ? closePanel() : openPanel({ view: "group", key }, grp);
  }
  if (e.target.closest("#zoomOut")) return zoomOut();
  const site = e.target.closest("[data-site]");
  if (site) {
    const id = Number(site.dataset.site);
    return panel?.view === "site" && panel.id === id ? closePanel() : openPanel({ view: "site", id }, site);
  }
  if (e.target === $("home")) closePanel(); // a click on the background
});

$("panel").addEventListener("click", async (e) => {
  const t = e.target;
  if (t.closest("[data-close]")) return closePanel();
  if (t.closest("[data-back]")) {
    if (panel.view === "item") return openPanel({ view: "site", id: itemById(panel.id)?.site_id, from: panel.from });
    return openPanel({ view: "group", key: panel.from });
  }
  const inList = t.closest("#groupList [data-site]");
  if (inList) return openPanel({ view: "site", id: Number(inList.dataset.site), from: panel.key });
  if (t.closest("[data-check]")) return checkSite(siteById(panel.id));
  const kind = t.closest("[data-kind]")?.dataset.kind;
  if (kind) {
    addKind = kind;
    for (const b of $("panel").querySelectorAll("[data-kind]")) b.setAttribute("aria-pressed", b.dataset.kind === kind);
    $("itemTitle").placeholder = kind === "problem" ? "What's wrong?" : "What to change?";
    $("itemTitle").setAttribute("aria-label", kind === "problem" ? "What's wrong" : "What to change");
    return $("itemTitle").focus();
  }
  if (t.closest("[data-delsite]")) return deleteSite(panel.id);
  if (t.closest("[data-delitem]")) return deleteItem(panel.id);
  const task = t.closest("[data-item]");
  if (!task) return;
  const id = Number(task.dataset.item);
  if (t.closest("[data-open]")) return openPanel({ view: "item", id, from: panel.from }, null);
  if (t.closest("[data-toggle]")) {
    const ticks = [...$("panel").querySelectorAll(".task [data-toggle]")].filter((b) => b.offsetParent);
    const at = ticks.indexOf(t.closest("[data-toggle]"));
    const it = itemById(id), done = it.status === "done";
    if (!(await updateItem(id, { status: done ? "open" : "done" }))) return;
    renderPanel(); render();
    if (!done) toast(`Done: ${it.title}`, async () => { if (await updateItem(id, { status: "open" })) { renderPanel(); render(); } });
    const after = [...$("panel").querySelectorAll(".task [data-toggle]")].filter((b) => b.offsetParent); // keep your place in the list
    (after[Math.min(at, after.length - 1)] || $("itemTitle"))?.focus();
  }
});
$("panel").addEventListener("input", (e) => { if (e.target.id === "findSite") filterGroupList(); });
$("panel").addEventListener("submit", (e) => {
  if (e.target.id === "newSite") return addSite(e);
  if (e.target.id === "addItem") return addItem(e);
});
$("panel").addEventListener("change", async (e) => {
  const t = e.target;
  if (t.id === "siteLead") {
    const lead = leads.find((r) => r.id === Number(t.value));
    if (lead && !$("siteName").value.trim()) $("siteName").value = lead.name;
    if (lead?.category && $("siteCat") && !$("siteCat").value.trim()) $("siteCat").value = lead.category; // the lead's Google category
    return;
  }
  if (t.dataset.sf && panel?.view === "site") {
    const f = t.dataset.sf, v = f === "url" ? normUrl(t.value) : t.value.trim() || null;
    const extra = f === "url" && "checked_at" in siteById(panel.id) ? { check_status: null, check_ok: null, check_ms: null, check_error: null, checked_at: null, failing_since: null } : {};
    if (f === "name" && !v) { t.value = siteById(panel.id).name; return; } // a site needs a name
    const id = panel.id;
    if (await updateSite(id, { [f]: v, ...extra })) {
      toast("Saved");
      if (f !== "notes" && panel?.view === "site" && panel.id === id) { // the title and address show elsewhere in the panel
        const title = $("panel").querySelector(".title");
        const s = siteById(id);
        title.innerHTML = safeUrl(s.url) ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)} ${OUT}</a>` : esc(s.name);
        if (f === "url") t.value = s.url || "";
      }
      render();
    }
    return;
  }
  if (t.dataset.if && panel?.view === "item") {
    const f = t.dataset.if, v = t.value.trim() || null;
    if (f === "title" && !v) { t.value = itemById(panel.id).title; return; }
    if (await updateItem(panel.id, { [f]: v })) {
      toast("Saved");
      render();
      if (f === "status" || f === "due") { const it = itemById(panel.id); $("panel").querySelector(".stamp").textContent = `Added ${shortDate(it.created_at)}${it.done_at ? ` · done ${shortDate(it.done_at)}` : ""}`; $("panel").querySelector("[data-if=due]").classList.toggle("late", isLate(it)); }
    }
  }
});

// A click anywhere on the page sends a thought through the sphere. Clicks on the sphere itself are its own:
// a website patch opens that site, empty space already fires a thought.
document.addEventListener("click", (e) => { if (!$("home").hidden && !e.target.closest("#core")) core?.pulse(); });

// What the board reports from other tabs
window.bus?.on((m) => {
  if ($("home").hidden) return;
  if (m.type === "moved") { reload(); core?.burst(m.stage); }
  if (m.type === "imported") { reload(); core?.pulse(); }
  if (m.type === "changed") reload();
  if (m.type === "error") { core?.flash(); toast("A change on the Leads board wasn't saved. Check the board."); }
});

start();
