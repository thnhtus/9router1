import { vi, describe, it, expect, beforeEach } from "vitest";

const silentLog = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function okJson(content) {
  return jsonResponse({ choices: [{ message: { role: "assistant", content } }] }, 200);
}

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

function partialThenError(partialText, { errorAfterMs = 15, toolCall = false } = {}) {
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        const delta = toolCall
          ? { tool_calls: [{ index: 0, id: "t1", type: "function", function: { name: "run", arguments: "{" } }] }
          : { content: partialText };
        controller.enqueue(enc.encode(sseChunk({ choices: [{ delta, finish_reason: null }] })));
        setTimeout(() => {
          try { controller.error(new Error("upstream dropped")); } catch { /* ignore */ }
        }, errorAfterMs);
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } }
  );
}

let uniqSeq = 0;
const uniqName = (base) => `${base}-${++uniqSeq}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

let handleComboChat, handleFusionChat, handleOrchestrateChat, getComboFairness, getSemaphoreStats;

beforeEach(async () => {
  vi.resetModules();
  const mod = await import("../../open-sse/services/combo.js");
  const sem = await import("../../open-sse/services/modelSemaphore.js");
  handleComboChat = mod.handleComboChat;
  handleFusionChat = mod.handleFusionChat;
  handleOrchestrateChat = mod.handleOrchestrateChat;
  getComboFairness = mod.getComboFairness;
  getSemaphoreStats = sem.getSemaphoreStats;
});

describe("US1 - fusion judge failover", () => {
  it("judge 503 → failover to a panel model and answer succeeds", async () => {
    const name = uniqName("us1-judge");
    const calls = [];
    const handleSingleModel = vi.fn(async (_b, m) => {
      calls.push(m);
      if (m === "p/judge") return jsonResponse({ error: { message: "judge down" } }, 503);
      return okJson(`answer-by-${m}`);
    });

    const res = await handleFusionChat({
      body: { messages: [{ role: "user", content: "Q" }] },
      models: ["p/a", "p/b"],
      judgeModel: "p/judge",
      handleSingleModel,
      log: silentLog,
      comboName: name,
    });
    const body = await res.text();
    expect(calls).toContain("p/judge");
    expect(calls.some((m) => m === "p/a" || m === "p/b")).toBe(true);
    expect(body).toContain("answer-by-");
  });

  it("all panel models fail with requestScoped → surfaces that 4xx (not a masked 5xx)", async () => {
    const name = uniqName("us1-allfail");
    const handleSingleModel = vi.fn(async () =>
      jsonResponse({ error: { message: "invalid schema for this request" } }, 400)
    );

    const res = await handleFusionChat({
      body: { messages: [{ role: "user", content: "Q" }] },
      models: ["p/a", "p/b"],
      handleSingleModel,
      log: silentLog,
      comboName: name,
    });
    expect(res.status).toBe(400);
  });

  it("all panel models fail with 429 → retryAfter is surfaced", async () => {
    const name = uniqName("us1-retry");
    const handleSingleModel = vi.fn(async () =>
      jsonResponse({ error: { message: "rate limited", retryAfter: new Date(Date.now() + 60_000).toISOString() } }, 429)
    );

    const res = await handleFusionChat({
      body: { messages: [{ role: "user", content: "Q" }] },
      models: ["p/a", "p/b"],
      handleSingleModel,
      log: silentLog,
      comboName: name,
    });
    const body = await res.clone().json();
    expect(res.status).toBe(429);
    expect(body.error.retryAfter).toBeDefined();
  });

  it("single survivor still answers (routed through combo)", async () => {
    const name = uniqName("us1-lone");
    // p/ok is not in the panel so it isn't called as panel; panel is ok+bad. bad fails, ok succeeds as panel.
    const handleSingleModel = vi.fn(async (_b, m) => {
      if (m === "p/bad") return jsonResponse({ error: { message: "x" } }, 503);
      return jsonResponse({ choices: [{ message: { content: "lone" } }] }, 200);
    });
    const res = await handleFusionChat({
      body: { messages: [{ role: "user", content: "Q" }] },
      models: ["p/ok", "p/bad"],
      handleSingleModel,
      log: silentLog,
      comboName: name,
    });
    const text = await res.text();
    expect(text).toContain("lone");
  });
});

describe("US1 - orchestrate planner/worker/synthesis failover", () => {
  const plan = JSON.stringify({
    subtasks: [
      { title: "A", worker: "p/w1", instruction: "do a" },
      { title: "B", worker: "p/w2", instruction: "do b" },
    ],
  });

  it("planner 503 → fallback via combo (workers are tried)", async () => {
    const name = uniqName("us1-planner");
    const calls = [];
    const handleSingleModel = vi.fn(async (_b, m) => {
      calls.push(m);
      if (m === "p/planner") return jsonResponse({ error: { message: "planner down" } }, 503);
      return okJson("fallback-answer");
    });

    const res = await handleOrchestrateChat({
      body: { messages: [{ role: "user", content: "plan it" }] },
      models: ["p/w1", "p/w2"],
      plannerModel: "p/planner",
      handleSingleModel,
      log: silentLog,
      comboName: name,
    });
    expect(res.ok).toBe(true);
    expect(calls.some((m) => m === "p/w1" || m === "p/w2")).toBe(true);
  });

  it("all workers fail → fallback via combo", async () => {
    const name = uniqName("us1-workers");
    const handleSingleModel = vi.fn(async (b, m) => {
      const last = JSON.stringify(b?.messages?.at?.(-1)?.content || "");
      if (m === "p/planner" && last.includes("PLANNER")) return okJson(plan);
      if (m === "p/w1" || m === "p/w2") return jsonResponse({ error: { message: "worker fail" } }, 500);
      return okJson("final-fallback");
    });

    const res = await handleOrchestrateChat({
      body: { messages: [{ role: "user", content: "plan it" }] },
      models: ["p/w1", "p/w2"],
      plannerModel: "p/planner",
      handleSingleModel,
      log: silentLog,
      comboName: name,
    });
    expect(res.ok).toBe(true);
    expect(await res.text()).toContain("final-fallback");
  });

  it("planner synthesis 503 → synthesis fails over to a worker", async () => {
    const name = uniqName("us1-synth");
    const handleSingleModel = vi.fn(async (b, m) => {
      const last = JSON.stringify(b?.messages?.at?.(-1)?.content || "");
      const isPlan = m === "p/planner" && last.includes("PLANNER");
      const isSynthesis = last.includes("WORKER RESULTS");
      if (isPlan) return okJson(plan);
      if (isSynthesis && m === "p/planner") return jsonResponse({ error: { message: "synth down" } }, 503);
      if (isSynthesis) return okSse(`synthesized-by-${m}`);
      return okJson(`result-${m}`);
    });

    const res = await handleOrchestrateChat({
      body: { messages: [{ role: "user", content: "plan it" }] },
      models: ["p/w1", "p/w2"],
      plannerModel: "p/planner",
      handleSingleModel,
      log: silentLog,
      comboName: name,
    });
    expect(await res.text()).toContain("synthesized-by-");
  });
});

describe("US2 - core failover edge cases", () => {
  it("peek throw on model 1 → continue to model 2", async () => {
    const name = uniqName("us2-peek");
    const calls = [];
    const handleSingleModel = vi.fn(async (_b, m) => {
      calls.push(m);
      if (m === "p/bad") {
        // Minimal Response-like whose body getter explodes inside peek.
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "text/event-stream" }),
          get body() { throw new Error("peek boom"); },
        };
      }
      return okSse("second-ok");
    });

    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["p/bad", "p/good"],
      handleSingleModel,
      log: silentLog,
      comboName: name,
      comboStrategy: "fallback",
    });
    const text = await res.text();
    expect(calls).toEqual(["p/bad", "p/good"]);
    expect(text).toContain("second-ok");
  });

  it("peek throw on the final model returns a clean empty SSE", async () => {
    const name = uniqName("us2-peek-last");
    const handleSingleModel = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "text/event-stream" }),
      get body() { throw new Error("peek boom"); },
    }));

    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["p/only"],
      handleSingleModel,
      log: silentLog,
      comboName: name,
      comboStrategy: "fallback",
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("data: [DONE]\n\n");
  });

  it("503 failover completes well under 100ms (no 5s sleep)", async () => {
    const name = uniqName("us2-503");
    const handleSingleModel = vi.fn(async (_b, m) => {
      if (m === "p/a") return jsonResponse({ error: { message: "overloaded", code: "model_overloaded" } }, 503);
      return okSse("served-by-b");
    });

    const t0 = Date.now();
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["p/a", "p/b"],
      handleSingleModel,
      log: silentLog,
      comboName: name,
      comboStrategy: "fallback",
    });
    const text = await res.text();
    const elapsed = Date.now() - t0;
    expect(text).toContain("served-by-b");
    expect(elapsed).toBeLessThan(100);
  });

  it("requestScoped 400 does not bump fail/errSeq for that member", async () => {
    const name = uniqName("us2-scope");
    const handleSingleModel = vi.fn(async (_b, m) => {
      if (m === "p/bad") return jsonResponse({ error: { message: "unsupported parameter" } }, 400);
      return okSse("fine");
    });

    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["p/bad", "p/good"],
      handleSingleModel,
      log: silentLog,
      comboName: name,
      comboStrategy: "fallback",
    });
    await res.text();
    const member = getComboFairness(name)?.members?.get("p/bad");
    expect(member?.fail ?? 0).toBe(0);
    expect(member?.errSeq ?? null).toBeNull();
  });

  it("all models fail → status & message come from one representative attempt", async () => {
    const name = uniqName("us2-rep");
    const handleSingleModel = vi.fn(async (_b, m) => {
      if (m === "p/a") return jsonResponse({ error: { message: "a-down" } }, 502);
      return jsonResponse({ error: { message: "b-down" } }, 429);
    });

    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["p/a", "p/b"],
      handleSingleModel,
      log: silentLog,
      comboName: name,
      comboStrategy: "fallback",
    });
    const body = await res.clone().json();
    // Representative pairing: status and message must describe the SAME attempt.
    expect(res.status).toBe(429);
    expect(body.error.message).toContain("p/b");
  });
});

describe("US3 - client signal, per-attempt timeout, hedging", () => {
  it("client signal already aborted → 499, no model call, no health penalty", async () => {
    const name = uniqName("us3-abort");
    const ac = new AbortController();
    ac.abort();
    const handleSingleModel = vi.fn();

    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["p/a", "p/b"],
      handleSingleModel,
      log: silentLog,
      comboName: name,
      signal: ac.signal,
    });
    expect(res.status).toBe(499);
    expect(handleSingleModel).not.toHaveBeenCalled();
    expect(getComboFairness(name)?.members?.size ?? 0).toBe(0);
  });

  it("attemptTimeoutMs aborts a hung model (never sends a byte) → next model serves", async () => {
    const name = uniqName("us3-timeout");
    const handleSingleModel = vi.fn((_b, m, sig) => {
      if (m !== "p/hung") return Promise.resolve(okSse("rescued"));
      // Model a real fetch: the body errors when the attempt signal aborts.
      const body = new ReadableStream({
        start(controller) {
          sig?.addEventListener?.("abort", () => {
            // Close (not error) so a superseded/cancelled branch doesn't leak an
            // unhandled stream rejection while nobody is reading it.
            try { controller.close(); } catch { /* already closed */ }
          });
        },
      });
      return Promise.resolve(new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }));
    });

    const t0 = Date.now();
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["p/hung", "p/ok"],
      handleSingleModel,
      log: silentLog,
      comboName: name,
      comboStrategy: "fallback",
      attemptTimeoutMs: 120,
    });
    expect(await res.text()).toContain("rescued");
    expect(Date.now() - t0).toBeLessThan(2000);
  }, 15000);

  it("hedgeDelayMs races the next model and aborts the slower branch", async () => {
    const name = uniqName("us3-hedge");
    const signals = {};
    const handleSingleModel = vi.fn((_b, m, sig) => {
      signals[m] = sig;
      const delay = m === "p/fast" ? 10 : 400;
      return new Promise((resolve) => setTimeout(() => resolve(okSse(m === "p/fast" ? "FAST" : "SLOW")), delay));
    });

    const t0 = Date.now();
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["p/slow", "p/fast"],
      handleSingleModel,
      log: silentLog,
      comboName: name,
      comboStrategy: "fallback",
      hedgeDelayMs: 25,
    });
    const text = await res.text();
    expect(text).toContain("FAST");
    expect(Date.now() - t0).toBeLessThan(250);
    expect(signals["p/slow"]?.aborted).toBe(true);
  });

  it("round-robin semaphore slot of the losing hedge branch is released", async () => {
    const name = uniqName("us3-sem");
    const handleSingleModel = vi.fn((_b, m) => Promise.resolve(okSseSlow(m === "p/fast" ? "FAST" : "SLOW", m === "p/fast" ? 5 : 120)));

    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["p/slow", "p/fast"],
      handleSingleModel,
      log: silentLog,
      comboName: name,
      comboStrategy: "round-robin",
      maxConcurrency: 1,
      hedgeDelayMs: 10,
    });
    await res.text();
    await new Promise((r) => setTimeout(r, 300));
    expect(getSemaphoreStats("p/slow").running).toBe(0);
  }, 15000);
});

describe("US4 - mid-stream failure recovery", () => {
  it("midStreamRecovery ON: partial prose drop continues on model 2", async () => {
    const name = uniqName("us4-on");
    const calls = [];
    const handleSingleModel = vi.fn((_b, m) => {
      calls.push(m);
      if (m === "p/one") return partialThenError("Hello ");
      return okSse("world");
    });

    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["p/one", "p/two"],
      handleSingleModel,
      log: silentLog,
      comboName: name,
      comboStrategy: "fallback",
      midStreamRecovery: true,
    });
    const text = await res.text();
    expect(calls).toContain("p/two");
    expect(text).toContain("Hello");
    expect(text).toContain("world");
  });

  it("midStreamRecovery ON but tool_calls already emitted → no continuation", async () => {
    const name = uniqName("us4-tools");
    const calls = [];
    const handleSingleModel = vi.fn((_b, m) => {
      calls.push(m);
      if (m === "p/one") return partialThenError("", { toolCall: true });
      return okSse("SHOULD-NOT-ARRIVE");
    });

    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["p/one", "p/two"],
      handleSingleModel,
      log: silentLog,
      comboName: name,
      comboStrategy: "fallback",
      midStreamRecovery: true,
    });
    const text = await res.text();
    expect(calls).not.toContain("p/two");
    expect(text).not.toContain("SHOULD-NOT-ARRIVE");
  });

  it("midStreamRecovery OFF → clean terminal + health failure recorded", async () => {
    const name = uniqName("us4-off");
    const calls = [];
    const handleSingleModel = vi.fn((_b, m) => {
      calls.push(m);
      if (m === "p/one") return partialThenError("Hello ");
      return okSse("SHOULD-NOT-ARRIVE");
    });

    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["p/one", "p/two"],
      handleSingleModel,
      log: silentLog,
      comboName: name,
      comboStrategy: "fallback",
      midStreamRecovery: false,
    });
    const text = await res.text();
    expect(calls).not.toContain("p/two");
    expect(text).toContain("[DONE]");
    expect(getComboFairness(name)?.members?.get("p/one")?.fail ?? 0).toBeGreaterThan(0);
  });
});

function okSseSlow(text, ms) {
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(c) {
        setTimeout(() => {
          c.enqueue(enc.encode(sseChunk({ choices: [{ delta: { content: text }, finish_reason: null }] })));
          c.enqueue(enc.encode(sseChunk({ choices: [{ delta: {}, finish_reason: "stop" }] })));
          c.enqueue(enc.encode("data: [DONE]\n\n"));
          c.close();
        }, ms);
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } }
  );
}