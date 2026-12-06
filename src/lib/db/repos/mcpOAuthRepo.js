// Encrypted OAuth 2.1 credentials & single-use PKCE state repository for MCP Hub servers.

import crypto from "node:crypto";
import { getAdapter } from "../driver.js";
import {
  decryptJsonBlob,
  encryptJsonBlob,
  maskSecretValue,
} from "@/lib/mcp/secretStore.js";

const TOKENS_TABLE = "mcpOAuthTokens";
const STATES_TABLE = "mcpOAuthStates";
const DEFAULT_STATE_TTL_MS = 10 * 60 * 1000;
const MIN_REDACT_LEN = 8;

const nowIso = () => new Date().toISOString();

function normalizeManualClient(raw) {
  if (!raw || typeof raw !== "object") return null;
  const clientId = typeof raw.clientId === "string" ? raw.clientId.trim() : "";
  const clientSecret = typeof raw.clientSecret === "string" && raw.clientSecret.trim()
    ? raw.clientSecret.trim()
    : undefined;
  const scopes = typeof raw.scopes === "string" ? raw.scopes.trim() : "";
  if (!clientId && !clientSecret && !scopes) return null;
  return {
    ...(clientId ? { clientId } : {}),
    ...(clientSecret ? { clientSecret } : {}),
    ...(scopes ? { scopes } : {}),
  };
}

export function maskOAuthMeta(row, authMode = "none") {
  const creds = row?.credentialsEncrypted ? decryptJsonBlob(row.credentialsEncrypted) : null;
  const tokens = creds?.tokens && typeof creds.tokens === "object" ? creds.tokens : null;
  const clientInfo = creds?.clientInfo && typeof creds.clientInfo === "object" ? creds.clientInfo : null;
  const manual = creds?.manualClient && typeof creds.manualClient === "object" ? creds.manualClient : null;

  const activeClientId = manual?.clientId || clientInfo?.client_id || "";
  const hasClientSecret = Boolean(manual?.clientSecret || clientInfo?.client_secret);

  return {
    mode: authMode,
    status: row?.status || "unauthenticated",
    hasTokens: Boolean(tokens?.access_token),
    hasRefreshToken: Boolean(tokens?.refresh_token),
    hasClientSecret,
    hasManualClient: Boolean(manual?.clientId),
    clientIdPreview: activeClientId ? maskSecretValue(activeClientId) : null,
    manualClient: manual
      ? {
          clientId: manual.clientId || "",
          hasClientSecret: Boolean(manual.clientSecret),
          clientSecretPreview: manual.clientSecret ? maskSecretValue(manual.clientSecret) : null,
          scopes: manual.scopes || "",
        }
      : null,
    issuer: row?.issuer || tokens?.issuer || clientInfo?.issuer || null,
    scope: row?.scope || tokens?.scope || manual?.scopes || null,
    expiresAt: row?.expiresAt || null,
    lastRefreshedAt: row?.lastRefreshedAt || null,
    lastError: row?.lastError || null,
  };
}

export async function getOAuthRecord(serverId, { includeSecrets = false } = {}) {
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM ${TOKENS_TABLE} WHERE serverId = ?`, [serverId]);
  if (!row) return null;
  const creds = row.credentialsEncrypted ? decryptJsonBlob(row.credentialsEncrypted) : {};
  const base = {
    serverId: row.serverId,
    status: row.status || "unauthenticated",
    issuer: row.issuer || null,
    scope: row.scope || null,
    expiresAt: row.expiresAt || null,
    lastRefreshedAt: row.lastRefreshedAt || null,
    lastError: row.lastError || null,
    updatedAt: row.updatedAt,
    meta: maskOAuthMeta(row, "hub_oauth"),
  };
  if (includeSecrets) {
    base.credentials = creds && typeof creds === "object" ? creds : {};
  }
  return base;
}

export async function getAllOAuthRowsMap() {
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM ${TOKENS_TABLE}`);
  const map = new Map();
  for (const r of rows) map.set(r.serverId, r);
  return map;
}

