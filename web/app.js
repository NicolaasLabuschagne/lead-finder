const STATUS_LABEL = { NO_WEBSITE: "No website", SOCIAL_ONLY: "Social only", BROKEN: "Broken", OUTDATED: "Outdated", OK: "OK" };
const STATUSES = Object.keys(STATUS_LABEL);
const OUTCOMES = ["", "No answer", "Left voicemail", "Call back", "Interested", "Mockup sent", "Won", "Not interested", "Do not call"];
const CLOSED = new Set(["Won", "Not interested", "Do not call"]);

const CSV_COLS = ["status", "score", "name", "category", "phone", "address", "website", "copyright_year", "issues", "rating", "reviews", "maps_url", "query"];
const TRACK_COLS = ["outcome", "follow_up", "last_called", "notes", "website_ready"];
const NUMERIC = new Set(["score", "rating", "reviews"]);

const COLUMNS = [
  { key: "score", label: "Score", num: true },
  { key: "name", label: "Business" },
  { key: "phone", label: "Phone" },
  { key: "address", label: "Address" },
  { key: "status", label: "Current site" },
  { key: "reviews", label: "Reviews", num: true },
  { key: "website_ready", label: "New site" },
  { key: "outcome", label: "Outcome" },
  { key: "follow_up", label: "Follow up" },
  { key: "notes", label: "Notes" },
];
// Sortable, but shown inside another column
const SORTS = [...COLUMNS, { key: "website", label: "Web address" }, { key: "issues", label: "Site issues" }];
const firstDir = (key) => (COLUMNS.find((c) => c.key === key)?.num || key === "website_ready" ? -1 : 1);

let db;
let leads = [];
let busy = false;
let sort = { key: "score", dir: -1 };
const statusOn = new Set();

const $ = (id) => document.getElementById(id);
const today = () => new Date().toLocaleDateString("en-CA"); // local YYYY-MM-DD
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? u : "");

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

