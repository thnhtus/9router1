// Centralized MCP Hub Manager — singleton stored on globalThis so Next.js route handlers
// and HMR reloads share upstream processes, session state, and SSE notification channels.

import crypto from "node:crypto";
import {
  listMcpServers,
  getMcpServerById,
  markServerHubOAuth,
  resolveServerAuthMode,
  updateMcpServerRuntimeState,
  ensureBuiltinMemoryServer,
} from "@/lib/db/repos/mcpServersRepo.js";
import { clearOAuthTokens } from "@/lib/db/repos/mcpOAuthRepo.js";
import {
  buildOAuthRequiredMessage,
  createHubOAuthProvider,
  getOAuthRedactionValues,
  isOAuthChallengeError,
  McpOAuthRequiredError,
  withRefreshLock,
} from "./oauthProvider.js";
import {
  getMcpProfileBySlug,
  ensureDefaultMcpProfile,
} from "@/lib/db/repos/mcpProfilesRepo.js";
import { bumpMcpCalls } from "@/lib/db/repos/mcpCallRepo.js";
import { UpstreamMcpClient } from "./upstreamClient.js";
import { resolveProfileServers, aggregateProfileTools } from "./toolNaming.js";
import { filterToolResult } from "./outputFilter.js";
import {
  GET_API_TOOL,
  RUN_CODE_TOOL,
  buildProfileApi,
  codeModeResourceTarget,
  codeModeResources,
  handleCodeModeCall,
  invalidateApiCache,
  isReservedToolName,
  visibleTools,
} from "./codeMode/index.js";
import { normalizeCodeModeConfig } from "./codeMode/limits.js";
import { redactSecretsInText, redactToolResult } from "./secretStore.js";
import { applyDelegatedCredential, credentialCacheKey, delegatedRedactionValues, normalizeDelegatedAuth } from "./delegatedAuth.js";
import { evaluateToolScopePolicy } from "./scopePolicy.js";
import { createDelegationAlert } from "@/lib/db/repos/delegationAlertsRepo.js";

const G_KEY = "__9routerMcpHub";
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const IDLE_SWEEP_INTERVAL_MS = 30000;
const SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2h idle session expiry
const MAX_STDIO_PROCS = Math.max(Number(process.env.MCP_HUB_MAX_STDIO_PROCS) || 20, 1);
// Delegated tokens belong to one client; their upstream connections are disposable.
const EPHEMERAL_CLIENT_TTL_MS = Math.max(Number(process.env.MCP_HUB_DELEGATED_TTL_MS) || 10 * 60 * 1000, 60 * 1000);

function getState() {
  if (!globalThis[G_KEY]) {
    globalThis[G_KEY] = {
      bootstrapped: false,
      clients: new Map(),         // serverId | serverId#credentialHash -> UpstreamMcpClient
      connectPromises: new Map(), // client key -> Promise<UpstreamMcpClient>
      sessions: new Map(),        // sessionId -> { id, profileSlug, createdAt, lastSeenAt, sseSend }
      sweepTimer: null,
    };
  }
  return globalThis[G_KEY];
}

function ensureSweeperStarted() {
  const state = getState();
  if (state.sweepTimer) return;
  state.sweepTimer = setInterval(() => {
    const now = Date.now();
    // 1. Idle-stop upstream servers that configured idleTimeoutSec > 0
    for (const [serverId, entry] of state.clients.entries()) {
      const idleSec = Number(entry.server?.options?.idleTimeoutSec || 0);
      if (idleSec > 0 && entry.status === "connected" && entry.server.transport !== "builtin") {
        if (now - entry.lastUsedAt > idleSec * 1000) {
          entry.close().catch(() => {});
          state.clients.delete(serverId);
        }
      }
    }
    // 2. Drop delegated-credential connections once their client goes quiet
    for (const [key, entry] of state.clients.entries()) {
      if (entry.ephemeral && entry.status !== "starting" && now - entry.lastUsedAt > EPHEMERAL_CLIENT_TTL_MS) {
        entry.close().catch(() => {});
        state.clients.delete(key);
      }
    }
    // 3. Evict stale downstream sessions without an active SSE stream
    for (const [sid, sess] of state.sessions.entries()) {
      if (!sess.sseSend && now - sess.lastSeenAt > SESSION_TTL_MS) {
        state.sessions.delete(sid);
      }
    }
  }, IDLE_SWEEP_INTERVAL_MS);
  if (state.sweepTimer.unref) state.sweepTimer.unref();
}

