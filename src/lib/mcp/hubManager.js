// Centralized MCP Hub Manager — singleton stored on globalThis so Next.js route handlers
// and HMR reloads share upstream processes, session state, and SSE notification channels.

import crypto from "node:crypto";
import {
  listMcpServers,
  getMcpServerById,
  updateMcpServerRuntimeState,
  ensureBuiltinMemoryServer,
} from "@/lib/db/repos/mcpServersRepo.js";
import {
  getMcpProfileBySlug,
  ensureDefaultMcpProfile,
} from "@/lib/db/repos/mcpProfilesRepo.js";
import { bumpMcpCalls } from "@/lib/db/repos/mcpCallRepo.js";
import { UpstreamMcpClient } from "./upstreamClient.js";
import { resolveProfileServers, aggregateProfileTools } from "./toolNaming.js";
import { filterToolResult } from "./outputFilter.js";

const G_KEY = "__9routerMcpHub";
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const IDLE_SWEEP_INTERVAL_MS = 30000;
const SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2h idle session expiry
const MAX_STDIO_PROCS = Math.max(Number(process.env.MCP_HUB_MAX_STDIO_PROCS) || 20, 1);

function getState() {
  if (!globalThis[G_KEY]) {
    globalThis[G_KEY] = {
      bootstrapped: false,
      clients: new Map(),         // serverId -> UpstreamMcpClient
      connectPromises: new Map(), // serverId -> Promise<UpstreamMcpClient>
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
    // 2. Evict stale downstream sessions without an active SSE stream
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
export async function ensureConnected(serverId) {
  const state = getState();
  const existing = state.clients.get(serverId);
  if (existing && existing.status === "connected") {
    existing.lastUsedAt = Date.now();
    return existing;
  }
  if (state.connectPromises.has(serverId)) {
    return state.connectPromises.get(serverId);
  }

  const p = (async () => {
    const record = await getMcpServerById(serverId, { includeSecrets: true });
    if (!record) throw new Error(`MCP server not found: ${serverId}`);
    if (record.config?.directOAuth) {
      throw new Error(`"${record.name}" is configured as Direct OAuth and authenticates directly in each harness (not through 9Router Hub)`);
    }

    if (record.transport === "stdio" && countRunningStdio() >= MAX_STDIO_PROCS) {
      throw new Error(`Maximum concurrent stdio MCP servers (${MAX_STDIO_PROCS}) reached`);
    }

    // Close any stale error/stopped entry before recreating
    if (existing) {
      await existing.close().catch(() => {});
    }

    const client = new UpstreamMcpClient(record, {
      onClose: () => {
        // Keep entry in map so stderrLog and status='stopped' remain inspectable
      },
      onError: (msg) => {
        updateMcpServerRuntimeState(serverId, { lastError: msg }).catch(() => {});
      },
    });
    state.clients.set(serverId, client);

    try {
      const tools = await client.connect();
      await updateMcpServerRuntimeState(serverId, {
        cachedTools: tools,
        lastError: null,
        lastConnectedAt: new Date().toISOString(),
      }).catch(() => {});
      return client;
    } catch (err) {
      await updateMcpServerRuntimeState(serverId, {
        lastError: err.message,
      }).catch(() => {});
      throw err;
    }
  })();

  state.connectPromises.set(serverId, p);
  try {
    return await p;
  } finally {
    state.connectPromises.delete(serverId);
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
  const entry = state.clients.get(serverId);
  if (entry) {
    await entry.close();
    state.clients.delete(serverId);
  }
  notifyToolsChanged();
  return { status: "stopped" };
}

export async function restartServer(serverId) {
  await stopServer(serverId);
  return startServer(serverId);
}

export async function refreshServerTools(serverId) {
  const client = await ensureConnected(serverId);
  const tools = await client.refreshTools();
  await updateMcpServerRuntimeState(serverId, {
    cachedTools: tools,
    lastError: null,
    lastConnectedAt: new Date().toISOString(),
  }).catch(() => {});
  notifyToolsChanged();
  return { tools, status: client.status };
}

// ─── Downstream Sessions & SSE Notifications ─────────────────────────────────

export function createSession(profileSlug) {
  const state = getState();
  const id = crypto.randomUUID();
  const now = Date.now();
  const sess = {
    id,
    profileSlug: profileSlug || "default",
    createdAt: now,
    lastSeenAt: now,
    sseSend: null,
  };
  state.sessions.set(id, sess);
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

export async function getProfileAggregatedTools(profileSlug, { connectMissing = true } = {}) {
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
          const client = await ensureConnected(server.id);
          return { server, profileToolFilter, tools: client.tools };
        } catch (err) {
          errors.push({ serverId: server.id, slug: server.slug, error: err.message });
          // Fall back to empty tools when upstream is unreachable so callers don't try to call dead tools
          return { server, profileToolFilter, tools: [] };
        }
      }
      const live = getState().clients.get(server.id);
      const tools = live?.status === "connected" ? live.tools : server.cachedTools || [];
      return { server, profileToolFilter, tools };
    })
  );

  const { tools, routeMap } = aggregateProfileTools(entries);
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
export async function handleJsonRpcMessage(profileSlug, msg, { sessionId = null } = {}) {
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
    const sess = sessionId && getSession(sessionId) ? getSession(sessionId) : createSession(profile.slug);

    return {
      status: 200,
      newSessionId: sess.id,
      payload: jsonRpcResult(id, {
        protocolVersion,
        capabilities: {
          tools: { listChanged: true },
        },
        serverInfo: {
          name: profile.isDefault ? "9router-mcp-hub" : `9router-mcp-hub:${profile.slug}`,
          version: "1.0.0",
        },
      }),
    };
  }

  if (sessionId) {
    const sess = getSession(sessionId);
    if (!sess) {
      return {
        status: 404,
        payload: jsonRpcError(id, -32000, "MCP session expired or unknown; please re-initialize"),
      };
    }
  }

  if (method === "ping") {
    return { status: 200, payload: jsonRpcResult(id, {}) };
  }

  if (method === "tools/list") {
    const { tools } = await getProfileAggregatedTools(profile.slug, { connectMissing: true });
    return { status: 200, payload: jsonRpcResult(id, { tools }) };
  }

  if (method === "tools/call") {
    const toolName = params?.name;
    const args = params?.arguments && typeof params.arguments === "object" ? params.arguments : {};
    if (!toolName || typeof toolName !== "string") {
      return { status: 200, payload: jsonRpcError(id, -32602, "Invalid params: tool name required") };
    }

    const { routeMap } = await getProfileAggregatedTools(profile.slug, { connectMissing: true });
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

    try {
      const client = await ensureConnected(target.server.id);
      const rawResult = await client.callTool(target.originalName, args);
      const filtered = filterToolResult(rawResult, {
        enabled: target.server.options?.smartFilterOutput !== false,
        maxOutputChars: target.server.options?.maxOutputChars || 50000,
      });

      // Record call metric into existing mcpCallHourly table (fire-and-forget)
      bumpMcpCalls(new Map([[`${target.server.slug}\n${target.originalName}`, 1]]));

      return { status: 200, payload: jsonRpcResult(id, filtered) };
    } catch (err) {
      return {
        status: 200,
        payload: jsonRpcResult(id, {
          content: [{ type: "text", text: `Upstream "${target.server.slug}" error: ${err.message}` }],
          isError: true,
        }),
      };
    }
  }

  // Optional MCP methods return empty collections cleanly for clients that probe them
  if (method === "resources/list") {
    return { status: 200, payload: jsonRpcResult(id, { resources: [] }) };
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