async function saveFields(lead, changes) {
  const before = Object.fromEntries(Object.keys(changes).map((k) => [k, lead[k]]));
  Object.assign(lead, changes);
  const { error } = await db.from("leads").update(changes).eq("id", lead.id).select("id").single();
  if (!error) return toast("Saved");
  for (const k in changes) if (lead[k] === changes[k]) lead[k] = before[k];
  renderRows();
  showError(`Not saved: ${error.message}`);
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
const isDue = (r) => r.follow_up && r.follow_up <= today() && !CLOSED.has(r.outcome);

function filtered() {
  const terms = $("q").value.toLowerCase().split(/\s+/).filter(Boolean);
  const cat = $("cat").value, of = $("outcomeFilter").value, ready = $("readyFilter").value, hide = $("hideClosed").checked;
  const out = leads.filter((r) => {
    if (statusOn.size && !statusOn.has(r.status)) return false;
    if (cat && r.category !== cat) return false;
    if (ready && (ready === "yes") !== !!r.website_ready) return false;
    if (hide && CLOSED.has(r.outcome)) return false;
    if (of === "__none" && r.outcome) return false;
    if (of === "__due" && !isDue(r)) return false;
    if (of && !of.startsWith("__") && r.outcome !== of) return false;
    if (!terms.length) return true;
    const hay = [r.name, r.category, r.phone, r.address, r.website, r.issues, r.query, r.notes].join(" ").toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
  const num = COLUMNS.find((c) => c.key === sort.key)?.num;
  return out.sort((a, b) => {
    const x = a[sort.key], y = b[sort.key];
    return (num ? (x || 0) - (y || 0) : String(x ?? "").localeCompare(String(y ?? ""))) * sort.dir;
  });
}

// ---------- rendering
function renderChips() {
  const chip = (s, label, n, on) => `<button class="chip ${on ? "on" : ""}" aria-pressed="${on}" data-s="${s}">${label} <b>${n}</b></button>`;
  $("chips").innerHTML = chip("", "All", leads.length, !statusOn.size) +
    STATUSES.map((s) => [s, leads.filter((r) => r.status === s).length]).filter(([, n]) => n)
      .map(([s, n]) => chip(s, STATUS_LABEL[s], n, statusOn.has(s))).join("");
}

function renderHead() {
  $("headRow").innerHTML = COLUMNS.map((c) => {
    const on = sort.key === c.key;
    return `<th class="w-${c.key} ${c.num ? "num" : ""}" ${on ? `aria-sort="${sort.dir > 0 ? "ascending" : "descending"}"` : ""}><button data-k="${c.key}">${c.label}${on ? (sort.dir > 0 ? " ↑" : " ↓") : ""}</button></th>`;
  }).join("");
  $("sortBy").innerHTML = SORTS.map((c) => `<option value="${c.key}" ${c.key === sort.key ? "selected" : ""}>Sort: ${c.label}</option>`).join("");
}

function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } }
const link = (url, text) => (safeUrl(url) ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>` : esc(text));
const rowClass = (r) => `${isDue(r) ? "due" : ""} ${CLOSED.has(r.outcome) ? "closed" : ""}`;

// "12 Main St, Raleigh, NC 27603, USA" -> street on one line, town on the next
function addressLines(a) {
  const parts = (a || "").replace(/, USA$/, "").split(", ");
  if (parts.length < 3) return `<div>${esc(parts.join(", "))}</div>`;
  return `<div class="street">${esc(parts.slice(0, -2).join(", "))}</div><div class="city">${esc(parts.slice(-2).join(", "))}</div>`;
}

function renderCount(shown) {
  const due = leads.filter(isDue).length;
  $("count").innerHTML = `${due ? `<b>${due} due</b> · ` : ""}${shown === leads.length ? `${shown} leads` : `${shown} of ${leads.length}`}`;
}

function renderRows() {
  const rows = filtered();
  renderCount(rows.length);
  if (!rows.length) { $("rows").innerHTML = `<tr class="none"><td colspan="${COLUMNS.length}" class="empty">No leads match these filters.</td></tr>`; return; }
  $("rows").innerHTML = rows.map((r) => {
    const tel = (r.phone || "").replace(/[^\d+]/g, "");
    const issues = r.status === "NO_WEBSITE" && r.issues === "no website on Google" ? "" : r.issues; // the label already says it
    return `<tr data-id="${r.id}" class="${rowClass(r)}">
      <td class="num c-score"><span class="score">${esc(r.score)}</span></td>
      <td class="c-name"><div class="name">${link(r.maps_url, r.name)}</div><div class="sub cat" title="${esc(r.category)}">${esc(r.category)}</div></td>
      <td class="c-phone">${tel ? `<a class="phone" href="tel:${esc(tel)}">${esc(r.phone)}</a>` : `<span class="sub">No phone</span>`}</td>
      <td class="sub c-address">${addressLines(r.address)}</td>
      <td class="c-status"><div class="site"><span>${esc(STATUS_LABEL[r.status] || r.status)}</span>${r.website ? link(r.website, hostOf(r.website)) : ""}</div>
          ${issues ? `<div class="sub">${esc(issues)}</div>` : ""}</td>
      <td class="num c-reviews"><span class="n">${esc(r.reviews)}</span>${r.rating ? `<div class="sub">${esc(Number(r.rating).toFixed(1))} ★</div>` : ""}</td>
      <td class="ctl c-website_ready"><button class="ready ${r.website_ready ? "on" : ""}" data-ready aria-pressed="${!!r.website_ready}" aria-label="New site ready" title="Is the website you're building for them ready?">${r.website_ready ? "Ready" : "Not ready"}</button></td>
      <td class="ctl c-outcome"><select data-f="outcome" aria-label="Outcome" class="${r.outcome ? "" : "unset"}">${OUTCOMES.map((o) => `<option ${o === (r.outcome || "") ? "selected" : ""} value="${esc(o)}">${o || "Not called"}</option>`).join("")}</select>
          ${r.last_called ? `<div class="sub">Called ${esc(new Date(r.last_called + "T00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" }))}</div>` : ""}</td>
      <td class="ctl fu c-follow_up"><input type="date" data-f="follow_up" aria-label="Follow up" class="${r.follow_up ? "" : "unset"}" value="${esc(r.follow_up)}"></td>
      <td class="ctl c-notes"><input type="text" data-f="notes" aria-label="Notes" title="${esc(r.notes)}" value="${esc(r.notes)}" placeholder="Add a note"></td>
    </tr>`;
  }).join("");
}

// Re-drawing the table drops keyboard focus; put it back on the same control.
function rerenderKeepingFocus(id, selector) {
  renderRows();
  $("rows").querySelector(`tr[data-id="${id}"] ${selector}`)?.focus();
}

function renderFilters() {
  const cats = [...new Set(leads.map((r) => r.category).filter(Boolean))].sort();
  const cur = $("cat").value, curO = $("outcomeFilter").value;
  $("cat").innerHTML = `<option value="">All categories</option>` + cats.map((c) => `<option ${c === cur ? "selected" : ""}>${esc(c)}</option>`).join("");
  const opts = [["", "All outcomes"], ["__none", "Not called yet"], ["__due", "Follow-ups due"], ...OUTCOMES.filter(Boolean).map((o) => [o, o])];
  $("outcomeFilter").innerHTML = opts.map(([v, l]) => `<option value="${esc(v)}" ${v === curO ? "selected" : ""}>${esc(l)}</option>`).join("");
}

function render() {
  const has = leads.length > 0;
  $("drop").hidden = has; $("app").hidden = !has;
  $("exportView").disabled = $("exportAll").disabled = !has;
  $("sub").textContent = "";
  if (has) { renderFilters(); renderChips(); renderHead(); renderRows(); }
}

let toastTimer;
function toast(msg) { const t = $("toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("show"), 3000); }
function showError(msg) { $("msg").textContent = msg; $("msg").hidden = !msg; }
function setBusy(on) {
  busy = on;
  $("importBtn").classList.toggle("busy", on);
  $("importBtn").firstChild.textContent = on ? "Importing..." : "Import CSV";
}

// ---------- session
function showLogin() {
  leads = [];
  $("rows").innerHTML = "";
  $("sub").textContent = "";
  $("actions").hidden = $("drop").hidden = $("app").hidden = true;
  $("login").hidden = false;
}

async function showLeads() {
  $("login").hidden = true;
  $("actions").hidden = false;
  $("sub").textContent = "Loading...";
  try {
    leads = await fetchLeads();
    render();
  } catch (e) {
    $("sub").textContent = "";
    showError(`Couldn't load leads: ${e.message}`);
  }
}

