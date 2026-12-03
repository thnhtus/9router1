// Delegated (per-client) upstream credentials.
//
// Some MCP servers — Microsoft mailbox-settings, Teams, Graph-backed servers — only accept a
// user-delegated token: client-credential flows are rejected, and the token must be re-minted
// per call. 9Router therefore never stores these tokens. A client sends one per request in
// `x-9r-upstream-auth`; the hub keeps it in memory only (session-scoped or a short-lived
// ephemeral upstream connection) and forwards it to the servers that explicitly opted in.

import crypto from "node:crypto";

export const DELEGATED_AUTH_REQUEST_HEADER = "x-9r-upstream-auth";

const MIN_CREDENTIAL_LEN = 8;
const MAX_CREDENTIAL_LEN = 8192;
const HEADER_RE = /^[A-Za-z0-9-]{1,64}$/;
const SCHEME_RE = /^[A-Za-z]{1,32}$/;

export const DELEGATED_AUTH_DEFAULTS = Object.freeze({
  enabled: false,
  header: "Authorization",
  scheme: "Bearer",
});

/** Normalize `server.options.delegatedAuth`. Unknown/invalid values fall back to "off". */
export function normalizeDelegatedAuth(options) {
  const raw = options?.delegatedAuth;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...DELEGATED_AUTH_DEFAULTS };

  const header = typeof raw.header === "string" && HEADER_RE.test(raw.header.trim())
    ? raw.header.trim()
    : DELEGATED_AUTH_DEFAULTS.header;
  const scheme = typeof raw.scheme === "string" && SCHEME_RE.test(raw.scheme.trim())
    ? raw.scheme.trim()
    : DELEGATED_AUTH_DEFAULTS.scheme;

  return { enabled: raw.enabled === true, header, scheme };
}

function stripScheme(value, cfg) {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const prefixed = `${cfg.scheme} `;
  if (trimmed.toLowerCase().startsWith(prefixed.toLowerCase())) {
    return trimmed.slice(prefixed.length).trim();
  }
  // Unknown scheme prefix ("DPoP", "Bearer" for a custom header) — keep the token part only.
  const space = trimmed.indexOf(" ");
  if (space > 0 && SCHEME_RE.test(trimmed.slice(0, space))) {
    return trimmed.slice(space + 1).trim();
  }
  return trimmed;
}

/**
 * Read a delegated credential from an incoming request.
 * Returns { token, hash, preview } or null. `preview` is safe for logs (last 4 chars only).
 */
export function readDelegatedCredential(headers, options = null) {
  if (options && !normalizeDelegatedAuth(options).enabled) return null;
  const cfg = normalizeDelegatedAuth(options);

  const raw = typeof headers?.get === "function"
    ? headers.get(DELEGATED_AUTH_REQUEST_HEADER)
    : headers?.[DELEGATED_AUTH_REQUEST_HEADER];
  if (typeof raw !== "string") return null;

  const token = stripScheme(raw, cfg);
  if (token.length < MIN_CREDENTIAL_LEN || token.length > MAX_CREDENTIAL_LEN) return null;
  if (/\s/.test(token)) return null;

  return {
    token,
    hash: crypto.createHash("sha256").update(token).digest("hex").slice(0, 16),
    preview: `…${token.slice(-4)}`,
  };
}

/** Stable cache key so one token never shares an upstream connection with another. */
export function credentialCacheKey(serverId, credential) {
  return `${serverId}#${credential?.hash || "none"}`;
}

/**
 * Clone a server record with the delegated token injected into its upstream headers.
 * Returns null when the server has not opted in, so a client token can never leak sideways.
 */
export function applyDelegatedCredential(serverRecord, credential) {
  if (!serverRecord || !credential?.token) return null;
  const cfg = normalizeDelegatedAuth(serverRecord.options);
  if (!cfg.enabled) return null;

  const secrets = serverRecord.secrets && typeof serverRecord.secrets === "object"
    ? serverRecord.secrets
    : { env: {}, headers: {} };

  return {
    ...serverRecord,
    secrets: {
      env: secrets.env || {},
      headers: { ...(secrets.headers || {}), [cfg.header]: `${cfg.scheme} ${credential.token}` },
    },
  };
}

/** Values that must never appear in logs, tool output, or sandbox results. */
export function delegatedRedactionValues(credential) {
  if (!credential?.token) return [];
  const out = [credential.token];
  out.push(`Bearer ${credential.token}`, `DPoP ${credential.token}`, `Basic ${credential.token}`);
  return out;
}
