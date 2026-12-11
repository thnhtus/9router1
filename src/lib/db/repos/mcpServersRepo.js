import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import {
  decryptSecrets,
  encryptSecrets,
  maskSecretsForClient,
  mergeSecretsPatch,
} from "@/lib/mcp/secretStore.js";

import {
  deleteOAuthRecord,
  getAllOAuthRowsMap,
  getOAuthRecord,
  maskOAuthMeta,
  updateOAuthManualClient,
} from "./mcpOAuthRepo.js";

const TABLE = "mcpServers";
const VALID_TRANSPORTS = new Set(["stdio", "http", "sse", "builtin"]);
const VALID_AUTH_MODES = new Set(["none", "hub_oauth", "direct_oauth"]);
export const MCP_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export function resolveServerAuthMode(config) {
  const c = config && typeof config === "object" ? config : {};
  if (VALID_AUTH_MODES.has(c.authMode)) return c.authMode;
  if (c.directOAuth) return "direct_oauth";
  return "none";
}

function normalizeServerConfig(transport, config) {
  const c = config && typeof config === "object" ? { ...config } : {};
  if (transport !== "http" && transport !== "sse") {
    delete c.authMode;
    delete c.directOAuth;
    return c;
  }
  const authMode = resolveServerAuthMode(c);
  c.authMode = authMode;
  if (authMode === "direct_oauth") c.directOAuth = true;
  else delete c.directOAuth;
  return c;
}

const now = () => new Date().toISOString();

export function normalizeSlug(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
}

export function validateSlug(slug) {
  if (!slug || typeof slug !== "string" || !MCP_SLUG_RE.test(slug)) {
    throw new Error("Slug must match ^[a-z0-9][a-z0-9-]{0,31}$ (lowercase letters, digits, hyphens)");
  }
}

export function validateTransport(transport) {
  if (!VALID_TRANSPORTS.has(transport)) {
    throw new Error(`Invalid transport "${transport}". Must be one of: stdio, http, sse, builtin`);
  }
}

export function normalizeToolFilter(filter) {
  if (!filter || typeof filter !== "object") {
    return { mode: "all", tools: [] };
  }
  const mode = ["all", "allow", "deny"].includes(filter.mode) ? filter.mode : "all";
  const tools = Array.isArray(filter.tools)
    ? [...new Set(filter.tools.filter((t) => typeof t === "string" && t.trim()).map((t) => t.trim()))]
    : [];
  return { mode, tools };
}

export function normalizeServerOptions(options) {
  const o = options && typeof options === "object" ? options : {};
  const callTimeoutMs = Math.min(Math.max(Number(o.callTimeoutMs) || 60000, 1000), 300000);
  const idleTimeoutSec = Math.min(Math.max(Number(o.idleTimeoutSec) || 0, 0), 86400);
  const maxOutputChars = Math.min(Math.max(Number(o.maxOutputChars) || 50000, 2000), 500000);
  const da = o.delegatedAuth && typeof o.delegatedAuth === "object" ? o.delegatedAuth : {};
  const header = typeof da.header === "string" && /^[A-Za-z0-9-]{1,64}$/.test(da.header.trim())
    ? da.header.trim()
    : "Authorization";
  const scheme = typeof da.scheme === "string" && /^[A-Za-z]{1,32}$/.test(da.scheme.trim())
    ? da.scheme.trim()
    : "Bearer";
  return {
    autoStart: Boolean(o.autoStart),
    idleTimeoutSec,
    callTimeoutMs,
    smartFilterOutput: o.smartFilterOutput !== false,
    maxOutputChars,
    delegatedAuth: { enabled: da.enabled === true, header, scheme },
  };
}