export async function saveOAuthCredentials(serverId, patch = {}) {
  const db = await getAdapter();
  const existing = db.get(`SELECT * FROM ${TOKENS_TABLE} WHERE serverId = ?`, [serverId]);
  const existingCreds = existing?.credentialsEncrypted
    ? decryptJsonBlob(existing.credentialsEncrypted) || {}
    : {};

  const nextCreds = { ...existingCreds };
  if (patch.tokens !== undefined) {
    if (patch.tokens === null) delete nextCreds.tokens;
    else nextCreds.tokens = patch.tokens;
  }
  if (patch.clientInfo !== undefined) {
    if (patch.clientInfo === null) delete nextCreds.clientInfo;
    else nextCreds.clientInfo = patch.clientInfo;
  }
  if (patch.manualClient !== undefined) {
    const norm = normalizeManualClient(patch.manualClient);
    if (!norm) delete nextCreds.manualClient;
    else nextCreds.manualClient = norm;
  }

  const hasAnyCreds = Boolean(nextCreds.tokens || nextCreds.clientInfo || nextCreds.manualClient);
  const enc = hasAnyCreds ? encryptJsonBlob(nextCreds) : null;
  const ts = nowIso();

  const nextStatus = patch.status !== undefined ? patch.status : (existing?.status || "unauthenticated");
  const nextIssuer = patch.issuer !== undefined ? patch.issuer : (nextCreds.tokens?.issuer || nextCreds.clientInfo?.issuer || existing?.issuer || null);
  const nextScope = patch.scope !== undefined ? patch.scope : (nextCreds.tokens?.scope || nextCreds.manualClient?.scopes || existing?.scope || null);
  const nextExpiresAt = patch.expiresAt !== undefined ? patch.expiresAt : (existing?.expiresAt || null);
  const nextRefreshedAt = patch.lastRefreshedAt !== undefined ? patch.lastRefreshedAt : (existing?.lastRefreshedAt || null);
  const nextLastError = patch.lastError !== undefined ? patch.lastError : (existing?.lastError || null);

  if (existing) {
    db.run(
      `UPDATE ${TOKENS_TABLE}
       SET credentialsEncrypted = ?, status = ?, issuer = ?, scope = ?, expiresAt = ?, lastRefreshedAt = ?, lastError = ?, updatedAt = ?
       WHERE serverId = ?`,
      [enc, nextStatus, nextIssuer, nextScope, nextExpiresAt, nextRefreshedAt, nextLastError, ts, serverId]
    );
  } else {
    db.run(
      `INSERT INTO ${TOKENS_TABLE}(serverId, credentialsEncrypted, status, issuer, scope, expiresAt, lastRefreshedAt, lastError, updatedAt)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [serverId, enc, nextStatus, nextIssuer, nextScope, nextExpiresAt, nextRefreshedAt, nextLastError, ts]
    );
  }
  return getOAuthRecord(serverId);
}

export async function updateOAuthManualClient(serverId, manualPatch) {
  if (manualPatch === undefined) return getOAuthRecord(serverId);
  if (manualPatch === null) {
    return saveOAuthCredentials(serverId, { manualClient: null });
  }
  const current = await getOAuthRecord(serverId, { includeSecrets: true });
  const prev = current?.credentials?.manualClient || {};

  const nextClientId = manualPatch.clientId !== undefined
    ? String(manualPatch.clientId || "").trim()
    : (prev.clientId || "");
  const nextScopes = manualPatch.scopes !== undefined
    ? String(manualPatch.scopes || "").trim()
    : (prev.scopes || "");

  let nextSecret = prev.clientSecret;
  if (manualPatch.clientSecret !== undefined) {
    const raw = manualPatch.clientSecret;
    if (raw === null || raw === "") nextSecret = undefined;
    else if (typeof raw === "string" && raw.trim()) nextSecret = raw.trim();
  }

  return saveOAuthCredentials(serverId, {
    manualClient: nextClientId || nextSecret || nextScopes
      ? { clientId: nextClientId, ...(nextSecret ? { clientSecret: nextSecret } : {}), scopes: nextScopes }
      : null,
    ...(nextScopes ? { scope: nextScopes } : {}),
  });
}

export async function updateOAuthStatus(serverId, { status, lastError = null }) {
  return saveOAuthCredentials(serverId, { status, lastError });
}

export async function clearOAuthTokens(
  serverId,
  { clearClientInfo = false, clearManualClient = false, status = "unauthenticated", lastError = null } = {}
) {
  const db = await getAdapter();
  db.run(`DELETE FROM ${STATES_TABLE} WHERE serverId = ?`, [serverId]);
  return saveOAuthCredentials(serverId, {
    tokens: null,
    ...(clearClientInfo ? { clientInfo: null } : {}),
    ...(clearManualClient ? { manualClient: null } : {}),
    status,
    expiresAt: null,
    lastError,
  });
}

export async function deleteOAuthRecord(serverId) {
  const db = await getAdapter();
  db.run(`DELETE FROM ${STATES_TABLE} WHERE serverId = ?`, [serverId]);
  db.run(`DELETE FROM ${TOKENS_TABLE} WHERE serverId = ?`, [serverId]);
}

export async function createOAuthState({ serverId, codeVerifier, redirectUri, ttlMs = DEFAULT_STATE_TTL_MS }) {
  const db = await getAdapter();
  const now = Date.now();
  const nowStr = new Date(now).toISOString();
  // Purge expired states opportunistically
  db.run(`DELETE FROM ${STATES_TABLE} WHERE expiresAt <= ?`, [nowStr]);

  const state = crypto.randomBytes(32).toString("base64url");
  const codeVerifierEncrypted = encryptJsonBlob({ v: String(codeVerifier || "") });
  const expiresAt = new Date(now + ttlMs).toISOString();

  db.run(
    `INSERT INTO ${STATES_TABLE}(state, serverId, codeVerifierEncrypted, redirectUri, createdAt, expiresAt)
     VALUES(?, ?, ?, ?, ?, ?)`,
    [state, serverId, codeVerifierEncrypted, String(redirectUri || ""), nowStr, expiresAt]
  );
  return { state, expiresAt };
}

export async function consumeOAuthState(state) {
  if (!state || typeof state !== "string") return null;
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM ${STATES_TABLE} WHERE state = ?`, [state]);
  if (!row) return null;
  // Single-use: delete immediately regardless of expiry
  db.run(`DELETE FROM ${STATES_TABLE} WHERE state = ?`, [state]);
  if (row.expiresAt <= nowIso()) return null;

  const decoded = decryptJsonBlob(row.codeVerifierEncrypted);
  const codeVerifier = typeof decoded?.v === "string" ? decoded.v : "";
  if (!codeVerifier) return null;

  return {
    state: row.state,
    serverId: row.serverId,
    codeVerifier,
    redirectUri: row.redirectUri,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
  };
}

export async function extractOAuthSecretValues(serverId) {
  const rec = await getOAuthRecord(serverId, { includeSecrets: true });
  const creds = rec?.credentials;
  if (!creds) return [];
  const raw = [
    creds.tokens?.access_token,
    creds.tokens?.refresh_token,
    creds.clientInfo?.client_secret,
    creds.manualClient?.clientSecret,
  ];
  return [...new Set(raw.filter((v) => typeof v === "string" && v.length >= MIN_REDACT_LEN))];
}
