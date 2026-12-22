/**
 * Spec 040 US1 regression: group-aware fallback must run on EVERY fail path
 * (timeout / transport-exception / request-scoped HTTP error), not only the
 * HTTP !ok branch. When the same-group peer is queued later in the rotation
 * (e.g. [A, C, B] with B equivalent to A), it is promoted ahead of the
 * different-group member C. Client abort still returns 499 with no injection.
 *
 * The pure decision logic (resolveFallback) is covered in
 * combo-group-fallback.test.js; this file drives handleComboChat end-to-end.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// A and B share capability signature + context tier (same groupKey); C differs.
const CAPS = {
  "p/a": { vision: false, reasoning: true, tools: true, search: false, contextWindow: 200000, maxOutput: 4096 },
  "p/b": { vision: false, reasoning: true, tools: true, search: false, contextWindow: 200000, maxOutput: 4096 },
  "p/c": { vision: false, reasoning: false, tools: false, search: false, contextWindow: 128000, maxOutput: 1024 },
};

vi.mock("open-sse/providers/capabilities.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getCapabilitiesForModel: vi.fn((provider, model) =>
      CAPS[`${provider}/${model}`] ||
      actual?.getCapabilitiesForModel?.(provider, model) ||
      { vision: false, reasoning: false, tools: false, search: false, contextWindow: 128000, maxOutput: 1024 }),
  };
});

vi.mock("../../src/lib/llmStats.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    readCatalog: vi.fn(() => ({ models: [] })),
    matchCatalog: vi.fn(() => null),
    costTier: vi.fn(() => "unknown"),
  };
});

import { handleComboChat, __resetGlobalComboMemberState } from "../../open-sse/services/combo.js";

beforeEach(() => { __resetGlobalComboMemberState(); });

const silentLog = { info() {}, warn() {}, error() {}, debug() {} };
let seq = 0;
const uniq = (p) => `${p}-${++seq}-${Date.now().toString(36)}`;

function sseChunk(payload) {
  return `data: ${JSON.stringify(payload)}\n\n`;
}
function okSse(text) {
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(c) {
        c.enqueue(enc.encode(sseChunk({ choices: [{ delta: { content: text }, finish_reason: null }] })));
        c.enqueue(enc.encode(sseChunk({ choices: [{ delta: {}, finish_reason: "stop" }] })));
        c.enqueue(enc.encode("data: [DONE]\n\n"));
        c.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } }
  );
}
// A model that sends no bytes and only settles when the attempt signal aborts.
function hungResponse(sig) {
  const body = new ReadableStream({
    start(controller) {
      sig?.addEventListener?.("abort", () => {
        try { controller.close(); } catch { /* already closed */ }
      });
    },
  });
  return Promise.resolve(new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }));
}

const baseOpts = (over = {}) => ({
  body: { messages: [{ role: "user", content: "hi" }] },
  models: ["p/a", "p/c", "p/b"],
  log: silentLog,
  comboStrategy: "fallback",
  ...over,
});

describe("US1 - group fallback on timeout/transport paths (spec 040)", () => {
  it("timeout on A promotes same-group peer B before different-group C", async () => {
    const calls = [];
    const handleSingleModel = vi.fn((_b, m, sig) => {
      calls.push(m);
      if (m === "p/a") return hungResponse(sig);
      if (m === "p/b") return Promise.resolve(okSse("PEER-B-OK"));
      return Promise.resolve(okSse("WRONG-C"));
    });

    const res = await handleComboChat(baseOpts({
      comboName: uniq("gfb-to"),
      handleSingleModel,
      attemptTimeoutMs: 100,
    }));

    const text = await res.text();
    expect(text).toContain("PEER-B-OK");
    expect(calls).toContain("p/b");
    // B is promoted ahead of C; once B succeeds, C is never reached.
    expect(calls).not.toContain("p/c");
    expect(calls.indexOf("p/b")).toBeLessThan(calls.indexOf("p/c") === -1 ? Number.MAX_SAFE_INTEGER : calls.indexOf("p/c"));
  }, 15000);

  it("transport exception on A promotes B before C", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (_b, m) => {
      calls.push(m);
      if (m === "p/a") throw new Error("socket reset by peer");
      if (m === "p/b") return okSse("PEER-B-OK");
      return okSse("WRONG-C");
    });

    const res = await handleComboChat(baseOpts({
      comboName: uniq("gfb-ex"),
      handleSingleModel,
    }));

    const text = await res.text();
    expect(text).toContain("PEER-B-OK");
    expect(calls).toEqual(["p/a", "p/b"]);
  });

  it("client abort returns 499 and never calls a model or injects", async () => {
    const ac = new AbortController();
    ac.abort();
    const handleSingleModel = vi.fn();

    const res = await handleComboChat(baseOpts({
      comboName: uniq("gfb-ab"),
      handleSingleModel,
      signal: ac.signal,
    }));

    expect(res.status).toBe(499);
    expect(handleSingleModel).not.toHaveBeenCalled();
  });
});