export async function ensureBootstrapped() {
  const state = getState();
  ensureSweeperStarted();
  if (state.bootstrapped) return;
  state.bootstrapped = true;
  try {
    await ensureDefaultMcpProfile();
    await ensureBuiltinMemoryServer();
  } catch (err) {
    state.bootstrapped = false;
    throw err;
  }
}

function countRunningStdio() {
  const state = getState();
  let n = 0;
  for (const entry of state.clients.values()) {
    if (entry.server.transport === "stdio" && (entry.status === "connected" || entry.status === "starting")) {
      n++;
    }
  }
  return n;
}

export function getServerRuntime(serverId) {
  const entry = getState().clients.get(serverId);
  if (!entry) {
    return {
      status: "stopped",
      pid: null,
      lastError: null,
      toolCount: null,
      lastUsedAt: null,
    };
  }
  return {
    status: entry.status,
    pid: entry.pid,
    lastError: entry.lastError,
    toolCount: Array.isArray(entry.tools) ? entry.tools.length : 0,
    lastUsedAt: entry.lastUsedAt ? new Date(entry.lastUsedAt).toISOString() : null,
  };
}

export function getServerLogs(serverId) {
  const entry = getState().clients.get(serverId);
  return entry?.stderrLog || "";
}

/**
 * Single-flight connect to an upstream MCP server.
 */
export async function ensureConnected(serverId, { credential = null, recordCache = null } = {}) {
  const state = getState();

  // A delegated token only ever reaches servers that opted in; otherwise we use the shared
  // connection and the token stays unused.
  let record = null;
  let key = serverId;
  if (credential?.token) {
    const cacheKey = `record:${serverId}`;
    record = recordCache?.get(cacheKey) || null;
    if (!record) {
      record = await getMcpServerById(serverId, { includeSecrets: true });
      if (recordCache && record) recordCache.set(cacheKey, record);
    }
    if (!record) throw new Error(`MCP server not found: ${serverId}`);
    if (normalizeDelegatedAuth(record.options).enabled) {
      key = credentialCacheKey(serverId, credential);
    }
  }

  const existing = state.clients.get(key);
  if (existing && existing.status === "connected") {
    existing.lastUsedAt = Date.now();
    return existing;
  }
  if (state.connectPromises.has(key)) {
    return state.connectPromises.get(key);
  }

  const p = (async () => {
    let base = record;
    if (!base) {
      const cacheKey = `record:${serverId}`;
      base = recordCache?.get(cacheKey) || null;
      if (!base) {
        base = await getMcpServerById(serverId, { includeSecrets: true });
        if (recordCache && base) recordCache.set(cacheKey, base);
      }
    }
    if (!base) throw new Error(`MCP server not found: ${serverId}`);
    const authMode = resolveServerAuthMode(base.config);
    if (authMode === "direct_oauth") {
      throw new Error(`"${base.name}" is configured as Direct OAuth and authenticates directly in each harness (not through 9Router Hub)`);
    }

    const withCredential = credential?.token ? applyDelegatedCredential(base, credential) : null;
    const effectiveRecord = withCredential || base;
    const ephemeral = Boolean(withCredential);

    if (effectiveRecord.transport === "stdio" && countRunningStdio() >= MAX_STDIO_PROCS) {
      throw new Error(`Maximum concurrent stdio MCP servers (${MAX_STDIO_PROCS}) reached`);
    }

    // Close any stale error/stopped entry before recreating
    if (existing) {
      await existing.close().catch(() => {});
    }

    let authProvider = null;
    let getRedactionValues = null;
    if (authMode === "hub_oauth") {
      if (!effectiveRecord.oauthMeta?.hasTokens) {
        throw new McpOAuthRequiredError(
          base.id,
          base.slug,
          buildOAuthRequiredMessage({ slug: base.slug, name: base.name })
        );
      }
      const rawProvider = createHubOAuthProvider(effectiveRecord, { mode: "background" });
      authProvider = {
        get redirectUrl() { return rawProvider.redirectUrl; },
        get clientMetadata() { return rawProvider.clientMetadata; },
        state: () => rawProvider.state(),
        clientInformation: () => rawProvider.clientInformation(),
        saveClientInformation: (info) => rawProvider.saveClientInformation(info),
        tokens: () => rawProvider.tokens(),
        saveTokens: (t) => withRefreshLock(base.id, () => rawProvider.saveTokens(t)),
        saveCodeVerifier: (v) => rawProvider.saveCodeVerifier(v),
        codeVerifier: () => rawProvider.codeVerifier(),
        invalidateCredentials: (s) => withRefreshLock(base.id, () => rawProvider.invalidateCredentials(s)),
        redirectToAuthorization: (u) => withRefreshLock(base.id, () => rawProvider.redirectToAuthorization(u)),
      };
      getRedactionValues = () => getOAuthRedactionValues(base.id);
    }

    const client = new UpstreamMcpClient(effectiveRecord, {
      authProvider,
      getRedactionValues,
      onClose: () => {
        // Keep entry in map so stderrLog and status='stopped' remain inspectable
      },
      onError: (msg) => {
        // Ephemeral failures must not overwrite the shared server's last error.
        if (!ephemeral) updateMcpServerRuntimeState(serverId, { lastError: msg }).catch(() => {});
      },
    });
    client.ephemeral = ephemeral;
    client.lastUsedAt = Date.now();
    state.clients.set(key, client);

    try {
      const tools = await client.connect();
      if (!ephemeral) {
        await updateMcpServerRuntimeState(serverId, {
          cachedTools: tools,
          lastError: null,
          lastConnectedAt: new Date().toISOString(),
        }).catch(() => {});
      }
      return client;
    } catch (err) {
      // An HTTP/SSE upstream that rejects us with an OAuth challenge is not a dead
      // server: flip it to hub-managed OAuth so the dashboard can offer Connect OAuth,
      // and hand the caller an actionable error instead of a raw 401 (FR-008/FR-009).
      if (
        authMode === "none" &&
        (effectiveRecord.transport === "http" || effectiveRecord.transport === "sse") &&
        isOAuthChallengeError(err)
      ) {
        const message = buildOAuthRequiredMessage({ slug: base.slug, name: base.name });
        await markServerHubOAuth(base.id, { lastError: message }).catch(() => {});
        if (!ephemeral) {
          await updateMcpServerRuntimeState(serverId, { lastError: message }).catch(() => {});
        } else {
          state.clients.delete(key);
        }
        throw new McpOAuthRequiredError(base.id, base.slug, message);
      }
      if (!ephemeral) {
        await updateMcpServerRuntimeState(serverId, {
          lastError: err.message,
        }).catch(() => {});
      } else {
        state.clients.delete(key);
      }
      throw err;
    }
  })();

  state.connectPromises.set(key, p);
  try {
    return await p;
  } finally {
    state.connectPromises.delete(key);
  }
}

