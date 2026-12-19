// The dashboard home: one card per area, and the Health sphere that sums them up.
//   Leads:    counts by stage; a stage with follow-ups due is an issue.
//   Websites: the client sites you look after, with the edits and problems on each. A site with an open
//             problem, something past its due date, or that isn't responding is an issue.
// Every issue turns its patch on the sphere red.
const STAGES = ["Not called", "No answer", "Interested", "Mockup sent", "Won"]; // same order and colours as the board
const ARCHIVED = "Not interested";
const KINDS = { problem: "Problem", edit: "Edit" };
const STATUS = { open: "Open", doing: "In progress", done: "Done" };
const CHECK_EVERY = 5 * 60 * 1000; // how often open dashboards check that each site responds

let db, core = null;
let leads = [], sites = [], items = [];
let sitesReady = true; // false until the website tables exist in Supabase
const checks = new Map(); // site id -> { state: "checking" | "up" | "down" | "unknown", at, why, prev }
let panel = null; // { view: "site", id } | { view: "item", id } | { view: "newsite" }
let addKind = "problem";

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
    fetchAll("leads", "id,name,outcome,follow_up"),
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
}

// Saves, then updates the page. Returns the saved row, or null after saying what went wrong.
async function save(query) {
  const { data, error } = await query;
  if (error) { showError(`Not saved: ${error.message}`); core?.flash(); return null; }
  showError("");
  return data;
}

// ---------- is each site up? The browser can only tell whether it answers at all, not what it answered.
async function checkSite(s) {
  const url = safeUrl(s.url);
  if (!url) { checks.delete(s.id); return; }
  const prev = checks.get(s.id)?.state;
  if (location.protocol === "https:" && url.startsWith("http:")) {
    checks.set(s.id, { state: "unknown", at: new Date(), why: "Can't check http:// addresses from this page" });
    return renderAfterCheck(s);
  }
  checks.set(s.id, { state: "checking", prev, at: checks.get(s.id)?.at });
  renderAfterCheck(s);
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 10000);
  let next;
  try {
    await fetch(url, { mode: "no-cors", cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", signal: ctl.signal });
    next = { state: "up", at: new Date() };
  } catch {
    next = { state: "down", at: new Date(), why: ctl.signal.aborted ? "No answer in 10 seconds" : "Couldn't connect" };
  } finally { clearTimeout(timer); }
  if (!siteById(s.id)) return; // deleted while checking
  checks.set(s.id, next);
  if (next.state === "down" && prev !== "down") core?.flash();
  renderAfterCheck(s);
}
function checkAll() { if (sitesReady) for (const s of sites) checkSite(s); }
setInterval(() => { if (!document.hidden && db && !$("home").hidden) checkAll(); }, CHECK_EVERY);

// ---------- what counts as an issue
function siteHealth(s) {
  const open = items.filter((i) => i.site_id === s.id && i.status !== "done");
  const problems = open.filter((i) => i.kind === "problem").length, edits = open.length - problems;
  const late = open.filter(isLate).length;
  const c = checks.get(s.id);
  const down = c?.state === "down" || (c?.state === "checking" && c.prev === "down"); // stays red while it re-checks
  const reasons = [down && "not responding", problems && plural(problems, "open problem"), late && `${plural(late, "item")} due`].filter(Boolean);
  return { problems, edits, late, down, reasons, alert: reasons.length > 0 };
}
const stateOf = (s) => (!safeUrl(s.url) ? "none" : checks.get(s.id)?.state || "checking");
const STATE_TEXT = { up: "Responding", down: "Not responding", unknown: "Not checked", checking: "Checking...", none: "No web address" };
function checkText(s) {
  const c = checks.get(s.id), st = stateOf(s);
  if (st === "checking") return c?.prev ? `${STATE_TEXT[c.prev]}, checking again...` : STATE_TEXT.checking;
  if (st === "none") return STATE_TEXT.none;
  return [STATE_TEXT[st], c.why, c.at && `checked ${timeOf(c.at)}`].filter(Boolean).join(" · ");
}
const dotFor = (s) => { const st = stateOf(s); const shown = st === "checking" ? checks.get(s.id)?.prev || st : st; return `<i class="state ${shown}" aria-hidden="true"></i>`; };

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
}

