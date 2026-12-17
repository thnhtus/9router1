import { describe, it, expect, vi } from "vitest";

import { handlePlanExecuteChat, PANEL_CONTINUATION } from "../../open-sse/services/combo.js";
import { listComboTraces } from "../../open-sse/services/comboTrace.js";
import { SKIP_RESPONSE_CACHE, shouldBypassResponseCache } from "../../open-sse/services/responseCache.js";

const log = { info: () => {}, warn: () => {}, debug: () => {} };

function okResponse(content) {
  const json = { choices: [{ message: { role: "assistant", content } }] };
  const make = () => ({ ok: true, status: 200, clone: make, json: async () => json });
  return make();
}

function errResponse(status = 500, message = "upstream error") {
  const json = { error: { message } };
  const make = () => ({ ok: false, status, clone: make, json: async () => json });
  return make();
}

describe("plan-execute combo", () => {
  it("calls brain to think/plan first (no tools, stream=false), then passes plan to worker (preserving tools & stream)", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (body, model, isPanel) => {
      calls.push({ body, model, isPanel });
      if (model === "brain") return okResponse("1. Inspect auth.js\n2. Fix token check\n3. Run tests");
      return okResponse("Implemented fix");
    });

    const reqBody = {
      stream: true,
      tools: [{ type: "function", function: { name: "read_file" } }],
      tool_choice: "auto",
      messages: [{ role: "user", content: "Fix the auth bug" }],
    };

    const res = await handlePlanExecuteChat({
      body: reqBody,
      models: ["worker", "council", "brain"],
      handleSingleModel,
      log,
      comboName: "auto",
    });

    expect(res.ok).toBe(true);
    expect(calls.map((c) => c.model)).toEqual(["brain", "worker"]);

    // Brain planning call: isPanel=true, stream=false, tools stripped, planning prompt appended
    expect(calls[0].isPanel).toBe(true);
    expect(calls[0].body.stream).toBe(false);
    expect(calls[0].body.tools).toBeUndefined();
    expect(calls[0].body.tool_choice).toBeUndefined();
    expect(calls[0].body.messages.at(-1).content).toContain("BRAIN");

    // Worker execution call: isPanel=false, stream & tools preserved, brain plan injected
    expect(calls[1].isPanel).toBe(false);
    expect(calls[1].body.stream).toBe(true);
    expect(calls[1].body.tools).toEqual(reqBody.tools);
    expect(calls[1].body.tool_choice).toBe("auto");
    expect(calls[1].body.messages.at(-1).content).toContain("EXECUTION PLAN FROM BRAIN");
    expect(calls[1].body.messages.at(-1).content).toContain("1. Inspect auth.js");
  });

  it("skips brain planning on tool-result continuation turns and calls worker directly", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (body, model, isPanel) => {
      calls.push({ model, isPanel });
      return okResponse("continued");
    });

    const res = await handlePlanExecuteChat({
      body: {
        messages: [
          { role: "user", content: "Fix the auth bug" },
          { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "read_file", input: {} }] },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "file contents" }] },
        ],
      },
      models: ["worker", "council", "brain"],
      handleSingleModel,
      log,
      comboName: "auto",
    });

    expect(res.ok).toBe(true);
    expect(calls).toEqual([{ model: "worker", isPanel: false }]);
  });

  it("falls back to calling worker directly when brain fails or returns empty", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (body, model) => {
      calls.push({ model, lastMsg: body.messages.at(-1).content });
      if (model === "brain") return errResponse(503, "brain overloaded");
      return okResponse("worker handled it");
    });

    const res = await handlePlanExecuteChat({
      body: { messages: [{ role: "user", content: "Build feature X" }] },
      models: ["worker", "council", "brain"],
      handleSingleModel,
      log,
      comboName: "auto",
    });

    expect(res.ok).toBe(true);
    expect(calls.map((c) => c.model)).toEqual(["brain", "worker"]);
    expect(calls[1].lastMsg).toBe("Build feature X");
  });

  it("fails over to the next non-planner model if primary worker fails", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (body, model) => {
      calls.push(model);
      if (model === "brain") return okResponse("Plan: do step 1");
      if (model === "worker") return errResponse(429, "rate limit");
      return okResponse("council fallback succeeded");
    });

    const res = await handlePlanExecuteChat({
      body: { messages: [{ role: "user", content: "Build feature X" }] },
      models: ["worker", "council", "brain"],
      handleSingleModel,
      log,
      comboName: "auto",
    });

    expect(res.ok).toBe(true);
    expect(calls).toEqual(["brain", "worker", "council"]);
  });

  it("respects explicit plannerModel when provided", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (body, model) => {
      calls.push(model);
      if (model === "p/custom-brain") return okResponse("Plan: step A");
      return okResponse("done");
    });

    await handlePlanExecuteChat({
      body: { messages: [{ role: "user", content: "Do task" }] },
      models: ["p/w1", "p/custom-brain"],
      plannerModel: "p/custom-brain",
      handleSingleModel,
      log,
      comboName: "custom",
    });

    expect(calls).toEqual(["p/custom-brain", "p/w1"]);
  });

  it("extracts reasoning_content when brain returns empty content and marks bodies to bypass response cache", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (body, model) => {
      calls.push({ body, model });
      if (model === "brain") {
        const json = { choices: [{ message: { role: "assistant", content: "", reasoning_content: "Step 1: check config\nStep 2: patch" } }] };
        const make = () => ({ ok: true, status: 200, clone: make, json: async () => json });
        return make();
      }
      return okResponse("done");
    });

    const res = await handlePlanExecuteChat({
      body: { messages: [{ role: "user", content: "Fix config" }] },
      models: ["worker", "brain"],
      handleSingleModel,
      log,
      comboName: "auto",
    });

    expect(res.ok).toBe(true);
    expect(calls[0].body[SKIP_RESPONSE_CACHE]).toBe(true);
    expect(calls[1].body[SKIP_RESPONSE_CACHE]).toBe(true);
    expect(calls[1].body.messages.at(-1).content).toContain("Step 1: check config");
    expect(shouldBypassResponseCache({ clientRequestedStreaming: false, body: calls[1].body, skipCache: true })).toEqual({
      bypass: true,
      reason: "internal_bypass",
    });
  });

  it("gives the planner its own output budget, flooring a small client max_tokens without changing the worker body", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (body, model, isPanel) => {
      calls.push({ model, isPanel, max_tokens: body.max_tokens, max_completion_tokens: body.max_completion_tokens });
      if (model === "brain") return okResponse("Plan: one concise step");
      return okResponse("worker answer");
    });

    const res = await handlePlanExecuteChat({
      body: { model: "auto", stream: false, max_tokens: 60, messages: [{ role: "user", content: "Reply with one short sentence. Ref nonce-x" }] },
      models: ["worker", "brain"],
      handleSingleModel,
      log,
      comboName: "auto",
    });

    expect(res.ok).toBe(true);
    expect(calls.map((c) => c.model)).toEqual(["brain", "worker"]);
    // Planner (brain, panel) gets the dedicated floor, not the client's 60-token answer cap.
    expect(calls[0].isPanel).toBe(true);
    expect(calls[0].max_tokens).toBeGreaterThanOrEqual(2048);
    expect(calls[0].max_completion_tokens).toBeUndefined();
    // Worker execution leg preserves the client-requested answer cap.
    expect(calls[1].isPanel).toBe(false);
    expect(calls[1].max_tokens).toBe(60);
  });

  it("floors max_completion_tokens when the client uses that field without adding max_tokens", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (body, model) => {
      calls.push({ model, max_tokens: body.max_tokens, max_completion_tokens: body.max_completion_tokens });
      if (model === "brain") return okResponse("Plan: step");
      return okResponse("done");
    });

    await handlePlanExecuteChat({
      body: { stream: false, max_completion_tokens: 40, messages: [{ role: "user", content: "Hi" }] },
      models: ["worker", "brain"],
      handleSingleModel,
      log,
      comboName: "auto",
    });

    const brain = calls.find((c) => c.model === "brain");
    expect(brain.max_completion_tokens).toBeGreaterThanOrEqual(2048);
    expect(brain.max_tokens).toBeUndefined();
  });

  it("records a stable correlation tag and planner budget on the plan-execute trace (T005)", async () => {
    const handleSingleModel = vi.fn(async (body, model) => {
      if (model === "brain") return okResponse("Plan: one step");
      return okResponse("worker done");
    });
    const comboName = "auto-corr-035";
    const res = await handlePlanExecuteChat({
      body: { stream: false, max_tokens: 60, messages: [{ role: "user", content: "corr nonce abc123 please answer" }] },
      models: ["worker", "brain"],
      handleSingleModel,
      log,
      comboName,
    });
    expect(res.ok).toBe(true);
    const run = listComboTraces().find((r) => r.combo === comboName);
    expect(run).toBeTruthy();
    expect(typeof run.attempts[0].corr).toBe("string");
    expect(run.attempts[0].corr.length).toBeGreaterThan(0);
    for (const a of run.attempts) expect(a.corr).toBe(run.attempts[0].corr);
    expect(run.attempts[0].entry).toBe("fresh");
    expect(run.attempts[0].plannerModel).toBe("brain");
    expect(run.attempts[0].plannerBudgetMs).toBe(60000);
    expect(run.attempts[0].plannerMaxTokens).toBe(2048);
  });

  it("carries panel-scoped continuation bounds on the planner body only (FR-005)", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (body, model) => {
      calls.push({ model, bounds: body[PANEL_CONTINUATION] });
      return okResponse(model === "brain" ? "Plan: step" : "done");
    });

    await handlePlanExecuteChat({
      body: { messages: [{ role: "user", content: "Plan a small fix" }] },
      models: ["worker", "brain"],
      handleSingleModel,
      log,
      comboName: "auto-panel-bounds",
      tuning: { continuation: { panelMaxHops: 1, maxAddedMs: 9000 } },
    });

    expect(calls[0].model).toBe("brain");
    expect(calls[0].bounds).toMatchObject({ panelMaxHops: 1, maxAddedMs: 9000 });
    expect(typeof calls[0].bounds.onHops).toBe("function");
    expect(calls[1].bounds).toBeUndefined();
  });

  it("skips planning on a same-request re-entry but plans a fresh retry body (FR-004)", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (body, model) => {
      calls.push(model);
      return okResponse(model === "brain" ? "Plan: step" : "done");
    });
    const body = { messages: [{ role: "user", content: "Do the thing" }] };

    await handlePlanExecuteChat({ body, models: ["worker", "brain"], handleSingleModel, log, comboName: "auto-reentry" });
    await handlePlanExecuteChat({ body, models: ["worker", "brain"], handleSingleModel, log, comboName: "auto-reentry" });
    expect(calls).toEqual(["brain", "worker", "worker"]);
    const run = listComboTraces().find((r) => r.combo === "auto-reentry");
    expect(run?.attempts[0]?.entry).toBe("reentry-skipped");

    // Explicit client retry: a new body object is a legitimate new planning cycle.
    calls.length = 0;
    await handlePlanExecuteChat({ body: { ...body }, models: ["worker", "brain"], handleSingleModel, log, comboName: "auto-reentry-retry" });
    expect(calls).toEqual(["brain", "worker"]);
  });

  it("records planner continuation hops through the panel callback (FR-008)", async () => {
    let capturedBounds = null;
    const handleSingleModel = vi.fn(async (body, model) => {
      if (model === "brain") capturedBounds = body[PANEL_CONTINUATION];
      return okResponse(model === "brain" ? "Plan: step" : "done");
    });

    await handlePlanExecuteChat({
      body: { messages: [{ role: "user", content: "Explain the pipe" }] },
      models: ["worker", "brain"],
      handleSingleModel,
      log,
      comboName: "auto-hops",
      tuning: { continuation: { panelMaxHops: 1, maxAddedMs: 9000 } },
    });

    expect(typeof capturedBounds.onHops).toBe("function");
    capturedBounds.onHops(1, "length");
    const run = listComboTraces().find((r) => r.combo === "auto-hops");
    expect(run?.attempts[0]?.plannerContinuationHops).toBe(1);
    expect(run?.attempts[0]?.continuationHops).toBe(1);
  });

  it("fast-paths a short simple tool-free turn when tuning enables it (FR-003)", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (body, model) => {
      calls.push(model);
      return okResponse("hello there");
    });

    const res = await handlePlanExecuteChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["worker", "brain"],
      handleSingleModel,
      log,
      comboName: "auto-fastpath",
      tuning: { fastPath: { enabled: true, maxInputChars: 100, requireNoTools: true, maxTaskLevel: 2 } },
    });

    expect(res.ok).toBe(true);
    expect(calls).toEqual(["worker"]);
    const run = listComboTraces().find((r) => r.combo === "auto-fastpath");
    expect(run?.attempts[0]?.entry).toBe("fast-path");
    expect(run?.attempts[0]?.cycleCount).toBe(1);
  });

  it("keeps full planning for a tool-bearing turn even when the fast path is enabled", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (body, model) => {
      calls.push(model);
      return okResponse(model === "brain" ? "Plan: one step" : "done");
    });

    await handlePlanExecuteChat({
      body: { tools: [{ type: "function", function: { name: "read_file" } }], messages: [{ role: "user", content: "hi" }] },
      models: ["worker", "brain"],
      handleSingleModel,
      log,
      comboName: "auto-fastpath-tools",
      tuning: { fastPath: { enabled: true } },
    });

    expect(calls).toEqual(["brain", "worker"]);
  });

  it("fails open to a worker inside a short planner timeout and records planner status", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (body, model) => {
      calls.push(model);
      if (model === "brain") {
        await new Promise((r) => setTimeout(r, 80));
        return okResponse("late plan");
      }
      return okResponse("worker rescued");
    });

    const res = await handlePlanExecuteChat({
      body: { messages: [{ role: "user", content: "Explain the deployment flow" }] },
      models: ["worker", "brain"],
      handleSingleModel,
      log,
      comboName: "auto-timeout",
      tuning: { plannerTimeoutMs: 20 },
    });

    expect(res.ok).toBe(true);
    expect(calls).toEqual(["brain", "worker"]);
    const json = await res.clone().json();
    expect(json.choices[0].message.content).toContain("worker rescued");
    const run = listComboTraces().find((r) => r.combo === "auto-timeout");
    expect(run?.attempts[0]?.plannerStatus).toBe("timeout");
    expect(run?.attempts[0]?.plannerBudgetMs).toBe(20);
  });

  it("returns a Response (504) instead of a bare timeout sentinel when every worker times out", async () => {
    const handleSingleModel = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 100));
      return okResponse("too late");
    });

    const res = await handlePlanExecuteChat({
      body: { messages: [{ role: "user", content: "Run the slow task" }] },
      models: ["worker", "council"],
      handleSingleModel,
      log,
      comboName: "auto-worker-timeout",
      attemptTimeoutMs: 15,
      tuning: { plannerTimeoutMs: 15, workerTimeoutMs: 15 },
    });

    expect(res).toBeInstanceOf(Response);
    expect(res.status).toBe(504);
    const json = await res.json();
    expect(json.error.message).toMatch(/timed out/i);
  });

  it("bounds the worker stage by tuning.workerTimeoutMs, not the per-attempt attemptTimeoutMs", async () => {
    // Regression: a nested worker combo (auto → worker → members) was aborted after the
    // 8s fast-fail attempt window and surfaced as 504 "Worker timed out after 8000ms".
    const slowWorker = vi.fn(async (body, model) => {
      if (model === "brain") return okResponse("Plan: step");
      await new Promise((r) => setTimeout(r, 80));
      return okResponse("worker done");
    });
    const reqBody = { messages: [{ role: "user", content: "Do a multi-step task" }] };

    // Worker takes longer than attemptTimeoutMs but fits the worker budget → succeeds.
    const ok = await handlePlanExecuteChat({
      body: reqBody,
      models: ["worker", "brain"],
      handleSingleModel: slowWorker,
      log,
      comboName: "auto-worker-budget-ok",
      attemptTimeoutMs: 15,
      tuning: { plannerTimeoutMs: 1000, workerTimeoutMs: 2000 },
    });
    expect(ok.ok).toBe(true);
    expect((await ok.json()).choices[0].message.content).toBe("worker done");

    // Worker budget itself is enforced (and reported with its own value).
    const late = await handlePlanExecuteChat({
      body: { ...reqBody },
      models: ["worker", "brain"],
      handleSingleModel: vi.fn(async (body, model) => {
        if (model === "brain") return okResponse("Plan: step");
        await new Promise((r) => setTimeout(r, 100));
        return okResponse("too late");
      }),
      log,
      comboName: "auto-worker-budget-late",
      attemptTimeoutMs: 5000,
      tuning: { plannerTimeoutMs: 1000, workerTimeoutMs: 20 },
    });
    expect(late.status).toBe(504);
    expect((await late.json()).error.message).toContain("Worker timed out after 20ms");
  });

  it("forwards signal/attemptTimeoutMs/hedgeDelayMs/midStreamRecovery to planner and workers (FR-002 parity)", async () => {
    const calls = [];
    const ac = new AbortController();
    const handleSingleModel = vi.fn(async (body, model, isPanel, opts) => {
      calls.push({ model, isPanel, opts });
      return okResponse(model === "brain" ? "Plan: step" : "done");
    });

    await handlePlanExecuteChat({
      body: { messages: [{ role: "user", content: "Fix one small thing in auth.js" }] },
      models: ["worker", "brain"],
      handleSingleModel,
      log,
      comboName: "auto-parity",
      signal: ac.signal,
      attemptTimeoutMs: 1234,
      hedgeDelayMs: 77,
      midStreamRecovery: true,
    });

    const worker = calls.find((c) => c.model === "worker");
    expect(worker.isPanel).toBe(false);
    expect(worker.opts).toMatchObject({ signal: ac.signal, attemptTimeoutMs: 1234, hedgeDelayMs: 77, midStreamRecovery: true });
    const planner = calls.find((c) => c.model === "brain");
    expect(planner.isPanel).toBe(true);
    expect(planner.opts.signal).toBe(ac.signal);
  });
});