export async function startServer(serverId) {
  const client = await ensureConnected(serverId);
  notifyToolsChanged();
  return {
    status: client.status,
    pid: client.pid,
    tools: client.tools,
  };
}

export async function stopServer(serverId) {
  const state = getState();
  for (const [key, entry] of state.clients.entries()) {
    if (key === serverId || key.startsWith(`${serverId}#`)) {
      await entry.close().catch(() => {});
      state.clients.delete(key);
    }
  }
  notifyToolsChanged();
  return { status: "stopped" };
}

export async function restartServer(serverId) {
  await stopServer(serverId);
  return startServer(serverId);
}

async function profileSecrets(routeMap, credential = null) {
  const values = delegatedRedactionValues(credential);
  const seen = new Set();
  for (const route of routeMap.values()) {
    if (!route?.server || seen.has(route.server.id)) continue;
    seen.add(route.server.id);
    const secrets = route.server.secrets;
    if (secrets && typeof secrets === "object") {
      for (const bucket of [secrets.env, secrets.headers]) {
        if (!bucket || typeof bucket !== "object") continue;
        for (const v of Object.values(bucket)) {
          if (typeof v === "string" && v.length >= 8) values.push(v);
        }
      }
    }
    // Always attempt OAuth redaction: a server may still hold tokens from a previous
    // hub_oauth session even after being switched back to a manual auth mode.
    const oauthVals = await getOAuthRedactionValues(route.server.id).catch(() => []);
    for (const v of oauthVals) values.push(v);
  }
  // Secret helpers expect the { env, headers } shape.
  return { env: {}, headers: Object.fromEntries(values.map((v, i) => [`s${i}`, v])) };
}

