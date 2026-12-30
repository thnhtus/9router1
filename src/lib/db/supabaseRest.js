// Reusable Supabase REST client (PostgREST) used by heavy/append-only repos
// to offload data from SQLite. Fail-open: callers must handle errors.
//
// Env:
//   JEV_SUPABASE_URL / MEMORY_SUPABASE_URL
//   JEV_SUPABASE_SECRET_KEY / MEMORY_SUPABASE_SECRET_KEY
//
// Pattern mirrors agentMemoriesRepo.js but generic (table name passed in).

export function supabaseEnabled() {
  const url = process.env.JEV_SUPABASE_URL || process.env.MEMORY_SUPABASE_URL || "";
  const key = process.env.JEV_SUPABASE_SECRET_KEY || process.env.MEMORY_SUPABASE_SECRET_KEY || "";
  return Boolean(url && key);
}

function envUrl() { return (process.env.JEV_SUPABASE_URL || process.env.MEMORY_SUPABASE_URL || "").replace(/\/$/, ""); }
function envKey() { return process.env.JEV_SUPABASE_SECRET_KEY || process.env.MEMORY_SUPABASE_SECRET_KEY || ""; }

export function baseUrl() {
  return envUrl();
}

export function headers(extra = {}) {
  const key = envKey();
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    ...extra,
  };
}

const TIMEOUT_MS = Math.max(5000, Number(process.env.SUPABASE_REST_TIMEOUT_MS || 30000));

async function doFetch(path, init = {}) {
  const url = `${baseUrl()}${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal, headers: { ...headers(), ...(init.headers || {}) } });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

// GET rows: supabaseGet("agent_memories", "select=*&limit=10")
export async function supabaseGet(table, query = "") {
  if (!supabaseEnabled()) return null;
  const qs = query ? `?${query}` : "";
  const res = await doFetch(`/rest/v1/${table}${qs}`, { method: "GET" });
  if (!res.ok) throw new Error(`Supabase GET ${table}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

// INSERT rows (array). onConflict for upsert.
export async function supabaseInsert(table, rows, { onConflict, resolution = "merge-duplicates" } = {}) {
  if (!supabaseEnabled()) return null;
  if (!Array.isArray(rows) || rows.length === 0) return null;
  let path = `/rest/v1/${table}`;
  if (onConflict) path += `?on_conflict=${onConflict}`;
  const prefer = onConflict ? `resolution=${resolution},return=minimal` : "return=minimal";
  const res = await doFetch(path, {
    method: "POST",
    headers: { Prefer: prefer },
    body: JSON.stringify(rows),
  });
  if (!res.ok) throw new Error(`Supabase INSERT ${table}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  return true;
}

// Call a Postgres function over PostgREST: supabaseRpc("fn", { p_a: 1 })
export async function supabaseRpc(fn, args = {}) {
  if (!supabaseEnabled()) return null;
  const res = await doFetch(`/rest/v1/rpc/${fn}`, {
    method: "POST",
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`Supabase RPC ${fn}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

// PATCH rows by filter (e.g. filter="id=eq.xxx")
export async function supabasePatch(table, filter, patch) {
  if (!supabaseEnabled()) return null;
  const res = await doFetch(`/rest/v1/${table}?${filter}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error(`Supabase PATCH ${table}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  return true;
}

// DELETE rows by filter
export async function supabaseDelete(table, filter) {
  if (!supabaseEnabled()) return null;
  const res = await doFetch(`/rest/v1/${table}?${filter}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
  if (!res.ok) throw new Error(`Supabase DELETE ${table}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  return true;
}

// HEAD exact row count by filter (0 response body bytes)
export async function supabaseCount(table, filter = "") {
  if (!supabaseEnabled()) return null;
  const qs = filter ? `?${filter}` : "";
  const res = await doFetch(`/rest/v1/${table}${qs}`, {
    method: "HEAD",
    headers: { Prefer: "count=exact" },
  });
  if (!res.ok) throw new Error(`Supabase COUNT ${table}: HTTP ${res.status}`);
  const range = String(res.headers.get("content-range") || "");
  const totalPart = range.split("/").pop();
  const n = Number(totalPart);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

const supabaseRest = { supabaseEnabled, baseUrl, headers, supabaseGet, supabaseCount, supabaseInsert, supabaseRpc, supabasePatch, supabaseDelete };
export default supabaseRest;
