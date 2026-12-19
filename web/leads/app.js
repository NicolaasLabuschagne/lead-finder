const STATUS_LABEL = { NO_WEBSITE: "No website", SOCIAL_ONLY: "Social only", BROKEN: "Broken", OUTDATED: "Outdated", OK: "OK" };
const STATUSES = Object.keys(STATUS_LABEL);

// The workflow. "Not called" is stored as an empty outcome.
const ACTIVE = ["Not called", "No answer", "Interested", "Mockup sent", "Won"];
const ARCHIVED = "Not interested";
const STAGES = [...ACTIVE, ARCHIVED];
const CALL_STAGES = new Set(["No answer", "Interested", ARCHIVED]); // moving here means you just rang them
// Outcomes from before the board existed (e.g. "Call back") have no stage: they stay stored as they are
// and are listed for review until someone picks a stage.
const stageOf = (r) => (!r.outcome ? "Not called" : STAGES.includes(r.outcome) ? r.outcome : null);

const CSV_COLS = ["status", "score", "name", "category", "phone", "address", "website", "copyright_year", "issues", "rating", "reviews", "maps_url", "query"];
const TRACK_COLS = ["outcome", "follow_up", "last_called", "notes", "website_ready"];
const NUMERIC = new Set(["score", "rating", "reviews"]);

// key, label, first direction
const SORTS = [
  ["reviews", "Reviews", -1], ["rating", "Rating", -1], ["name", "Business", 1],
  ["follow_up", "Follow up", 1], ["last_called", "Last called", -1], ["created_at", "Date added", -1],
  ["category", "Category", 1], ["address", "Address", 1], ["status", "Current site", 1], ["website", "Web address", 1],
  ["issues", "Site issues", 1], ["phone", "Phone", 1], ["website_ready", "New site", -1], ["notes", "Notes", 1],
];

let db;
let leads = [];
let busy = false;
let sort = { key: "reviews", dir: -1 }; // the raw count, not the lead score (which rounds reviews and adds points for site status)
let dueOnly = location.hash === "#due"; // the dashboard links here to show overdue follow-ups
let panel = null; // { view: "lead", id, back } or { view: "legacy", q }
const openEmpty = new Set(); // empty columns someone has expanded
let archiveOpen = false;
try { archiveOpen = localStorage.getItem("leads.archiveOpen") === "1"; } catch { /* storage blocked */ }
const statusOn = new Set();