async function handleUpstreamAuthFailure(server, err) {
  if (!isOAuthChallengeError(err)) return;
  const authMode = resolveServerAuthMode(server?.config);
  if (authMode !== "hub_oauth" && authMode !== "none") return;
  const msg = buildOAuthRequiredMessage({ slug: server?.slug, name: server?.name });
  await clearOAuthTokens(server.id, { status: "needs_auth", lastError: msg }).catch(() => {});
  await stopServer(server.id).catch(() => {});
}

export async function refreshServerTools(serverId) {
  const client = await ensureConnected(serverId);
  const tools = await client.refreshTools();
  await updateMcpServerRuntimeState(serverId, {
    cachedTools: tools,
    lastError: null,
    lastConnectedAt: new Date().toISOString(),
  }).catch(() => {});
  invalidateApiCache();
  notifyToolsChanged();
  return { tools, status: client.status };
}

// ─── Downstream Sessions & SSE Notifications ─────────────────────────────────

export function createSession(profileSlug, clientInfo = null, { credential = null } = {}) {
  const state = getState();
  const id = crypto.randomUUID();
  const now = Date.now();
  const sess = {
    id,
    profileSlug: profileSlug || "default",
    clientName: clientInfo?.name ? String(clientInfo.name).slice(0, 120) : null,
    createdAt: now,
    lastSeenAt: now,
    sseSend: null,
    // Memory only, never persisted: some upstream MCP servers require per-user delegated tokens.
    delegatedCredential: credential || null,
  };
  state.sessions.set(id, sess);
  return sess;
}

export function setSessionDelegatedCredential(sessionId, credential) {
  const sess = getSession(sessionId);
  if (!sess) return null;
  sess.delegatedCredential = credential || null;
  sess.lastSeenAt = Date.now();
  return sess;
}

export function getSession(sessionId) {
  if (!sessionId) return null;
  const sess = getState().sessions.get(sessionId) || null;
  if (sess) sess.lastSeenAt = Date.now();
  return sess;
}

export function attachSessionSse(sessionId, sendFn) {
  const sess = getSession(sessionId);
  if (!sess) return false;
  sess.sseSend = sendFn;
  return true;
}

export function detachSessionSse(sessionId) {
  const sess = getState().sessions.get(sessionId);
  if (sess) sess.sseSend = null;
}

export function deleteSession(sessionId) {
  return getState().sessions.delete(sessionId);
}

export function notifyToolsChanged(profileSlugs = null) {
  invalidateApiCache();
  const state = getState();
  const filterSet = Array.isArray(profileSlugs) && profileSlugs.length > 0
    ? new Set(profileSlugs)
    : null;
  const frame = `event: message\ndata: ${JSON.stringify({
    jsonrpc: "2.0",
    method: "notifications/tools/list_changed",
  })}\n\n`;

  for (const sess of state.sessions.values()) {
    if (!sess.sseSend) continue;
    if (filterSet && !filterSet.has(sess.profileSlug)) continue;
    try {
      sess.sseSend(frame);
    } catch {
      sess.sseSend = null;
    }
  }
}

// ─── Profile Aggregation & JSON-RPC Dispatch ─────────────────────────────────

export async function getProfileAggregatedTools(profileSlug, { connectMissing = true, credential = null } = {}) {
  await ensureBootstrapped();
  const profile = await getMcpProfileBySlug(profileSlug);
  if (!profile) return { profile: null, tools: [], routeMap: new Map(), errors: [] };

  const allServers = await listMcpServers();
  const resolved = resolveProfileServers(profile, allServers);
  const errors = [];

  const entries = await Promise.all(
    resolved.map(async ({ server, profileToolFilter }) => {
      if (connectMissing) {
        try {
          const client = await ensureConnected(server.id, { credential });
          return { server, profileToolFilter, tools: client.tools };
        } catch (err) {
          errors.push({ serverId: server.id, slug: server.slug, error: err.message });
          // Keep the last known tool list when the upstream is merely unauthenticated or
          // unreachable: a hub_oauth server still needs its tools routable so tools/call can
          // answer with the actionable "reconnect OAuth" error instead of "tool not found".
          return { server, profileToolFilter, tools: server.cachedTools || [] };
        }
      }
      const live = getState().clients.get(server.id);
      const tools = live?.status === "connected" ? live.tools : server.cachedTools || [];
      return { server, profileToolFilter, tools };
    })
  );

  const { tools, routeMap } = aggregateProfileTools(entries);
  // Reserved Code Mode names must never be shadowed by an upstream tool.
  for (const name of [...routeMap.keys()]) {
    if (isReservedToolName(name)) routeMap.delete(name);
  }
  return { profile, tools, routeMap, errors };
}

