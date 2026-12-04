import { describe, it, expect, beforeEach, vi } from "vitest";

const {
  nextResponse,
  jsonResponse,
  getSettings,
  validateApiKey,
  getConsistentMachineId,
  verifyDashboardAuthToken,
} = vi.hoisted(() => {
  const nextResponse = Symbol("next");
  return {
    nextResponse,
    // ponytail: jsonResponse kept for parity with the original bun mock, even though no case asserts on it.
    jsonResponse: vi.fn((body, init) => ({ status: init?.status || 200, body })),
    getSettings: vi.fn(),
    validateApiKey: vi.fn(),
    getConsistentMachineId: vi.fn(),
    verifyDashboardAuthToken: vi.fn(),
  };
});

vi.mock("next/server", () => ({
  NextResponse: {
    next: vi.fn(() => nextResponse),
    json: jsonResponse,
    redirect: vi.fn((url) => ({ status: 307, url })),
  },
}));

vi.mock("@/lib/localDb", () => ({
  getSettings,
  validateApiKey,
}));

vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId,
}));

vi.mock("@/lib/auth/dashboardSession", () => ({
  verifyDashboardAuthToken,
}));

const { proxy } = await import("../../src/dashboardGuard.js");

const PEER_TOKEN = "skills-hub-guard-peer-token";

function localReq(pathname, headers = {}) {
  return {
    nextUrl: { pathname, searchParams: new URL(`http://localhost${pathname}`).searchParams },
    headers: new Headers({
      "x-9r-peer-token": PEER_TOKEN,
      "x-9r-real-ip": "127.0.0.1",
      host: "127.0.0.1:20128",
      ...headers,
    }),
    cookies: { get: vi.fn(() => undefined) },
    url: `http://localhost${pathname}`,
  };
}

describe("dashboardGuard /api/skills-hub security", () => {
  beforeEach(() => {
    process.env.NINEROUTER_PEER_TOKEN = PEER_TOKEN;
    getSettings.mockResolvedValue({ requireLogin: true });
    validateApiKey.mockResolvedValue(false);
    getConsistentMachineId.mockResolvedValue("cli-token-secret");
    verifyDashboardAuthToken.mockResolvedValue(false);
  });

  it("blocks remote access to /api/skills-hub/* even with valid dashboard cookie", async () => {
    verifyDashboardAuthToken.mockResolvedValue(true);
    const r1 = await proxy(localReq("/api/skills-hub/status", { "x-9r-real-ip": "198.51.100.5" }));
    const r2 = await proxy(localReq("/api/skills-hub/harnesses", { "x-9r-real-ip": "203.0.113.10" }));
    expect(r1.status).toBe(403);
    expect(r2.status).toBe(403);
  });

  it("blocks unauthenticated localhost access when requireLogin is enabled", async () => {
    verifyDashboardAuthToken.mockResolvedValue(false);
    const res = await proxy(localReq("/api/skills-hub/skills"));
    expect(res.status).toBe(403);
  });

  it("allows authenticated localhost requests and local requests when requireLogin=false", async () => {
    verifyDashboardAuthToken.mockResolvedValue(true);
    expect(await proxy(localReq("/api/skills-hub/skills"))).toBe(nextResponse);

    verifyDashboardAuthToken.mockResolvedValue(false);
    getSettings.mockResolvedValue({ requireLogin: false });
    expect(await proxy(localReq("/api/skills-hub/harnesses"))).toBe(nextResponse);
  });
});