const $ = (id) => document.getElementById(id);
const byId = (id) => leads.find((l) => l.id === Number(id));
const today = () => new Date().toLocaleDateString("en-CA"); // local YYYY-MM-DD
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? u : "");
const normUrl = (u) => { u = (u || "").trim(); return !u ? null : /^https?:\/\//i.test(u) ? u : `https://${u}`; };

// The cid in a Maps link identifies the business; the rest of the link can change between searches.
function leadKey(r) {
  const cid = (r.maps_url || "").match(/[?&]cid=(\d+)/);
  return cid ? `cid:${cid[1]}` : r.maps_url || `${r.name}|${r.phone || ""}`;
}

// ---------- database
async function fetchLeads() {
  const all = [];
  let last = 0;
  for (;;) { // Supabase caps each response (1,000 rows by default), so page until empty
    const { data, error } = await db.from("leads").select("*").gt("id", last).order("id").limit(1000);
    if (error) throw error;
    if (!data.length) return all;
    all.push(...data);
    last = data[data.length - 1].id;
  }
}

async function upsert(rows) {
  for (let i = 0; i < rows.length; i += 500) {
    // Only the columns sent are overwritten, so call notes survive a re-import.
    const { error } = await db.from("leads").upsert(rows.slice(i, i + 500), { onConflict: "user_id,lead_key" });
    if (error) throw error;
  }
}

// Shows the change at once, then saves. Saves for one lead run in order, so a quick Undo can't be overtaken.
const saving = new Map();
function saveFields(id, changes) {
  const lead = byId(id);
  const before = Object.fromEntries(Object.keys(changes).map((k) => [k, lead[k]]));
  Object.assign(lead, changes);
  const job = (saving.get(id) || Promise.resolve()).then(async () => {
    let error;
    try { ({ error } = await db.from("leads").update(changes).eq("id", id).select("id").single()); } catch (e) { error = e; }
    if (!error) return true;
    const now = byId(id);
    if (now) for (const k in changes) if (now[k] === changes[k]) now[k] = before[k];
    renderBoard();
    renderPanel();
    hideToast();
    showError(`Not saved: ${error.message}`);
    window.bus?.send("error", { message: error.message });
    return false;
  });
  saving.set(id, job);
  return job;
}

function moveLead(id, stage) {
  const lead = byId(id), from = stageOf(lead);
  if (from === stage) return;
  const changes = { outcome: stage === "Not called" ? null : stage };
  if (from && from !== ARCHIVED && CALL_STAGES.has(stage)) changes.last_called = today();
  if (!from) changes.notes = [lead.notes, `Previously: ${lead.outcome}`].filter(Boolean).join("\n"); // keep the old outcome on record
  const before = Object.fromEntries(Object.keys(changes).map((k) => [k, lead[k] ?? null]));
  showError("");
  saveFields(id, changes);
  window.bus?.send("moved", { stage });
  renderBoard();
  renderPanel();
  toast(stage === ARCHIVED ? `${lead.name} moved to Not interested` : `${lead.name} moved to ${stage}`, () => {
    if (!byId(id)) return;
    saveFields(id, before);
    window.bus?.send("changed");
    renderBoard();
    renderPanel();
  });
}

// ---------- CSV
function parseCSV(text) {
  text = text.replace(/^\uFEFF/, "");
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = (rows.shift() || []).map((h) => h.trim());
  return {
    head,
    rows: rows.filter((r) => r.some((v) => v !== "")).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""]))),
  };
}

function toDbValue(col, raw) {
  const v = (raw ?? "").trim();
  if (col === "website_ready") return v.toLowerCase() === "true";
  if (v === "") return null;
  if (NUMERIC.has(col)) {
    const n = Number(v);
    return Number.isFinite(n) ? (col === "rating" ? n : Math.round(n)) : null;
  }
  return v;
}

async function importFiles(files) {
  files = files.filter((f) => f.name.toLowerCase().endsWith(".csv"));
  if (!files.length || busy) return;
  setBusy(true);
  showError("");
  let added = 0, updated = 0, skipped = 0;
  const failed = [];
  try {
    for (const f of files) {
      try {
        const { head, rows } = parseCSV(await f.text());
        if (!head.includes("name") || !head.includes("maps_url")) throw new Error("this doesn't look like a lead-finder CSV (no name / maps_url columns)");
        const cols = CSV_COLS.filter((c) => head.includes(c));
        const trackCols = TRACK_COLS.filter((c) => head.includes(c));
        const existing = new Map((await fetchLeads()).map((l) => [l.lead_key, l]));

        const plain = new Map(), withNotes = new Map(); // keyed, so repeats within a file collapse
        for (const r of rows) {
          if (!r.name.trim()) { skipped++; continue; }
          const key = leadKey(r);
          const rec = { lead_key: key, ...Object.fromEntries(cols.map((c) => [c, toDbValue(c, r[c])])) };
          plain.delete(key); withNotes.delete(key);
          // Notes in an exported CSV are restored, but never replace notes already in the database
          const old = existing.get(key);
          const restore = trackCols.some((c) => toDbValue(c, r[c])) && !(old && TRACK_COLS.some((c) => old[c]));
          if (restore) withNotes.set(key, { ...rec, ...Object.fromEntries(trackCols.map((c) => [c, toDbValue(c, r[c])])) });
          else plain.set(key, rec);
        }
        await upsert([...plain.values()]);
        await upsert([...withNotes.values()]);
        for (const k of [...plain.keys(), ...withNotes.keys()]) existing.has(k) ? updated++ : added++;
      } catch (e) {
        failed.push(`${f.name}: ${e.message}`);
      }
    }
    leads = await fetchLeads();
    render();
    if (failed.length) showError(`Import failed. ${failed.join(" / ")}`);
    if (failed.length < files.length) window.bus?.send("imported", { added, updated });
    if (failed.length < files.length) toast(`${added} added, ${updated} updated${skipped ? `, ${skipped} skipped (no name)` : ""}`);
  } catch (e) {
    showError(`Couldn't reload leads: ${e.message}`);
  } finally {
    setBusy(false);
  }
}