function jsonRpcResult(id, result) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function jsonRpcError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: "2.0", id: id ?? null, error: err };
}

/**
 * Process a single JSON-RPC 2.0 request/notification for a profile.
 * Returns { status, payload, newSessionId? }.
 */
export async function handleJsonRpcMessage(profileSlug, msg, { sessionId = null, credential = null } = {}) {
  await ensureBootstrapped();

  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return { status: 400, payload: jsonRpcError(msg?.id ?? null, -32600, "Invalid JSON-RPC 2.0 request") };
  }

  const profile = await getMcpProfileBySlug(profileSlug);
  if (!profile) {
    return { status: 404, payload: jsonRpcError(msg.id ?? null, -32001, `Unknown MCP profile: ${profileSlug}`) };
  }

  const { id, method, params } = msg;

  // Notifications have no id -> acknowledge with 202 Accepted
  if (id === undefined) {
    if (sessionId) getSession(sessionId);
    return { status: 202, payload: null };
  }

  if (method === "initialize") {
    const requestedVersion = params?.protocolVersion;
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
      ? requestedVersion
      : SUPPORTED_PROTOCOL_VERSIONS[0];
    let sess = sessionId ? getSession(sessionId) : null;
    if (sess) {
      if (credential) setSessionDelegatedCredential(sess.id, credential);
    } else {
      sess = createSession(profile.slug, params?.clientInfo, { credential });
    }

    return {
      status: 200,
      newSessionId: sess.id,
      payload: jsonRpcResult(id, {
        protocolVersion,
        capabilities: {
          tools: { listChanged: true },
          ...(normalizeCodeModeConfig(profile.codeMode).enabled
            ? { resources: { listChanged: false } }
            : {}),
        },
        serverInfo: {
          name: profile.isDefault ? "9router-mcp-hub" : `9router-mcp-hub:${profile.slug}`,
          version: "1.0.0",
        },
      }),
    };
  }

  let sess = sessionId ? getSession(sessionId) : null;
  if (sessionId && !sess) {
    return {
      status: 404,
      payload: jsonRpcError(id, -32000, "MCP session expired or unknown; please re-initialize"),
    };
  }
  if (sess && credential) setSessionDelegatedCredential(sess.id, credential);
  const activeCredential = credential || sess?.delegatedCredential || null;

  if (method === "ping") {
    return { status: 200, payload: jsonRpcResult(id, {}) };
  }

  if (method === "tools/list") {
    const { tools } = await getProfileAggregatedTools(profile.slug, { connectMissing: true, credential: activeCredential });
    const cfg = normalizeCodeModeConfig(profile.codeMode);
    if (!cfg.enabled) return { status: 200, payload: jsonRpcResult(id, { tools }) };
    return { status: 200, payload: jsonRpcResult(id, { tools: visibleTools(tools, cfg) }) };
  }

  if (method === "tools/call") {
    const toolName = params?.name;
    const args = params?.arguments && typeof params.arguments === "object" ? params.arguments : {};
    if (!toolName || typeof toolName !== "string") {
      return { status: 200, payload: jsonRpcError(id, -32602, "Invalid params: tool name required") };
    }

    const aggregated = await getProfileAggregatedTools(profile.slug, { connectMissing: true, credential: activeCredential });
    const { routeMap, tools: profileTools } = aggregated;
    const cfg = normalizeCodeModeConfig(profile.codeMode);

    if (isReservedToolName(toolName)) {
      const getApi = ({ server } = {}) => buildProfileApi(profile, profileTools, routeMap, { server });
      // Per-run memo: parallel calls in one run_code share server records instead of
      // re-reading + decrypting them from SQLite on every call.
      const runRecordCache = new Map();
      const callToolExposed = async (exposed, callArgs) => {
        if (isReservedToolName(exposed)) {
          const e = new Error(`reserved tool name: ${exposed}`);
          e.code = "TOOL_NOT_ALLOWED";
          throw e;
        }
        const route = routeMap.get(exposed);
        if (!route) {
          const e = new Error(`tool not allowed in profile "${profile.slug}": ${exposed}`);
          e.code = "TOOL_NOT_ALLOWED";
          throw e;
        }
        const policyVerdict = evaluateToolScopePolicy(profile.scopePolicy, route.originalName, callArgs);
        if (!policyVerdict.allowed) {
          const denyMsg = `[POLICY_DENIED] Profile "${profile.slug}" denied tool "${route.originalName}": ${policyVerdict.reason}`;
          createDelegationAlert({
            sessionKey: `mcp:${profile.slug}`,
            alertType: "mcp-policy-denied",
            severity: "high",
            signature: `mcp:${profile.slug}:${route.originalName}:${policyVerdict.matchedRule}`,
            affectedTargets: policyVerdict.matchedPath ? [policyVerdict.matchedPath] : [route.originalName],
            profileSlug: profile.slug,
            toolName: route.originalName,
            summary: denyMsg,
          }).catch(() => {});
          const e = new Error(denyMsg);
          e.code = "POLICY_DENIED";
          throw e;
        }
        try {
          const client = await ensureConnected(route.server.id, { credential: activeCredential, recordCache: runRecordCache });
          const raw = await client.callTool(route.originalName, callArgs && typeof callArgs === "object" ? callArgs : {});
          bumpMcpCalls(new Map([[`${route.server.slug}\n${route.originalName}`, 1]]));
          return filterToolResult(raw, {
            enabled: route.server.options?.smartFilterOutput !== false,
            maxOutputChars: route.server.options?.maxOutputChars || 50000,
          });
        } catch (err) {
          await handleUpstreamAuthFailure(route.server, err);
          throw err;
        }
      };
      const secretBag = await profileSecrets(routeMap, activeCredential);
      const payload = await handleCodeModeCall({
        profile,
        toolName,
        args,
        getApi,
        callTool: callToolExposed,
        sessionId,
        clientName: sess?.clientName || null,
        redact: (text) => redactSecretsInText(text, secretBag),
      });
      return { status: 200, payload: jsonRpcResult(id, payload) };
    }

    if (cfg.enabled && cfg.expose === "code_only") {
      return {
        status: 200,
        payload: jsonRpcResult(id, {
          content: [{ type: "text", text: `Profile "${profile.slug}" exposes Code Mode only. Use ${GET_API_TOOL} then ${RUN_CODE_TOOL}.` }],
          isError: true,
        }),
      };
    }

    const target = routeMap.get(toolName);
    if (!target) {
      return {
        status: 200,
        payload: jsonRpcResult(id, {
          content: [{ type: "text", text: `Tool not found or not allowed in profile "${profile.slug}": ${toolName}` }],
          isError: true,
        }),
      };
    }

    const policyVerdict = evaluateToolScopePolicy(profile.scopePolicy, target.originalName, args);
    if (!policyVerdict.allowed) {
      const denyMsg = `[POLICY_DENIED] Profile "${profile.slug}" denied tool "${target.originalName}": ${policyVerdict.reason}`;
      createDelegationAlert({
        sessionKey: `mcp:${profile.slug}`,
        alertType: "mcp-policy-denied",
        severity: "high",
        signature: `mcp:${profile.slug}:${target.originalName}:${policyVerdict.matchedRule}`,
        affectedTargets: policyVerdict.matchedPath ? [policyVerdict.matchedPath] : [target.originalName],
        profileSlug: profile.slug,
        toolName: target.originalName,
        summary: denyMsg,
      }).catch(() => {});
      return {
        status: 200,
        payload: jsonRpcResult(id, {
          content: [{ type: "text", text: denyMsg }],
          isError: true,
        }),
      };
    }

    try {
      const client = await ensureConnected(target.server.id, { credential: activeCredential });
      const rawResult = await client.callTool(target.originalName, args);
      const secretBag = await profileSecrets(routeMap, activeCredential);
      const filtered = redactToolResult(
        filterToolResult(rawResult, {
          enabled: target.server.options?.smartFilterOutput !== false,
          maxOutputChars: target.server.options?.maxOutputChars || 50000,
        }),
        secretBag
      );

      // Record call metric into existing mcpCallHourly table (fire-and-forget)
      bumpMcpCalls(new Map([[`${target.server.slug}\n${target.originalName}`, 1]]));

      return { status: 200, payload: jsonRpcResult(id, filtered) };
    } catch (err) {
      await handleUpstreamAuthFailure(target.server, err);
      const secretBag = await profileSecrets(routeMap, activeCredential);
      const text = redactSecretsInText(`Upstream "${target.server.slug}" error: ${err.message}`, secretBag);
      return {
        status: 200,
        payload: jsonRpcResult(id, {
          content: [{ type: "text", text }],
          isError: true,
        }),
      };
    }
  }

  // Optional MCP methods return empty collections cleanly for clients that probe them
  if (method === "resources/list") {
    const cfg = normalizeCodeModeConfig(profile.codeMode);
    if (!cfg.enabled) return { status: 200, payload: jsonRpcResult(id, { resources: [] }) };
    return {
      status: 200,
      payload: jsonRpcResult(id, { resources: codeModeResources(profile) }),
    };
  }

  if (method === "resources/read") {
    const cfg = normalizeCodeModeConfig(profile.codeMode);
    const uri = String(params?.uri || "");
    const target = codeModeResourceTarget(profile, uri, cfg);
    if (!target) {
      return { status: 200, payload: jsonRpcError(id, -32602, `Unknown resource: ${uri || "(missing uri)"}`) };
    }
    const aggregated = await getProfileAggregatedTools(profile.slug, {
      connectMissing: true,
      credential: activeCredential,
    });
    const spec = buildProfileApi(profile, aggregated.tools, aggregated.routeMap);
    const text = target.format === "json" ? spec.jsonText : spec.apiText;
    return {
      status: 200,
      payload: jsonRpcResult(id, {
        contents: [{ uri: target.uri, mimeType: target.mimeType, text }],
      }),
    };
  }
  if (method === "prompts/list") {
    return { status: 200, payload: jsonRpcResult(id, { prompts: [] }) };
  }

  return {
    status: 200,
    payload: jsonRpcError(id, -32601, `Method not found: ${method}`),
  };
}

