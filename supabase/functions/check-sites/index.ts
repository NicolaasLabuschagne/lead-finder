// check-sites: visits each client site and records what it answered (status code, time, or why it failed).
//
// Two ways in:
//   - The schedule (pg_cron, every 5 minutes) sends the CHECK_SECRET and every site is checked.
//   - Nerve's "Check now" sends the signed-in user's token and only that user's sites are checked
//     (or just one, when the body has { "site_id": 12 }).
//
// Deploy with "Verify JWT" turned OFF: this function checks the caller itself, so the schedule can call it.
// Needs one secret, CHECK_SECRET. SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
// No imports, so it can be pasted into the dashboard editor as one file.

const TIMEOUT_MS = 10_000;
const AT_ONCE = 6; // sites checked at the same time
const UA = "Mozilla/5.0 (compatible; NerveSiteCheck/1.0; +status check for the site owner)";

type Site = { id: number; user_id: string; url: string | null; check_ok: boolean | null; failing_since: string | null };
type Result = { check_status: number | null; check_ok: boolean; check_ms: number | null; check_error: string | null };
type Env = { url: string; key: string; secret: string; allowPrivate?: boolean };

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

// Addresses inside a private network are never fetched, so a site's address can't be used to poke at servers it shouldn't.
function isPrivateHost(host: string) {
  host = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  const v4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  return host === "::1" || host === "::" || /^f[cd]/.test(host) || host.startsWith("fe80");
}

// Plain-English reasons for the failures people actually see
function reason(e: unknown) {
  // deno-lint-ignore no-explicit-any
  const c = (e as any)?.cause; // some runtimes keep the real reason one level down
  const msg = [String((e as Error)?.message || e), c?.code, c?.message].filter(Boolean).join(" ");
  if ((e as Error)?.name === "TimeoutError" || /timed? ?out|aborted/i.test(msg)) return `No answer in ${TIMEOUT_MS / 1000} seconds`;
  if (/dns|name not resolved|getaddrinfo|ENOTFOUND|lookup/i.test(msg)) return "Address not found (DNS)";
  if (/certificate|tls|ssl|handshake/i.test(msg)) return "Security certificate problem (SSL)";
  if (/refused|ECONNREFUSED/i.test(msg)) return "Connection refused";
  if (/redirect/i.test(msg)) return "Too many redirects";
  return String((e as Error)?.message || e).slice(0, 160);
}

async function visit(address: string, allowPrivate = false): Promise<Result> {
  let url: URL;
  try { url = new URL(address); } catch { return { check_status: null, check_ok: false, check_ms: null, check_error: "Not a valid web address" }; }
  if (!/^https?:$/.test(url.protocol)) return { check_status: null, check_ok: false, check_ms: null, check_error: "Only http and https addresses can be checked" };
  if (!allowPrivate && isPrivateHost(url.hostname)) return { check_status: null, check_ok: false, check_ms: null, check_error: "Private network addresses aren't checked" };
  const start = performance.now();
  try {
    const res = await fetch(url, { redirect: "follow", headers: { "User-Agent": UA, Accept: "text/html,*/*" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    await res.body?.cancel(); // only the status matters
    const ms = Math.round(performance.now() - start);
    const ok = res.status < 400;
    return { check_status: res.status, check_ok: ok, check_ms: ms, check_error: ok ? null : `${res.status} ${res.statusText}`.trim() };
  } catch (e) {
    return { check_status: null, check_ok: false, check_ms: null, check_error: reason(e) };
  }
}

// One retry after a short pause, so a single dropped request doesn't turn a site red
async function check(address: string, allowPrivate = false) {
  const first = await visit(address, allowPrivate);
  if (first.check_ok || /valid|Only http|Private/.test(first.check_error || "")) return first;
  await new Promise((r) => setTimeout(r, 2000));
  return visit(address, allowPrivate);
}

async function rest(env: Env, path: string, init: RequestInit = {}) {
  const res = await fetch(`${env.url}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: env.key, Authorization: `Bearer ${env.key}`, "Content-Type": "application/json", ...(init.headers || {}) },
  });
  if (!res.ok) throw new Error(`database ${res.status}: ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

async function userFrom(env: Env, token: string): Promise<string | null> {
  const res = await fetch(`${env.url}/auth/v1/user`, { headers: { apikey: env.key, Authorization: `Bearer ${token}` } });
  if (!res.ok) return null;
  return (await res.json())?.id ?? null;
}

export async function handle(req: Request, env: Env): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);

  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  let owner: string | null = null; // null = every site (the schedule)
  if (env.secret && token === env.secret) owner = null;
  else {
    owner = token ? await userFrom(env, token) : null;
    if (!owner) return json({ error: "Not signed in" }, 401);
  }

  let body: { site_id?: number } = {};
  try { body = await req.json(); } catch { /* no body is fine */ }

  const filters = ["select=id,user_id,url,check_ok,failing_since", "url=not.is.null", "order=id"];
  if (owner) filters.push(`user_id=eq.${owner}`);
  if (body.site_id) filters.push(`id=eq.${Number(body.site_id)}`);
  const sites: Site[] = await rest(env, `sites?${filters.join("&")}`);

  const out: (Result & { id: number; checked_at: string; failing_since: string | null })[] = [];
  const queue = [...sites];
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      const r = await check(s.url!, env.allowPrivate);
      const now = new Date().toISOString();
      // keep the time it first failed, so you can see how long it has been down
      const failing_since = r.check_ok ? null : s.check_ok === false && s.failing_since ? s.failing_since : now;
      const row = { ...r, checked_at: now, failing_since };
      await rest(env, `sites?id=eq.${s.id}`, { method: "PATCH", body: JSON.stringify(row), headers: { Prefer: "return=minimal" } });
      out.push({ id: s.id, ...row });
    }
  }));
  out.sort((a, b) => a.id - b.id);
  return json({ checked: out.length, failing: out.filter((r) => !r.check_ok).length, results: out });
}

// deno-lint-ignore no-explicit-any
const D = (globalThis as any).Deno;
if (D?.serve) {
  D.serve((req: Request) => handle(req, {
    url: D.env.get("SUPABASE_URL"),
    key: D.env.get("SUPABASE_SERVICE_ROLE_KEY"),
    secret: D.env.get("CHECK_SECRET") || "",
  }).catch((e) => json({ error: String(e?.message || e) }, 500)));
}
