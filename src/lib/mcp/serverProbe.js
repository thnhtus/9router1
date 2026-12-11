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
 *   - An HTTP/SSE server that answers with an OAuth challenge is flipped to hub-managed
 *     OAuth (authMode=hub_oauth) instead of surfacing a raw 401 to the caller.
 *
 * `deps` are injectable so this can be unit-tested without spawning anything.
 */
import { getMcpServerById, markServerHubOAuth, resolveServerAuthMode } from "@/lib/db/repos/mcpServersRepo.js";
import { ensureConnected, getServerRuntime, stopServer } from "./hubManager.js";
import { buildOAuthRequiredMessage, isOAuthChallengeError } from "./oauthProvider.js";

const SUPPORTED_TRANSPORTS = new Set(["stdio", "http", "sse", "builtin"]);
const OAUTH_CAPABLE_TRANSPORTS = new Set(["http", "sse"]);

const defaultDeps = {
  getServer: (id) => getMcpServerById(id, { includeSecrets: true }),
  getRuntime: getServerRuntime,
  ensureConnected,
  stopServer,
  markHubOAuth: (id) => markServerHubOAuth(id),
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
    error = e;
  }
  const latencyMs = Math.max(0, d.now() - startedAt);

  if (error) {
    const authChallenge = isOAuthChallengeError(error);
    if (authChallenge && OAUTH_CAPABLE_TRANSPORTS.has(transport)) {
      // Auto-tag the server so the dashboard offers "Connect OAuth" next time.
      let nextAuthMode = authMode;
      if (authMode === "none") {
        try {
          await d.markHubOAuth(serverId);
          nextAuthMode = "hub_oauth";
        } catch {
          /* best-effort: the probe result is still actionable */
        }
      }
      return {
        ok: false,
        skipped: false,
        code: "oauth_required",
        needsOAuth: true,
        authMode: nextAuthMode,
        transport,
        latencyMs,
        wasRunning,
        error: error?.message ?? String(error),
        message: buildOAuthRequiredMessage({ slug: server.slug, name: server.name }),
      };
    }
    return {
      ok: false,
      code: "connect_failed",
      transport,
      latencyMs,
      wasRunning,
      error: error?.message ?? String(error),
    };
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