export async function getHubStatus() {
  await ensureBootstrapped();
  const state = getState();
  const servers = await listMcpServers();
  let runningCount = 0;
  let totalTools = 0;

  const serverStatuses = servers.map((s) => {
    const rt = getServerRuntime(s.id);
    if (rt.status === "connected") runningCount++;
    const toolCount = rt.toolCount !== null ? rt.toolCount : (s.cachedTools?.length || 0);
    if (s.enabled) totalTools += toolCount;
    return {
      id: s.id,
      slug: s.slug,
      name: s.name,
      transport: s.transport,
      enabled: s.enabled,
      ...rt,
      toolCount,
    };
  });

  return {
    runningServers: runningCount,
    totalServers: servers.length,
    enabledServers: servers.filter((s) => s.enabled).length,
    activeSessions: state.sessions.size,
    sseSubscribers: [...state.sessions.values()].filter((s) => !!s.sseSend).length,
    maxStdioProcs: MAX_STDIO_PROCS,
    runningStdioProcs: countRunningStdio(),
    totalCachedTools: totalTools,
    servers: serverStatuses,
  };
}

export async function shutdownMcpHub() {
  const state = getState();
  if (state.sweepTimer) {
    clearInterval(state.sweepTimer);
    state.sweepTimer = null;
  }
  const closes = [];
  for (const [id, entry] of state.clients.entries()) {
    closes.push(entry.close().catch(() => {}));
    state.clients.delete(id);
  }
  state.sessions.clear();
  await Promise.allSettled(closes);
}

/**
 * Synchronous best-effort kill for SIGINT/SIGTERM cleanup paths.
 */
export function killAllMcpHubProcsSync() {
  const state = getState();
  if (state.sweepTimer) {
    clearInterval(state.sweepTimer);
    state.sweepTimer = null;
  }
  for (const [id, entry] of state.clients.entries()) {
    try {
      if (entry.pid) process.kill(entry.pid, "SIGTERM");
    } catch { /* ignore */ }
    try {
      entry.close().catch(() => {});
    } catch { /* ignore */ }
    state.clients.delete(id);
  }
  state.sessions.clear();
}