function renderHealth(per, siteRows) {
  const sections = [
    ...per.map((s) => ({ id: s.stage, alert: s.due > 0, label: s.due ? `${s.stage}: ${plural(s.due, "follow-up")} due` : `${s.stage}: ${plural(s.count, "lead")}` })),
    ...siteRows.map(({ s, h }) => ({ id: `site:${s.id}`, site: s.id, alert: h.alert, label: `${s.name}: ${h.alert ? h.reasons.join(", ") : "all good"}` })),
  ];
  core?.setSections(sections);
  const issues = sections.filter((s) => s.alert);
  $("healthState").textContent = issues.length ? plural(issues.length, "issue") : "All clear";
  $("healthState").classList.toggle("bad", issues.length > 0);
  $("core").setAttribute("aria-label", issues.length ? `Health: ${issues.map((s) => s.label).join("; ")}` : "Health: all clear");
  $("legend").innerHTML = per.map((s) => `<li><a href="leads/${s.due ? "#due" : ""}" class="${s.due ? "bad" : ""}" data-stage="${esc(s.stage)}"
      title="${s.due ? `${plural(s.due, "follow-up")} due` : plural(s.count, "lead")}"><i class="dot s${s.i}" aria-hidden="true"></i>${esc(s.stage)} <b>${s.due ? `${s.due} due` : s.count}</b></a></li>`).join("")
    + (siteRows.length ? `<li class="sep" aria-hidden="true"></li>` : "")
    + siteRows.map(({ s, h }) => `<li><button class="${h.alert ? "bad" : ""}" data-site="${s.id}" title="${esc(h.alert ? h.reasons.join(", ") : "All good")}">${dotFor(s)}${esc(s.name)}${h.alert ? ` <b>${esc(h.reasons[0])}</b>` : ""}</button></li>`).join("");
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
  const sel = panel && (panel.view === "site" ? panel.id : panel.view === "item" ? itemById(panel.id)?.site_id : null);
  $("sitesBody").innerHTML = `
    <p class="total"><strong>${sites.length}</strong> ${sites.length === 1 ? "site" : "sites"}</p>
    <p class="sitesum">${[problems && `<span class="bad">${plural(problems, "open problem")}</span>`, down && `<span class="bad">${down} not responding</span>`, edits && `${plural(edits, "edit")} to do`].filter(Boolean).join(" · ") || "Nothing open"}</p>
    <ul class="sitelist">${rows.map(({ s, h }) => `<li><button class="siterow ${h.alert ? "bad" : ""} ${sel === s.id ? "sel" : ""}" data-site="${s.id}">
        ${dotFor(s)}<span class="sname"><span>${esc(s.name)}</span><small>${esc(safeUrl(s.url) ? hostOf(s.url) : STATE_TEXT.none)}</small></span>
        <span class="scount">${[h.down && `<b>Not responding</b>`, h.problems && `<b>${plural(h.problems, "problem")}</b>`, h.edits && `<span>${plural(h.edits, "edit")}</span>`].filter(Boolean).join("") || `<span class="none">Nothing open</span>`}</span>
      </button></li>`).join("")}</ul>`;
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

function newSiteHTML() {
  const won = leads.filter((r) => r.outcome === "Won" && !sites.some((s) => s.lead_id === r.id)).sort((a, b) => a.name.localeCompare(b.name));
  return `<div class="phead"><h2>Add a site</h2><button class="icon" data-close aria-label="Close">${CLOSE_ICON}</button></div>
    <form id="newSite" class="fields">
      ${won.length ? `<label>From a won lead<select id="siteLead"><option value="">None</option>${won.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join("")}</select></label>` : ""}
      <label>Name<input id="siteName" required autocomplete="off"></label>
      <label>Web address<input id="siteUrl" inputmode="url" placeholder="example.com" autocomplete="off"></label>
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
  return `<div class="phead"><span class="where">${dotFor(s)}<span>${esc(checkText(s))}</span></span>
      <span class="pbtns">${safeUrl(s.url) ? `<button class="plain" data-check>Check now</button>` : ""}<button class="icon" data-close aria-label="Close">${CLOSE_ICON}</button></span></div>
    <h2 class="title">${safeUrl(s.url) ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)} ${OUT}</a>` : esc(s.name)}</h2>
    ${safeUrl(s.url) ? `<p class="host">${esc(hostOf(s.url))}</p>` : ""}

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
  const row = await save(db.from("sites").insert({ name: $("siteName").value.trim(), url: normUrl($("siteUrl").value), lead_id: lead ? Number(lead) : null }).select().single());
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
  core?.burst(`site:${row.site_id}`);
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
  if (urlChanged) { checks.delete(id); checkSite(s); }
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
function reload() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(async () => {
    try { await loadAll(); render(); } catch (e) { showError(`Couldn't load: ${e.message}`); }
  }, 250);
}

// ---------- session (shared with the board: sign in on one page and the other knows)
function showLogin() {
  closePanel(); hideToast();
  leads = []; sites = []; items = []; checks.clear();
  $("actions").hidden = $("home").hidden = true;
  $("login").hidden = false;
}

async function showHome() {
  $("login").hidden = true;
  $("actions").hidden = $("home").hidden = false;
  if (!core) core = createCore($("core"), {
    onSelect(section) { // a red stage opens the overdue follow-ups; a site opens its panel
      if (section.site) openPanel({ view: "site", id: section.site });
      else if (section.alert) location.href = "leads/#due";
    },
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
  if ($("menu").open) { $("menu").open = false; $("menu").querySelector("summary").focus(); } else closePanel();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden || $("home").hidden) return;
  reload();
  if ([...checks.values()].some((c) => c.at && Date.now() - c.at > CHECK_EVERY)) checkAll();
});

$("addSite").addEventListener("click", (e) => openPanel({ view: "newsite" }, e.currentTarget));
$("home").addEventListener("click", (e) => {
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
  if (t.closest("[data-back]")) return openPanel({ view: "site", id: itemById(panel.id)?.site_id });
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
  if (t.closest("[data-open]")) return openPanel({ view: "item", id }, null);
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
$("panel").addEventListener("submit", (e) => {
  if (e.target.id === "newSite") return addSite(e);
  if (e.target.id === "addItem") return addItem(e);
});
$("panel").addEventListener("change", async (e) => {
  const t = e.target;
  if (t.id === "siteLead") {
    const lead = leads.find((r) => r.id === Number(t.value));
    if (lead && !$("siteName").value.trim()) $("siteName").value = lead.name;
    return;
  }
  if (t.dataset.sf && panel?.view === "site") {
    const f = t.dataset.sf, v = f === "url" ? normUrl(t.value) : t.value.trim() || null;
    if (f === "name" && !v) { t.value = siteById(panel.id).name; return; } // a site needs a name
    const id = panel.id;
    if (await updateSite(id, { [f]: v })) {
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

// What the board reports from other tabs
window.bus?.on((m) => {
  if ($("home").hidden) return;
  if (m.type === "moved") { reload(); core?.burst(m.stage); }
  if (m.type === "imported") { reload(); core?.pulse(); }
  if (m.type === "changed") reload();
  if (m.type === "error") { core?.flash(); toast("A change on the Leads board wasn't saved. Check the board."); }
});

start();
