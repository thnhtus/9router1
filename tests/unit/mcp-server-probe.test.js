import { describe, it, expect, vi } from "vitest";
import { probeServerConnection } from "../../src/lib/mcp/serverProbe.js";

const httpServer = {
  id: "s1",
  slug: "github",
  name: "GitHub Copilot MCP",
  transport: "http",
  enabled: true,
  config: { url: "https://api.githubcopilot.com/mcp" },
};

function makeDeps(overrides = {}) {
  return {
    getServer: vi.fn(async () => httpServer),
    getRuntime: vi.fn(async () => ({ status: "stopped" })),
    ensureConnected: vi.fn(async () => ({ tools: [{ name: "a" }, { name: "b" }, { name: "c" }] })),
    stopServer: vi.fn(async () => ({ status: "stopped" })),
    markHubOAuth: vi.fn(async () => ({ id: "s1", config: { authMode: "hub_oauth" } })),
    // Monotonic fake clock: 10ms per call.
    now: (() => {
      let t = 1000;
      return () => (t += 10);
    })(),
    ...overrides,
  };
}

describe("probeServerConnection", () => {
  it("reports a healthy handshake and stops a server it started itself", async () => {
    const deps = makeDeps();
    const out = await probeServerConnection("s1", deps);

    expect(out).toMatchObject({
      ok: true,
      skipped: false,
      transport: "http",
      toolCount: 3,
      wasRunning: false,
      stoppedByProbe: true,
      latencyMs: 10,
    });
    expect(deps.ensureConnected).toHaveBeenCalledWith("s1");
    expect(deps.stopServer).toHaveBeenCalledWith("s1");
  });

  it("leaves an already-running server running", async () => {
    const deps = makeDeps({ getRuntime: vi.fn(async () => ({ status: "connected" })) });
    const out = await probeServerConnection("s1", deps);

    expect(out.ok).toBe(true);
    expect(out.wasRunning).toBe(true);
    expect(out.stoppedByProbe).toBe(false);
    expect(deps.stopServer).not.toHaveBeenCalled();
  });

  it("returns ok:false with the connect error instead of throwing", async () => {
    const deps = makeDeps({
      ensureConnected: vi.fn(async () => {
        throw new Error("connect ECONNREFUSED 127.0.0.1:9");
      }),
    });
    const out = await probeServerConnection("s1", deps);

    expect(out).toMatchObject({ ok: false, code: "connect_failed", error: "connect ECONNREFUSED 127.0.0.1:9" });
    expect(deps.stopServer).not.toHaveBeenCalled();
    expect(deps.markHubOAuth).not.toHaveBeenCalled();
  });

  // FR-008: an HTTP server that answers with an OAuth challenge is auto-tagged
  // as hub-managed OAuth so the dashboard can offer "Connect OAuth".
  it("auto-tags an HTTP server as hub_oauth when the handshake returns 401", async () => {
    const deps = makeDeps({
      ensureConnected: vi.fn(async () => {
        const err = new Error("HTTP 401 Unauthorized");
        err.status = 401;
        throw err;
      }),
    });
    const out = await probeServerConnection("s1", deps);

    expect(out).toMatchObject({
      ok: false,
      code: "oauth_required",
      needsOAuth: true,
      authMode: "hub_oauth",
      transport: "http",
    });
    expect(out.message).toContain('OAuth required for server "github"');
    expect(deps.markHubOAuth).toHaveBeenCalledTimes(1);
    expect(deps.markHubOAuth).toHaveBeenCalledWith("s1");
  });

  // FR-009: stdio servers keep env/header auth — never auto-tagged.
  it("does not auto-tag stdio servers even on an auth-like error", async () => {
    const deps = makeDeps({
      getServer: vi.fn(async () => ({ ...httpServer, transport: "stdio", config: { command: "node" } })),
      ensureConnected: vi.fn(async () => {
        const err = new Error("HTTP 401 Unauthorized");
        err.status = 401;
        throw err;
      }),
    });
    const out = await probeServerConnection("s1", deps);

    expect(out).toMatchObject({ ok: false, code: "connect_failed" });
    expect(deps.markHubOAuth).not.toHaveBeenCalled();
  });

  it("skips Direct-OAuth servers without touching the hub", async () => {
    const deps = makeDeps({
      getServer: vi.fn(async () => ({ ...httpServer, config: { url: "https://mcp.vercel.com", directOAuth: true } })),
    });
    const out = await probeServerConnection("s1", deps);

    expect(out).toMatchObject({ ok: true, skipped: true, reason: "direct_oauth", toolCount: 0 });
    expect(deps.ensureConnected).not.toHaveBeenCalled();
    expect(deps.stopServer).not.toHaveBeenCalled();
  });

  it("handles a missing server and an unknown transport", async () => {
    const missing = await probeServerConnection("nope", makeDeps({ getServer: vi.fn(async () => null) }));
    expect(missing).toMatchObject({ ok: false, code: "not_found" });

    const weird = await probeServerConnection(
      "s1",
      makeDeps({ getServer: vi.fn(async () => ({ ...httpServer, transport: "carrier-pigeon" })) })
    );
    expect(weird).toMatchObject({ ok: false, code: "unsupported_transport" });
  });

  it("counts zero tools when the handshake returns none", async () => {
    const out = await probeServerConnection("s1", makeDeps({ ensureConnected: vi.fn(async () => ({ tools: [] })) }));
    expect(out).toMatchObject({ ok: true, toolCount: 0 });
  });
});