const csvCell = (v) => { const s = String(v ?? ""); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
function exportCSV(rows, name) {
  const cols = [...CSV_COLS, ...TRACK_COLS];
  const lines = [cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))];
  const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- filtering & sorting
const isDue = (r) => !!r.follow_up && r.follow_up <= today() && !["Won", ARCHIVED, "Do not call"].includes(r.outcome);
const matches = (r, text) => {
  const hay = [r.name, r.category, r.phone, r.address, r.website, r.new_site_url, r.issues, r.query, r.notes].join(" ").toLowerCase();
  return text.toLowerCase().split(/\s+/).every((t) => hay.includes(t));
};
const isFiltering = () => !!($("q").value.trim() || $("cat").value || $("readyFilter").value || statusOn.size || dueOnly);

function sorted(list) {
  const { key, dir } = sort;
  return list.sort((a, b) => {
    const x = a[key] ?? "", y = b[key] ?? "";
    if (x === "" || y === "") return (x === "") - (y === ""); // blanks last, either direction
    return (typeof x === "string" ? x.localeCompare(y) : x - y) * dir;
  });
}

// Every lead the toolbar lets through, in order
function filtered() {
  const q = $("q").value.trim(), cat = $("cat").value, ready = $("readyFilter").value;
  return sorted(leads.filter((r) =>
    (!statusOn.size || statusOn.has(r.status)) &&
    (!cat || r.category === cat) &&
    (!ready || (ready === "yes") === !!r.website_ready) &&
    (!dueOnly || isDue(r)) &&
    (!q || matches(r, q))));
}

// ---------- shared pieces
function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } }
const link = (url, text, cls = "") => (safeUrl(url)
  ? `<a class="${cls}" href="${esc(url)}" target="_blank" rel="noopener" draggable="false">${esc(text)}</a>`
  : `<span class="${cls}">${esc(text)}</span>`);
const telLink = (r, cls) => {
  const tel = (r.phone || "").replace(/[^\d+]/g, "");
  return tel ? `<a class="${cls}" href="tel:${esc(tel)}" draggable="false">${esc(r.phone)}</a>` : `<span class="${cls} none">No phone</span>`;
};
const dot = (stage) => `<i class="dot s${STAGES.indexOf(stage)}" aria-hidden="true"></i>`;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const shortDate = (d) => new Date(d).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
const CHEVRON = `<svg class="chev" width="6" height="10" viewBox="0 0 6 10" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M5 1 1 5l4 4"/></svg>`;
const CLOSE_ICON = `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m1 1 10 10M11 1 1 11"/></svg>`;

// ---------- board
// "Broken ↗" links to the site; with no site it's plain text. Once you've built them one, "New site ↗" links to that.
function siteHTML(r) {
  if (safeUrl(r.new_site_url)) return `<a class="site new" href="${esc(r.new_site_url)}" title="${esc(hostOf(r.new_site_url))}" target="_blank" rel="noopener" draggable="false">New site<svg width="7" height="7" viewBox="0 0 7 7" fill="none" stroke="currentColor" aria-hidden="true"><path d="M1 6 6 1M2 1h4v4"/></svg></a>`;
  const label = esc(STATUS_LABEL[r.status] || r.status);
  if (!safeUrl(r.website)) return `<span class="site">${label}</span>`;
  return `<a class="site" href="${esc(r.website)}" title="${esc(hostOf(r.website))}" target="_blank" rel="noopener" draggable="false">${label}<svg width="7" height="7" viewBox="0 0 7 7" fill="none" stroke="currentColor" aria-hidden="true"><path d="M1 6 6 1M2 1h4v4"/></svg></a>`;
}

