/**
 * Probe the connection of a single MCP server.
 *
 * Verifies that the server can be reached and lists its tools, returning
 * latency + tool count so the UI can show a health snapshot per server.
 *
 * Side-effect discipline:
 *   - A server that was already running stays running (its tool cache is refreshed).
 *   - A server that was stopped is disconnected again after the probe, so a
 *     test never leaves a new process/socket alive.
 *   - Direct-OAuth servers are skipped (their handshake happens in a harness popup).
 *
 * `deps` are injectable so this can be unit-tested without spawning anything.
 */
import { getMcpServerById, resolveServerAuthMode } from "@/lib/db/repos/mcpServersRepo.js";
import { ensureConnected, getServerRuntime, stopServer } from "./hubManager.js";

const SUPPORTED_TRANSPORTS = new Set(["stdio", "http", "sse", "builtin"]);

const defaultDeps = {
  getServer: (id) => getMcpServerById(id, { includeSecrets: true }),
  getRuntime: getServerRuntime,
  ensureConnected,
  stopServer,
  now: () => Date.now(),
};

export async function probeServerConnection(serverId, deps = {}) {
  const d = { ...defaultDeps, ...deps };

  let server;
  try {
    server = await d.getServer(serverId);
  } catch (e) {
    return { ok: false, code: "lookup_failed", error: e?.message ?? String(e) };
  }
  if (!server) return { ok: false, code: "not_found", error: "Server not found" };

  const transport = server.transport;
  const authMode = resolveServerAuthMode(server.config);
  if (authMode === "direct_oauth") {
    return {
      ok: true,
      skipped: true,
      reason: "direct_oauth",
      transport,
      toolCount: 0,
      latencyMs: 0,
      message: "Direct OAuth — connection is established inside each harness, not the Hub.",
    };
  }
  if (!SUPPORTED_TRANSPORTS.has(transport)) {
    return { ok: false, code: "unsupported_transport", transport, error: `Unsupported transport: ${transport}` };
  }

  let runtime = null;
  try {
    runtime = await d.getRuntime(serverId);
  } catch {
    runtime = null;
  }
  const wasRunning = runtime?.status === "connected";

  const startedAt = d.now();
  let client = null;
  let error = null;
  try {
    client = await d.ensureConnected(serverId);
  } catch (e) {
    error = e?.message ?? String(e);
  }
  const latencyMs = Math.max(0, d.now() - startedAt);

  if (error) {
    return { ok: false, code: "connect_failed", transport, latencyMs, wasRunning, error };
  }

  // connect() already ran initialize + tools/list, so client.tools is fresh.
  const toolCount = Array.isArray(client?.tools) ? client.tools.length : 0;

  // Leave the runtime exactly as we found it: stopped servers go back to stopped.
  let stoppedByProbe = false;
  if (!wasRunning) {
    try {
      await d.stopServer(serverId);
      stoppedByProbe = true;
    } catch {
      /* best-effort: probe result is still valid */
    }
  }

  return {
    ok: true,
    skipped: false,
    transport,
    latencyMs,
    toolCount,
    wasRunning,
    stoppedByProbe,
  };
}