function rowToServer(row, { includeSecrets = false, oauthRow = null } = {}) {
  if (!row) return null;
  const decrypted = decryptSecrets(row.secretsEncrypted);
  const config = normalizeServerConfig(row.transport, parseJson(row.config, {}));
  const authMode = resolveServerAuthMode(config);
  const base = {
    id: row.id,
    slug: row.slug,
    name: row.name,
    transport: row.transport,
    enabled: Boolean(row.enabled),
    config,
    secretsMeta: maskSecretsForClient(decrypted),
    oauthMeta: maskOAuthMeta(oauthRow, authMode),
    toolFilter: normalizeToolFilter(parseJson(row.toolFilter, {})),
    options: normalizeServerOptions(parseJson(row.options, {})),
    cachedTools: parseJson(row.cachedTools, []),
    lastError: row.lastError || null,
    lastConnectedAt: row.lastConnectedAt || null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
  if (includeSecrets) {
    base.secrets = decrypted;
  }
  return base;
}

export async function listMcpServers(opts = {}) {
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM ${TABLE} ORDER BY createdAt ASC`);
  const oauthMap = await getAllOAuthRowsMap();
  return rows.map((r) => rowToServer(r, { ...opts, oauthRow: oauthMap.get(r.id) || null }));
}

export async function getMcpServerById(id, opts = {}) {
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]);
  if (!row) return null;
  const oauthRec = await getOAuthRecord(row.id);
  const oauthMap = oauthRec ? await getAllOAuthRowsMap() : null;
  return rowToServer(row, { ...opts, oauthRow: oauthMap?.get(row.id) || null });
}

export async function getMcpServerBySlug(slug, opts = {}) {
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM ${TABLE} WHERE slug = ?`, [slug]);
  if (!row) return null;
  const oauthMap = await getAllOAuthRowsMap();
  return rowToServer(row, { ...opts, oauthRow: oauthMap.get(row.id) || null });
}

