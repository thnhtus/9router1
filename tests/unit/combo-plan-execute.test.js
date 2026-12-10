import { describe, it, expect, vi } from "vitest";

import { handlePlanExecuteChat } from "../../open-sse/services/combo.js";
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
});