function cardHTML(r) {
  const due = isDue(r);
  const reviews = r.rating || r.reviews
    ? `<span class="reviews" title="${esc(plural(r.reviews ?? 0, "review"))}">${r.rating ? `${Number(r.rating).toFixed(1)} ★ ` : ""}<span>${esc(r.reviews ?? 0)}</span></span>` : "";
  return `<article class="card ${due ? "due" : ""} ${panel?.view === "lead" && panel.id === r.id ? "sel" : ""}" data-id="${r.id}" tabindex="0" aria-label="${esc(r.name)}${due ? ", follow-up due" : ""}">
    <div class="top">${link(r.maps_url, r.name, "name")}${reviews}</div>
    <div class="cat">${esc(r.category)}</div>
    <div class="contact">${telLink(r, "phone")}${siteHTML(r)}</div>
  </article>`;
}

function buildBoard() {
  $("board").innerHTML = STAGES.map((s, i) => `<section class="col" data-stage="${s}" aria-labelledby="col${i}">
      <h2 id="col${i}"></h2><div class="list" id="list${i}"></div></section>`).join("");
}

// Not interested folds away when you choose; other columns fold away only while they're empty.
function toggleColumn(stage) {
  if (stage === ARCHIVED) {
    archiveOpen = !archiveOpen;
    try { localStorage.setItem("leads.archiveOpen", archiveOpen ? "1" : "0"); } catch { /* storage blocked */ }
  } else if (!openEmpty.delete(stage)) openEmpty.add(stage);
  renderBoard();
  colEl(stage).scrollIntoView({ block: "nearest", inline: "nearest" });
}
const colEl = (stage) => $("board").querySelector(`.col[data-stage="${stage}"]`);
const cardEl = (id) => $("board").querySelector(`.card[data-id="${id}"]`);

// Only the cards are replaced, so each column keeps its scroll position.
function renderBoard() {
  const shown = filtered(), filtering = isFiltering();
  const focused = document.activeElement?.classList.contains("card") ? document.activeElement.dataset.id : null;
  for (const col of $("board").children) {
    const stage = col.dataset.stage, head = col.querySelector("h2"), list = col.querySelector(".list");
    const rows = shown.filter((r) => stageOf(r) === stage);
    const empty = !leads.some((r) => stageOf(r) === stage); // truly empty, not just filtered out
    if (!empty) openEmpty.delete(stage);
    const foldable = stage === ARCHIVED || empty;
    const folded = stage === ARCHIVED ? !archiveOpen : empty && !openEmpty.has(stage);
    col.classList.toggle("folded", folded);
    const label = `${dot(stage)}<span>${stage}</span> <b>${rows.length}</b>`;
    const refocus = head.contains(document.activeElement);
    head.innerHTML = foldable
      ? `<button data-fold aria-expanded="${!folded}" aria-controls="${list.id}" title="${folded ? "Expand" : "Collapse"} ${stage}">${label}${folded ? "" : CHEVRON}</button>` : label;
    if (refocus) head.querySelector("button")?.focus({ preventScroll: true });
    list.innerHTML = folded ? "" : rows.map(cardHTML).join("") || `<p class="nothing">${filtering && !empty ? "No matches" : "No leads"}</p>`;
  }
  if (focused) cardEl(focused)?.focus({ preventScroll: true });

  renderStatuses();
  $("clearFilters").hidden = !filtering;

  const due = leads.filter((r) => stageOf(r) && isDue(r)).length;
  $("dueBtn").hidden = !due && !dueOnly;
  $("dueBtn").textContent = `${plural(due, "follow-up")} due`;
  $("dueBtn").setAttribute("aria-pressed", dueOnly);

  const old = leads.filter((r) => !stageOf(r)), one = old.length === 1;
  $("legacy").hidden = !old.length;
  $("legacy").innerHTML = old.length ? `${plural(old.length, "lead")} with an older outcome (${esc([...new Set(old.map((r) => r.outcome))].sort().join(", "))}) ${one ? "isn't" : "aren't"} on the board yet. <button id="openLegacy">Choose ${one ? "a stage" : "stages"}</button>` : "";
}