export async function createMcpServer(data) {
  const db = await getAdapter();
  const slug = String(data.slug || "").trim().toLowerCase();
  validateSlug(slug);
  validateTransport(data.transport);

  const name = String(data.name || slug).trim();
  if (!name) throw new Error("Server name is required");

  const existing = db.get(`SELECT id FROM ${TABLE} WHERE slug = ?`, [slug]);
  if (existing) throw new Error(`MCP server with slug "${slug}" already exists`);

  const id = uuidv4();
  const ts = now();
  const secretsEncrypted = encryptSecrets(data.secrets);
  const config = normalizeServerConfig(data.transport, data.config);
  const toolFilter = normalizeToolFilter(data.toolFilter);
  const options = normalizeServerOptions(data.options);

  if (resolveServerAuthMode(config) === "hub_oauth" && options.delegatedAuth?.enabled) {
    throw new Error("Invalid auth config: Hub OAuth cannot be enabled together with Delegated Auth");
  }

  db.run(
    `INSERT INTO ${TABLE}(id, slug, name, transport, enabled, config, secretsEncrypted, toolFilter, options, cachedTools, lastError, lastConnectedAt, createdAt, updatedAt)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      slug,
      name,
      data.transport,
      data.enabled === false ? 0 : 1,
      stringifyJson(config),
      secretsEncrypted,
      stringifyJson(toolFilter),
      stringifyJson(options),
      stringifyJson(Array.isArray(data.cachedTools) ? data.cachedTools : []),
      null,
      null,
      ts,
      ts,
    ]
  );
  if (data.oauthManualClient !== undefined) {
    await updateOAuthManualClient(id, data.oauthManualClient);
  }
  return getMcpServerById(id);
}

export async function updateMcpServer(id, data) {
  const db = await getAdapter();
  const existing = db.get(`SELECT * FROM ${TABLE} WHERE id = ?`, [id]);
  if (!existing) return null;

  const nextSlug = data.slug !== undefined ? String(data.slug).trim().toLowerCase() : existing.slug;
  validateSlug(nextSlug);
  if (nextSlug !== existing.slug) {
    const clash = db.get(`SELECT id FROM ${TABLE} WHERE slug = ? AND id != ?`, [nextSlug, id]);
    if (clash) throw new Error(`MCP server with slug "${nextSlug}" already exists`);
  }

  const nextTransport = data.transport !== undefined ? data.transport : existing.transport;
  validateTransport(nextTransport);

  const nextName = data.name !== undefined ? String(data.name).trim() : existing.name;
  if (!nextName) throw new Error("Server name is required");

  const nextEnabled = data.enabled !== undefined ? (data.enabled ? 1 : 0) : existing.enabled;
  const nextConfig = normalizeServerConfig(
    nextTransport,
    data.config !== undefined ? data.config : parseJson(existing.config, {})
  );
  const nextToolFilter = data.toolFilter !== undefined
    ? normalizeToolFilter(data.toolFilter)
    : normalizeToolFilter(parseJson(existing.toolFilter, {}));
  const nextOptions = data.options !== undefined
    ? normalizeServerOptions({ ...parseJson(existing.options, {}), ...data.options })
    : normalizeServerOptions(parseJson(existing.options, {}));

  if (resolveServerAuthMode(nextConfig) === "hub_oauth" && nextOptions.delegatedAuth?.enabled) {
    throw new Error("Invalid auth config: Hub OAuth cannot be enabled together with Delegated Auth");
  }

  let nextSecretsEnc = existing.secretsEncrypted;
  if (data.secrets !== undefined) {
    const currentDec = decryptSecrets(existing.secretsEncrypted);
    const merged = mergeSecretsPatch(currentDec, data.secrets);
    nextSecretsEnc = encryptSecrets(merged);
  }

  db.run(
    `UPDATE ${TABLE}
     SET slug = ?, name = ?, transport = ?, enabled = ?, config = ?, secretsEncrypted = ?, toolFilter = ?, options = ?, updatedAt = ?
     WHERE id = ?`,
    [
      nextSlug,
      nextName,
      nextTransport,
      nextEnabled,
      stringifyJson(nextConfig),
      nextSecretsEnc,
      stringifyJson(nextToolFilter),
      stringifyJson(nextOptions),
      now(),
      id,
    ]
  );
  if (data.oauthManualClient !== undefined) {
    await updateOAuthManualClient(id, data.oauthManualClient);
  }
  return getMcpServerById(id);
}

export async function updateMcpServerRuntimeState(id, { cachedTools, lastError, lastConnectedAt }) {
  const db = await getAdapter();
  const existing = db.get(`SELECT id, cachedTools, lastError, lastConnectedAt FROM ${TABLE} WHERE id = ?`, [id]);
  if (!existing) return;

  const nextTools = cachedTools !== undefined ? stringifyJson(cachedTools) : existing.cachedTools;
  const nextError = lastError !== undefined ? lastError : existing.lastError;
  const nextConnected = lastConnectedAt !== undefined ? lastConnectedAt : existing.lastConnectedAt;

  db.run(
    `UPDATE ${TABLE} SET cachedTools = ?, lastError = ?, lastConnectedAt = ?, updatedAt = ? WHERE id = ?`,
    [nextTools, nextError, nextConnected, now(), id]
  );
}

/**
 * Flip a server to "the Hub handles OAuth for this upstream".
 * Only touches authMode (+ optional lastError), so the rest of the config is preserved.
 */
export async function markServerHubOAuth(id, { lastError } = {}) {
  const server = await getMcpServerById(id);
  if (!server) return null;
  // Only HTTP/SSE upstreams can be driven by the Hub's OAuth client.
  if (server.transport !== "http" && server.transport !== "sse") return server;
  const config = { ...server.config, authMode: "hub_oauth" };
  return updateMcpServer(id, { config, ...(lastError !== undefined ? { lastError } : {}) });
}

export async function deleteMcpServer(id) {
  const db = await getAdapter();
  await deleteOAuthRecord(id).catch(() => {});
  const res = db.run(`DELETE FROM ${TABLE} WHERE id = ?`, [id]);
  return (res?.changes ?? 0) > 0;
}

/**
 * Seed built-in 9router-memory server once if not present (disabled or enabled? enabled by default so Hub has immediate tools).
 */
export async function ensureBuiltinMemoryServer() {
  const db = await getAdapter();
  const existing = db.get(`SELECT id FROM ${TABLE} WHERE slug = 'memory'`);
  if (existing) return getMcpServerById(existing.id);

  const count = db.get(`SELECT COUNT(*) AS c FROM ${TABLE}`)?.c ?? 0;
  // Only auto-seed when mcpServers table is brand new (empty), so if user deliberately deleted it we don't resurrect it.
  if (count > 0) return null;

  return createMcpServer({
    slug: "memory",
    name: "9Router Memory (Built-in)",
    transport: "builtin",
    enabled: true,
    config: { builtinId: "9router-memory" },
    options: { autoStart: true, smartFilterOutput: false },
  });
}
