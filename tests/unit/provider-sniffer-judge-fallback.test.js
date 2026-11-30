import { describe, it, expect, vi, beforeEach } from "vitest";

// Jev (primary) is dead in this scenario; a backup System One judge must answer instead
// of dropping straight to the keyword heuristic (which can never pass the install gate).
vi.mock("@/lib/db/helpers/kvStore.js", () => ({ makeKv: () => ({}) }));
vi.mock("open-sse/providers/index.js", () => ({ PROVIDERS: {} }));
vi.mock("open-sse/services/lazyRuntime.js", () => ({
  loadRuntimeDep: async () => {
    throw new Error("no playwright");
  },
}));
vi.mock("open-sse/executors/browserExecutableCheck.js", () => ({
  launchChromiumWithFallback: async () => {
    throw new Error("no chromium");
  },
  resolveSystemChromeExecutable: () => null,
}));

// Primary oc/jev-1.13-free is out of quota → getModelInfo returns null for it only.
vi.mock("@/sse/services/model.js", () => ({
  getModelInfo: async (routerModel) =>
    routerModel === "nace/drex-max" ? { provider: "nace", model: "drex-max" } : null,
}));
vi.mock("@/sse/services/auth.js", () => ({
  getProviderCredentials: async () => ({ allRateLimited: false }),
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: async (_p, c) => c,
}));

const judgeCalls = [];
vi.mock("open-sse/handlers/systemoneCore.js", () => ({
  handleSystemoneCore: async ({ modelInfo }) => {
    judgeCalls.push(modelInfo.model);
    return {
      success: true,
      response: { json: async () => ({ answers: { freeUsable: { choice: "yes", confidence: 0.82 } } }) },
    };
  },
}));

const { checkFreeUsable, passesFreeGate, JUDGE_CHAIN } = await import("../../src/lib/providerSniffer.js");

describe("free-check judge fallback", () => {
  beforeEach(() => {
    judgeCalls.length = 0;
  });

  it("primary judge first, backup judge answers when the primary is unavailable", async () => {
    const v = await checkFreeUsable(
      { id: "x", name: "X", website: "https://x.dev" },
      { evidence: "Free forever, no credit card required." }
    );
    expect(v.freeUsable).toBe("yes");
    expect(v.source).toBe("judge:nace/drex-max");
    expect(v.judgeModel).toBe("nace/drex-max");
    expect(v.confidence).toBe(0.82);
    expect(v.attempts.map((a) => a.model)).toEqual([JUDGE_CHAIN[0], JUDGE_CHAIN[1]]); // both jev lanes out of quota
    expect(v.attempts[0].error).toBe("unknown judge model oc/jev-1.13-free");
    expect(judgeCalls).toEqual(["drex-max"]);
    // A backup judge verdict is install-worthy, same as the primary.
    expect(passesFreeGate({ freeCheck: v })).toBe(true);
  });

  it("attempts every judge before falling back to the heuristic", async () => {
    const v = await checkFreeUsable(
      { id: "y" },
      { evidence: "Free forever, no credit card required.", routerModel: undefined, evidenceSource: "rea" }
    );
    expect(v.freeUsable).toBe("yes");
    // Sanity: the same call with an unusable override chain records all failures.
    const blocked = await checkFreeUsable(
      { id: "z" },
      { evidence: "Free forever, no credit card required.", routerModel: "nope/missing" }
    );
    expect(blocked.source).toBe("heuristic");
    expect(blocked.attempts).toHaveLength(1);
    expect(blocked.error).toContain("unknown judge model nope/missing");
    // Heuristic never auto-passes the gate.
    expect(passesFreeGate({ freeCheck: blocked })).toBe(false);
  });

  it("gate accepts primary (jev:) and backup (judge:) sources at >= 0.6 only", () => {
    const ok = (source, confidence) => passesFreeGate({ freeCheck: { freeUsable: "yes", source, confidence } });
    expect(ok("jev:oc/jev-1.13-free", 0.6)).toBe(true);
    expect(ok("judge:ocz/jev-1.13-free", 0.61)).toBe(true);
    expect(ok("judge:nace/drex-max", 0.59)).toBe(false);
    expect(ok("heuristic", 0.99)).toBe(false);
  });

  it("billing phrase overrides a judge yes", async () => {
    const v = await checkFreeUsable(
      { id: "w" },
      { evidence: "Add a credit card to start using the API." }
    );
    expect(v.freeUsable).toBe("no");
    expect(v.source).toBe("heuristic");
    expect(v.judgeChoice).toBe("yes");
  });
});