function renderStatuses() {
  const count = (s) => leads.filter((r) => r.status === s && stageOf(r) !== ARCHIVED).length;
  $("statuses").innerHTML = STATUSES.filter((s) => statusOn.has(s) || leads.some((r) => r.status === s))
    .map((s) => `<button class="chip" aria-pressed="${statusOn.has(s)}" data-s="${s}">${STATUS_LABEL[s]} <b>${count(s)}</b></button>`).join("");
}

function renderToolbar() {
  const cur = $("cat").value;
  const cats = [...new Set(leads.map((r) => r.category).filter(Boolean))].sort();
  $("cat").innerHTML = `<option value="">All categories</option>` + cats.map((c) => `<option ${c === cur ? "selected" : ""}>${esc(c)}</option>`).join("");
  $("sortBy").innerHTML = SORTS.map(([k, l]) => `<option value="${k}" ${k === sort.key ? "selected" : ""}>Sort: ${l}</option>`).join("");
  $("sortDir").textContent = sort.dir > 0 ? "↑" : "↓";
  $("sortDir").setAttribute("aria-label", `Sorted ${sort.dir > 0 ? "ascending" : "descending"}. Reverse order`);
}

function render() {
  const has = leads.length > 0;
  $("drop").hidden = has; $("app").hidden = !has;
  $("q").hidden = !has;
  $("importBtn").classList.toggle("primary", !has); // only the main action while there's nothing on the board
  $("exportView").disabled = $("exportAll").disabled = !has;
  $("sub").textContent = "";
  if (!has) return closePanel();
  renderToolbar();
  renderBoard();
  renderPanel();
}

// ---------- side panel
let opener = null; // where focus returns when the panel closes
function openPanel(next, from) {
  if (from) opener = from;
  panel = next;
  renderPanel();
  markSelected();
  $("panel").scrollTop = 0;
  $("panel").inert = false;
  document.body.classList.add("panel-open");
  $("panel").focus({ preventScroll: true });
}

function closePanel() {
  if (!panel) return;
  if ($("panel").contains(document.activeElement)) document.activeElement.blur(); // commits a half-typed note
  const lastId = panel.id;
  panel = null;
  $("panel").inert = true;
  document.body.classList.remove("panel-open");
  markSelected();
  const stage = byId(lastId) && stageOf(byId(lastId));
  const back = (lastId && cardEl(lastId)) || (opener?.isConnected ? opener : stage && colEl(stage).querySelector("[data-fold]")); // its column may be folded
  back?.focus({ preventScroll: true });
}

function markSelected() {
  for (const c of $("board").querySelectorAll(".card.sel")) c.classList.remove("sel");
  if (panel?.view === "lead") cardEl(panel.id)?.classList.add("sel");
}

const LEGACY_TITLE = "Older outcomes";

function renderPanel() {
  if (!panel) return;
  if (panel.view === "lead") {
    const r = byId(panel.id);
    if (!r) return closePanel();
    $("panel").setAttribute("aria-label", r.name);
    $("panel").innerHTML = detailHTML(r);
    return;
  }
  $("panel").setAttribute("aria-label", LEGACY_TITLE);
  $("panel").innerHTML = `<div class="phead"><h2>${LEGACY_TITLE}</h2><button class="icon" data-close aria-label="Close">${CLOSE_ICON}</button></div>
    <p class="hint">These outcomes aren't stages on the board. Nothing has been changed. Pick a stage for each lead and its old outcome is added to the notes.</p>
    <input type="search" id="panelQ" aria-label="Search this list" placeholder="Search" value="${esc(panel.q)}">
    <div id="panelList"></div>`;
  renderPanelList();
}