async function start() {
  const { url, key } = window.SUPABASE_CONFIG || {};
  if (!url || !key) return showError("Not connected yet: add your Supabase URL and publishable key to config.js.");
  if (key.startsWith("sb_secret_")) return showError("config.js contains the secret key. Use the publishable key, and rotate the secret one if this page was ever online.");
  db = supabase.createClient(url, key);
  db.auth.onAuthStateChange((event) => { if (event === "SIGNED_OUT") showLogin(); });
  const { data } = await db.auth.getSession();
  data.session ? showLeads() : showLogin();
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
  showLeads();
});
$("signOut").addEventListener("click", () => db.auth.signOut({ scope: "local" }));

$("file").addEventListener("change", (e) => { importFiles([...e.target.files]); e.target.value = ""; });
["dragover", "dragenter"].forEach((ev) => document.addEventListener(ev, (e) => { e.preventDefault(); document.body.classList.add("dragging"); }));
["dragleave", "drop"].forEach((ev) => document.addEventListener(ev, (e) => { e.preventDefault(); document.body.classList.remove("dragging"); }));
document.addEventListener("drop", (e) => { if (!$("actions").hidden) importFiles([...e.dataTransfer.files]); });

$("chips").addEventListener("click", (e) => {
  const c = e.target.closest(".chip"); if (!c) return;
  if (!c.dataset.s) statusOn.clear();
  else statusOn.has(c.dataset.s) ? statusOn.delete(c.dataset.s) : statusOn.add(c.dataset.s);
  renderChips(); renderRows();
});
$("headRow").addEventListener("click", (e) => {
  const k = e.target.closest("button")?.dataset.k; if (!k) return;
  sort = sort.key === k ? { key: k, dir: -sort.dir } : { key: k, dir: firstDir(k) };
  renderHead(); renderRows();
  $("headRow").querySelector(`[data-k="${k}"]`).focus();
});
$("sortBy").addEventListener("change", (e) => {
  sort = { key: e.target.value, dir: firstDir(e.target.value) };
  renderHead(); renderRows();
});
let qTimer;
$("q").addEventListener("input", () => { clearTimeout(qTimer); qTimer = setTimeout(renderRows, 150); });
["cat", "outcomeFilter", "readyFilter", "hideClosed"].forEach((id) => $(id).addEventListener("change", renderRows));

$("rows").addEventListener("change", (e) => {
  const f = e.target.dataset.f; if (!f) return;
  const lead = leads.find((l) => l.id === Number(e.target.closest("tr").dataset.id));
  const changes = { [f]: e.target.value || null };
  if (f === "outcome" && e.target.value) changes.last_called = today();
  saveFields(lead, changes);
  if (f === "outcome") rerenderKeepingFocus(lead.id, "[data-f=outcome]");
  if (f === "follow_up") { // update in place: a redraw would interrupt typing the date
    e.target.closest("tr").className = rowClass(lead);
    e.target.classList.toggle("unset", !e.target.value);
    renderCount($("rows").children.length);
  }
});

$("rows").addEventListener("click", (e) => {
  if (!e.target.closest("[data-ready]")) return;
  const lead = leads.find((l) => l.id === Number(e.target.closest("tr").dataset.id));
  saveFields(lead, { website_ready: !lead.website_ready });
  rerenderKeepingFocus(lead.id, "[data-ready]");
});

$("exportView").addEventListener("click", () => exportCSV(filtered(), `leads-view-${today()}.csv`));
$("exportAll").addEventListener("click", () => exportCSV(leads, `leads-tracked-${today()}.csv`));

start();
