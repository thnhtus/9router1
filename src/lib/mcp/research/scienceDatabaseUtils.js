// Shared validation, normalization, timeout, and formatting utilities for
// 9Router's Feynman research MCP tools (MIT License, Companion-Inc/feynman).

import { redactSecretsInText } from "../secretStore.js";

export const SCIENCE_DB_SCHEMA = "9router.research.scienceDatabaseSearch.v1";
export const SCIENCE_DB_USER_AGENT =
  "9router-research-mcp/1.0 (adapted from Companion-Inc/feynman; https://github.com/Companion-Inc/feynman)";
export const REQUEST_TIMEOUT_MS = 15_000;
export const DEFAULT_LIMIT = 5;
export const MAX_LIMIT = 20;

export const formatText = (value) =>
  typeof value === "string" ? value : JSON.stringify(value, null, 2);

export const recordValue = (value) =>
  value && typeof value === "object" && !Array.isArray(value) ? value : {};

export const arrayValue = (value) => (Array.isArray(value) ? value : []);

export const listValue = (value) =>
  value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];

export const stringValue = (value) =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

export const scalarString = (value) =>
  typeof value === "string" && value.trim()
    ? value.trim()
    : typeof value === "number" && Number.isFinite(value)
      ? String(value)
      : undefined;

export const numberValue = (value) => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return undefined;
};

export const booleanValue = (value) =>
  value === undefined
    ? undefined
    : /^(true|1|yes)$/i.test(value)
      ? true
      : /^(false|0|no)$/i.test(value)
        ? false
        : undefined;

export const safeLimit = (value, fallback = DEFAULT_LIMIT, max = MAX_LIMIT) =>
  !Number.isFinite(value) || value === undefined
    ? fallback
    : Math.max(1, Math.min(Math.floor(value), max));

export function cleanQuery(
  query,
  message = "Science database search requires a non-empty query."
) {
  const clean = typeof query === "string" ? query.trim() : "";
  if (!clean) throw new Error(message);
  return clean;
}

export const doiUrl = (doi) => (doi ? `https://doi.org/${doi}` : undefined);

const DOI_QUERY_RE = /^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)?(10\.\d{4,9}\/\S+)$/i;

// Accepts a DOI as copied from links and prose: percent-encoded in a doi.org URL or ending a sentence.
export function parseDoiQuery(query) {
  const trimmed = String(query || "").trim();
  const normalized = /^https?:/i.test(trimmed)
    ? (() => {
        try {
          return decodeURIComponent(trimmed);
        } catch {
          return trimmed.replace(/%[0-9a-f]{2}/gi, (code) =>
            String.fromCharCode(parseInt(code.slice(1), 16))
          );
        }
      })()
    : trimmed;
  const doi = DOI_QUERY_RE.exec(normalized)?.[1]?.replace(/[.,;]+$/, "");
  return doi && /^10\.\d{4,9}\/\S+$/.test(doi) ? doi : undefined;
}

export const prune = (record) =>
  Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));

export function truncateText(value, limit, ellipsis = "...") {
  if (!value) return undefined;
  const clean = String(value).replace(/\s+/g, " ").trim();
  return clean.length > limit ? `${clean.slice(0, limit).trimEnd()}${ellipsis}` : clean;
}

export function parseKeyValueQuery(query) {
  const flags = {};
  const textParts = [];
  for (const part of String(query || "").match(/(?:[^\s"]+|"[^"]*")+/g) ?? []) {
    const match = part.match(/^([a-z_]+)=(.+)$/i);
    if (match?.[1] && match[2] !== undefined) {
      flags[match[1].toLowerCase()] = match[2].replace(/^"|"$/g, "");
    } else {
      textParts.push(part);
    }
  }
  return { flags, text: textParts.join(" ").replace(/^"|"$/g, "").trim() };
}

export function parseRetryAfterMs(header) {
  const trimmed = header?.trim();
  if (!trimmed) return undefined;
  const seconds = Number(trimmed);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function withTimeout(timeoutMs, run) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timeout);
  }
}

export function getResearchSecret(key, ctx) {
  const fromCtx = ctx?.secrets?.env?.[key];
  if (typeof fromCtx === "string" && fromCtx.trim()) return fromCtx.trim();
  const fromEnv = process.env[key];
  return typeof fromEnv === "string" && fromEnv.trim() ? fromEnv.trim() : undefined;
}

export function collectResearchRedactions(ctx) {
  const vals = [];
  const env = ctx?.secrets?.env;
  if (env && typeof env === "object") {
    for (const v of Object.values(env)) {
      if (typeof v === "string" && v.trim()) vals.push(v.trim());
    }
  }
  for (const k of [
    "OPENALEX_API_KEY",
    "SEMANTIC_SCHOLAR_API_KEY",
    "NCBI_API_KEY",
    "HF_TOKEN",
    "HUGGINGFACE_HUB_TOKEN",
    "ALPHAXIV_TOKEN",
    "ALPHAXIV_API_KEY",
  ]) {
    const v = process.env[k];
    if (typeof v === "string" && v.trim()) vals.push(v.trim());
  }
  return vals;
}

export function redactResearchError(err, ctx) {
  const raw = err instanceof Error ? err.message : String(err || "Unknown error");
  return redactSecretsInText(raw, ctx?.secrets, collectResearchRedactions(ctx));
}
