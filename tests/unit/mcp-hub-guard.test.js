import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  nextResponse: Symbol("next"),
  jsonResponse: vi.fn((body, init) => ({ status: init?.status || 200, body })),
  getSettings: vi.fn(),
  validateApiKey: vi.fn(),
  getConsistentMachineId: vi.fn(),
  verifyDashboardAuthToken: vi.fn(),
}));

vi.mock("next/server", () => ({
  NextResponse: {
    next: vi.fn(() => mocks.nextResponse),
    json: mocks.jsonResponse,
    redirect: vi.fn((url) => ({ status: 307, url })),
  },
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: mocks.getSettings,
  validateApiKey: mocks.validateApiKey,
}));

vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId: mocks.getConsistentMachineId,
}));

vi.mock("@/lib/auth/dashboardSession", () => ({
  verifyDashboardAuthToken: mocks.verifyDashboardAuthToken,
}));

const { proxy } = await import("../../src/dashboardGuard.js");

const PEER_TOKEN = "mcp-hub-guard-peer-token";

function makeReq(pathname, headers = {}) {
  return {
    nextUrl: { pathname, searchParams: new URL(`http://localhost${pathname}`).searchParams },
    headers: new Headers(headers),
    cookies: { get: vi.fn(() => undefined) },
    url: `http://localhost${pathname}`,
  };
}

function localReq(pathname, headers = {}) {
  return makeReq(pathname, {
    "x-9r-peer-token": PEER_TOKEN,
    "x-9r-real-ip": "127.0.0.1",
    host: "127.0.0.1:20128",
    ...headers,
  });
}

describe("dashboardGuard MCP Hub & Gateway security", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NINEROUTER_PEER_TOKEN = PEER_TOKEN;
    mocks.getSettings.mockResolvedValue({ requireLogin: true });
    mocks.validateApiKey.mockResolvedValue(false);
    mocks.getConsistentMachineId.mockResolvedValue("cli-token-secret");
    mocks.verifyDashboardAuthToken.mockResolvedValue(false);
  });

  it("allows localhost /mcp and /mcp/:profile without API key by default", async () => {
    expect(await proxy(localReq("/mcp"))).toBe(mocks.nextResponse);
    expect(await proxy(localReq("/mcp/coding"))).toBe(mocks.nextResponse);
    expect(await proxy(localReq("/api/mcp-gateway/default"))).toBe(mocks.nextResponse);
  });

  it("blocks non-loopback Origin on /mcp (DNS rebinding protection)", async () => {
    const res = await proxy(localReq("/mcp", { origin: "https://evil.example.com" }));
    expect(res.status).toBe(403);
  });

  it("blocks remote /mcp access with 403 when mcpHubAllowRemote is disabled (default)", async () => {
    mocks.validateApiKey.mockResolvedValue(true);
    const res = await proxy(
      localReq("/mcp", {
        "x-9r-real-ip": "203.0.113.10",
        authorization: "Bearer sk-valid",
      })
    );
    expect(res.status).toBe(403);
  });

  it("blocks tunnel/proxy /mcp access when mcpHubAllowRemote is disabled", async () => {
    const res = await proxy(localReq("/mcp", { "x-9r-via-proxy": "1" }));
    expect(res.status).toBe(403);
  });

  it("allows remote /mcp access ONLY when mcpHubAllowRemote=true AND API key is valid", async () => {
    mocks.getSettings.mockResolvedValue({ requireLogin: true, mcpHubAllowRemote: true });

    const missingKey = await proxy(localReq("/mcp", { "x-9r-real-ip": "203.0.113.10" }));
    expect(missingKey.status).toBe(401);

    mocks.validateApiKey.mockResolvedValue(true);
    const withKey = await proxy(
      localReq("/mcp", {
        "x-9r-real-ip": "203.0.113.10",
        authorization: "Bearer sk-valid-key",
      })
    );
    expect(withKey).toBe(mocks.nextResponse);
  });

  it("enforces local API key when mcpHubRequireApiKeyLocal=true", async () => {
    mocks.getSettings.mockResolvedValue({ requireLogin: true, mcpHubRequireApiKeyLocal: true });

    const withoutKey = await proxy(localReq("/mcp"));
    expect(withoutKey.status).toBe(401);

    mocks.validateApiKey.mockResolvedValue(true);
    const withKey = await proxy(localReq("/mcp", { authorization: "Bearer sk-local" }));
    expect(withKey).toBe(mocks.nextResponse);
  });

  it("strictly restricts /api/mcp-hub/* admin CRUD to local-only + authenticated", async () => {
    // Remote caller rejected even with valid dashboard cookie
    mocks.verifyDashboardAuthToken.mockResolvedValue(true);
    const remoteAdmin = await proxy(localReq("/api/mcp-hub/servers", { "x-9r-real-ip": "198.51.100.5" }));
    expect(remoteAdmin.status).toBe(403);

    // Localhost without auth rejected when requireLogin=true
    mocks.verifyDashboardAuthToken.mockResolvedValue(false);
    const unauthLocal = await proxy(localReq("/api/mcp-hub/servers"));
    expect(unauthLocal.status).toBe(403);

    // Localhost with valid dashboard auth allowed
    mocks.verifyDashboardAuthToken.mockResolvedValue(true);
    const authLocal = await proxy(localReq("/api/mcp-hub/servers"));
    expect(authLocal).toBe(mocks.nextResponse);
  });
});