describe("plan-execute worker demotion after a timeout", () => {
  it("moves a timed-out worker to the bottom of the order next turn", async () => {
    const calls = [];
    const comboName = `auto-demote-${Math.random()}`;
    const handleSingleModel = vi.fn(async (body, model, isPanel) => {
      calls.push({ model, isPanel });
      if (isPanel && model === "brain") return okResponse(""); // skip planning
      if (model === "worker") return new Promise((r) => setTimeout(() => r(okResponse("late")), 80));
      return okResponse("council done");
    });
    const body = { messages: [{ role: "user", content: "Do a multi-step task" }] };
    // Turn 1: worker times out, council answers.
    const r1 = await handlePlanExecuteChat({ body, models: ["worker", "council", "brain"], handleSingleModel, log, comboName, tuning: { workerTimeoutMs: 15 } });
    expect(r1.ok).toBe(true);
    const workerCallsTurn1 = calls.filter((c) => c.model === "worker").length;
    expect(workerCallsTurn1).toBe(1);
    expect(calls.at(-1).model).toBe("council");
    // Turn 2 (new body object): worker was demoted to the bottom, so council runs first
    // (and answers, so worker is never attempted on this turn).
    calls.length = 0;
    const r2 = await handlePlanExecuteChat({ body: { ...body }, models: ["worker", "council", "brain"], handleSingleModel, log, comboName, tuning: { workerTimeoutMs: 15 } });
    expect(r2.ok).toBe(true);
    expect(calls.filter((c) => !c.isPanel).map((c) => c.model)).toEqual(["council"]);
  });
});