function renderPanelList() {
  const q = (panel.q || "").trim();
  const all = leads.filter((r) => !stageOf(r));
  const rows = all.filter((r) => !q || matches(r, q)).sort((a, b) => a.name.localeCompare(b.name));
  $("panelList").innerHTML = rows.map((r) => `<div class="item" data-open="${r.id}">
      <div><button class="name">${esc(r.name)}</button><div class="cat">${esc([r.outcome, r.category].filter(Boolean).join(" · "))}</div></div>
      <select data-move="${r.id}" aria-label="Move ${esc(r.name)} to"><option value="">Move to</option>${STAGES.map((s) => `<option>${s}</option>`).join("")}</select>
    </div>`).join("") || `<p class="nothing">${all.length ? "No matches" : "All sorted"}</p>`;
}

function detailHTML(r) {
  const stage = stageOf(r);
  const row = (label, html) => (html ? `<dt>${label}</dt><dd>${html}</dd>` : "");
  const where = panel.back
    ? `<button class="back" data-back>← ${LEGACY_TITLE}</button>`
    : `<span class="where">${stage ? dot(stage) + stage : esc(r.outcome)}</span>`;
  return `<div class="phead">${where}<button class="icon" data-close aria-label="Close">${CLOSE_ICON}</button></div>
    <h2 class="title">${link(r.maps_url, r.name)}</h2>
    <p class="cat">${esc(r.category)}</p>
    ${telLink(r, "call")}

    <h3 id="stageLabel">Outcome</h3>
    ${stage ? "" : `<p class="hint">Currently “${esc(r.outcome)}”, an older outcome. Choosing a stage adds it to the notes.</p>`}
    <div class="stages" role="group" aria-labelledby="stageLabel">${STAGES.map((s) => `<button data-to="${s}" aria-pressed="${s === stage}">${dot(s)}${s}</button>`).join("")}</div>

    <div class="pair">
      <label>Follow up<input type="date" data-f="follow_up" value="${esc(r.follow_up)}" class="${isDue(r) ? "due" : ""}"></label>
      <label>Last called<input type="date" data-f="last_called" value="${esc(r.last_called)}"></label>
    </div>
    <label class="check"><input type="checkbox" data-f="website_ready" ${r.website_ready ? "checked" : ""}> New site is ready</label>
    ${"new_site_url" in r ? `<label class="notes">New site link<input data-f="new_site_url" value="${esc(r.new_site_url)}" inputmode="url" placeholder="Paste the address, e.g. example.com" autocomplete="off"></label>
    <p class="hint">Adds it to Websites in Nerve, with this lead's name and category, and starts checking it.</p>` : ""}
    <label class="notes">Notes<textarea data-f="notes" rows="4" placeholder="Add a note">${esc(r.notes)}</textarea></label>

    <h3>Details</h3>
    <dl>
      ${row("Current site", `${esc(STATUS_LABEL[r.status] || r.status)}${r.website ? `<br>${link(r.website, r.website.replace(/^https?:\/\//, "").replace(/\/$/, ""))}` : ""}`)}
      ${row("Issues", r.status === "NO_WEBSITE" ? "" : esc(r.issues))}
      ${row("Copyright", r.copyright_year === "dynamic" ? "Updates automatically" : esc(r.copyright_year))}
      ${row("Address", esc((r.address || "").replace(/, USA$/, "")))}
      ${row("Reviews", r.rating || r.reviews ? `${r.rating ? `${Number(r.rating).toFixed(1)} ★, ` : ""}${plural(r.reviews ?? 0, "review")}` : "")}
      ${row("Score", esc(r.score))}
      ${row("Found by", r.query ? `“${esc(r.query)}”` : "")}
      ${row("Added", r.created_at ? esc(shortDate(r.created_at)) : "")}
    </dl>`;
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
  toastTimer = setTimeout(hideToast, undo ? 8000 : 3000);
}
function hideToast() { $("toast").classList.remove("show"); undo = null; }
function showError(msg) { $("msg").textContent = msg; $("msg").hidden = !msg; }
function setBusy(on) {
  busy = on;
  $("importBtn").classList.toggle("busy", on);
  $("importBtn").firstChild.textContent = on ? "Importing..." : "Import CSV";
}

// ---------- session
function showLogin() {
  closePanel();
  hideToast();
  leads = [];
  statusOn.clear(); dueOnly = location.hash === "#due";
  $("q").value = $("cat").value = $("readyFilter").value = "";
  $("panel").innerHTML = "";
  buildBoard();
  $("sub").textContent = "";
  $("actions").hidden = $("drop").hidden = $("app").hidden = true;
  $("login").hidden = false;
}

async function showLeads() {
  $("login").hidden = true;
  $("sub").textContent = "Loading...";
  try {
    leads = await fetchLeads();
    render();
  } catch (e) {
    $("sub").textContent = "";
    showError(`Couldn't load leads: ${e.message}`);
  }
  $("actions").hidden = false;
}

async function start() {
  const { url, key } = window.SUPABASE_CONFIG || {};
  if (!url || !key) return showError("Not connected yet: add your Supabase URL and publishable key to shared/config.js.");
  if (key.startsWith("sb_secret_")) return showError("config.js contains the secret key. Use the publishable key, and rotate the secret one if this page was ever online.");
  db = supabase.createClient(url, key);
  db.auth.onAuthStateChange((event) => { if (event === "SIGNED_OUT") showLogin(); });
  const { data } = await db.auth.getSession();
  data.session ? showLeads() : showLogin();
}

$("login").addEventListener("submit", async (e) => {
  e.preventDefault();
  showError("");
  const btn = e.target.querySelector("button");
  btn.disabled = true;
  const { error } = await db.auth.signInWithPassword({ email: $("email").value, password: $("password").value });
  btn.disabled = false;
  if (error) return showError(error.message);
  $("password").value = "";
  showLeads();
});

// ---------- header events
$("signOut").addEventListener("click", () => db.auth.signOut({ scope: "local" }));
$("exportView").addEventListener("click", () => exportCSV(filtered().filter((r) => stageOf(r) !== ARCHIVED), `leads-view-${today()}.csv`));
$("exportAll").addEventListener("click", () => exportCSV(leads, `leads-tracked-${today()}.csv`));
$("menu").addEventListener("click", (e) => { if (e.target.closest("div button")) $("menu").open = false; });
document.addEventListener("pointerdown", (e) => { if (!$("menu").contains(e.target)) $("menu").open = false; });
$("toast").querySelector("button").addEventListener("click", () => { const fn = undo; hideToast(); fn?.(); });

$("file").addEventListener("change", (e) => { importFiles([...e.target.files]); e.target.value = ""; });
["dragover", "dragenter"].forEach((ev) => document.addEventListener(ev, (e) => { e.preventDefault(); document.body.classList.add("file-over"); }));
["dragleave", "drop"].forEach((ev) => document.addEventListener(ev, (e) => { e.preventDefault(); document.body.classList.remove("file-over"); }));
document.addEventListener("drop", (e) => { if (!$("actions").hidden) importFiles([...e.dataTransfer.files]); });

// ---------- toolbar events
let qTimer;
$("q").addEventListener("input", () => { clearTimeout(qTimer); qTimer = setTimeout(renderBoard, 150); });
["cat", "readyFilter"].forEach((id) => $(id).addEventListener("change", renderBoard));
$("statuses").addEventListener("click", (e) => {
  const s = e.target.closest("button")?.dataset.s; if (!s) return;
  statusOn.has(s) ? statusOn.delete(s) : statusOn.add(s);
  renderBoard();
  $("statuses").querySelector(`[data-s="${s}"]`)?.focus();
});
$("dueBtn").addEventListener("click", () => { dueOnly = !dueOnly; renderBoard(); });
$("clearFilters").addEventListener("click", () => {
  $("q").value = $("cat").value = $("readyFilter").value = "";
  statusOn.clear(); dueOnly = false;
  renderToolbar(); renderBoard();
});
$("sortBy").addEventListener("change", (e) => {
  sort = { key: e.target.value, dir: SORTS.find(([k]) => k === e.target.value)[2] };
  renderToolbar(); renderBoard();
});
$("sortDir").addEventListener("click", () => { sort.dir = -sort.dir; renderToolbar(); renderBoard(); });
$("legacy").addEventListener("click", (e) => { if (e.target.id === "openLegacy") openPanel({ view: "legacy" }, e.target); });

// ---------- board events
$("board").addEventListener("click", (e) => {
  if (e.target.closest("a")) return; // the name, phone and site links do their own thing
  if (e.target.closest("[data-fold]")) return toggleColumn(e.target.closest(".col").dataset.stage);
  const card = e.target.closest(".card");
  if (!card) return closePanel();
  const id = Number(card.dataset.id);
  panel?.view === "lead" && panel.id === id ? closePanel() : openPanel({ view: "lead", id }, card);
});
$("board").addEventListener("keydown", (e) => {
  if (!e.target.classList.contains("card") || (e.key !== "Enter" && e.key !== " ")) return;
  e.preventDefault();
  openPanel({ view: "lead", id: Number(e.target.dataset.id) }, e.target);
});
enableCardDrag({
  board: $("board"),
  onDrop(id, stage, from) {
    moveLead(Number(id), stage);
    const card = cardEl(id);
    if (!card) return;
    card.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const to = card.getBoundingClientRect(); // glide from where it was let go to its sorted place
    card.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, { transform: "none" }], { duration: 180, easing: "cubic-bezier(.2, 0, .2, 1)" });
  },
});

// ---------- panel events
$("panel").addEventListener("click", (e) => {
  if (e.target.closest("[data-close]")) return closePanel();
  if (e.target.closest("[data-back]")) return openPanel({ view: panel.back, q: panel.q });
  const to = e.target.closest("[data-to]")?.dataset.to;
  if (to) {
    moveLead(panel.id, to);
    return $("panel").querySelector(`[data-to="${to}"]`)?.focus();
  }
  const item = e.target.closest("[data-open]");
  if (item && !e.target.closest("select")) openPanel({ view: "lead", id: Number(item.dataset.open), back: panel.view, q: panel.q });
});
$("panel").addEventListener("input", (e) => { if (e.target.id === "panelQ") { panel.q = e.target.value; renderPanelList(); } });
$("panel").addEventListener("change", (e) => {
  if (e.target.dataset.move) { if (e.target.value) moveLead(Number(e.target.dataset.move), e.target.value); return; }
  const f = e.target.dataset.f; if (!f || !panel) return;
  const id = panel.id;
  showError("");
  if (f === "new_site_url") e.target.value = normUrl(e.target.value) || "";
  saveFields(id, { [f]: f === "website_ready" ? e.target.checked : e.target.value || null }).then((ok) => { if (!ok) return; window.bus?.send("changed"); if (!undo) toast("Saved"); });
  if (f === "follow_up") e.target.classList.toggle("due", isDue(byId(id)));
  if (f !== "notes") renderBoard(); // a note saves as you click elsewhere; redrawing then would swallow that click
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if ($("menu").open) { $("menu").open = false; $("menu").querySelector("summary").focus(); } else closePanel();
});

buildBoard();
start();
