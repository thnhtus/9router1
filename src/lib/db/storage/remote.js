import { supabaseGet, supabaseCount, supabaseInsert, supabasePatch, supabaseDelete, supabaseRpc, baseUrl, headers } from "../supabaseRest.js";
import { entityConfig } from "./entities.js";
import { toSnakeRow, fromSnakeRow } from "./mapping.js";
import { markBackendError, markBackendSuccess, physicalTable } from "./resolver.js";

function tableFor(entity) {
  return physicalTable(entity, "supabase");
}

export async function supaGet(entity, query = "") {
  try {
    const rows = await supabaseGet(tableFor(entity), query);
    markBackendSuccess(entity, "supabase");
    return Array.isArray(rows) ? rows.map(fromSnakeRow) : rows;
  } catch (err) {
    markBackendError(entity, "supabase", err);
    throw err;
  }
}

export async function supaCount(entity, filter = "") {
  try {
    const total = await supabaseCount(tableFor(entity), filter);
    markBackendSuccess(entity, "supabase");
    return total;
  } catch (err) {
    markBackendError(entity, "supabase", err);
    throw err;
  }
}

export async function supaUpsert(entity, rows, { onConflict, resolution = "merge-duplicates" } = {}) {
  try {
    const mapped = (Array.isArray(rows) ? rows : [rows]).map(toSnakeRow);
    const res = await supabaseInsert(tableFor(entity), mapped, { onConflict, resolution });
    markBackendSuccess(entity, "supabase");
    return res;
  } catch (err) {
    markBackendError(entity, "supabase", err);
    throw err;
  }
}

export async function supaPatch(entity, filter, patch) {
  try {
    const res = await supabasePatch(tableFor(entity), filter, toSnakeRow(patch));
    markBackendSuccess(entity, "supabase");
    return res;
  } catch (err) {
    markBackendError(entity, "supabase", err);
    throw err;
  }
}

export async function supaDelete(entity, filter) {
  try {
    const res = await supabaseDelete(tableFor(entity), filter);
    markBackendSuccess(entity, "supabase");
    return res;
  } catch (err) {
    markBackendError(entity, "supabase", err);
    throw err;
  }
}

export async function supaRpc(entity, fn, args = {}) {
  try {
    const res = await supabaseRpc(fn, args);
    markBackendSuccess(entity, "supabase");
    return res;
  } catch (err) {
    markBackendError(entity, "supabase", err);
    throw err;
  }
}

export async function supaGetWithCount(entity, query = "") {
  try {
    const res = await fetch(`${baseUrl()}/rest/v1/${tableFor(entity)}${query ? `?${query}` : ""}`, {
      headers: { ...headers(), Prefer: "count=exact" },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw Object.assign(new Error(`Supabase GET ${entity}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`), { status: res.status });
    const rows = await res.json();
    const total = Number(String(res.headers.get("content-range") || "").split("/").pop()) || 0;
    markBackendSuccess(entity, "supabase");
    return { rows: Array.isArray(rows) ? rows.map(fromSnakeRow) : rows, total };
  } catch (err) {
    markBackendError(entity, "supabase", err);
    throw err;
  }
}

export async function supaGetAll(entity, query = "", { pageSize = 1000, maxRows = 100000 } = {}) {
  const out = [];
  for (let offset = 0; offset < maxRows; offset += pageSize) {
    const q = `${query ? `${query}&` : ""}limit=${pageSize}&offset=${offset}`;
    const page = await supaGet(entity, q);
    if (!Array.isArray(page)) break;
    out.push(...page);
    if (page.length < pageSize) break;
  }
  return out;
}

export function supabaseTable(entity) {
  return tableFor(entity);
}

export function isEntityConfigPresent(entity) {
  return Boolean(entityConfig(entity));
}
