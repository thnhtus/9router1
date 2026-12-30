import crypto from "node:crypto";

const camelToSnakeRe = /[A-Z]/g;
export function camelToSnake(key) {
  return String(key).replace(camelToSnakeRe, (m) => `_${m.toLowerCase()}`);
}

export function snakeToCamel(key) {
  return String(key).replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
}

export function toSnakeRow(row = {}) {
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (v === undefined) continue;
    out[camelToSnake(k)] = v;
  }
  return out;
}

export function fromSnakeRow(row = {}) {
  if (!row || typeof row !== "object") return row;
  const out = {};
  for (const [k, v] of Object.entries(row)) out[snakeToCamel(k)] = v;
  return out;
}

export function parseJsonField(v, fallback) {
  if (v == null) return fallback;
  if (typeof v === "object") return v;
  if (typeof v !== "string") return v;
  try { return JSON.parse(v); } catch { return fallback; }
}

export function stringifyJsonField(v) {
  if (v == null) return null;
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}

/** Deterministic idempotency key for usage rows (matches legacy duplicate check semantics). */
export function usageDedupeKey(entry = {}, promptTokens = 0, completionTokens = 0) {
  const tuple = [
    entry.timestamp ?? "",
    entry.provider ?? "",
    entry.model ?? "",
    entry.connectionId ?? "",
    entry.apiKey ?? "",
    Number(promptTokens) || 0,
    Number(completionTokens) || 0,
  ].join("|");
  return crypto.createHash("sha256").update(tuple).digest("hex").slice(0, 40);
}

export function clampLimit(n, def = 100, max = 1000) {
  return Math.min(Math.max(Number(n) || def, 1), max);
}

export function retentionCutoffIso(days) {
  return new Date(Date.now() - Number(days) * 86400000).toISOString();
}
