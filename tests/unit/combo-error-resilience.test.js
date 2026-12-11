import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { handleComboChat, handleFusionChat, handleOrchestrateChat } from "../../open-sse/services/combo.js";

const silentLog = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function okJson(content = "ok") {
  return jsonResponse({ choices: [{ message: { role: "assistant", content } }] });
}

function sseResponse(chunks, { status = 200, delayMs = 0 } = {}) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      for (const chunk of chunks) {
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { "content-type": "text/event-stream" },
  });
}

function okSse(text = "hello", { finishReason = "stop" } = {}) {
  return sseResponse([
    `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finishReason }] })}\n\n`,
    "data: [DONE]\n\n",
  ]);
}

function emptySse() {
  return sseResponse(["data: [DONE]\n\n"]);
}

function errResponse(status = 500, message = "boom") {
  return jsonResponse({ error: { message } }, status);
}

async function readSseText(response) {
  const text = await response.text();
  return text;
}

describe("combo-error-resilience scaffold", () => {
  it("helpers build responses", async () => {
    const r = okSse("hi");
    const t = await readSseText(r);
    expect(t).toContain("hi");
    expect(t).toContain("[DONE]");
  });
});

describe("US1 - Fusion judge failover", () => {
  it("falls back to another panel model when judge fails", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (body, model) => {
      calls.push(model);
      const last = JSON.stringify(body?.messages?.at?.(-1)?.content || "");
      const isJudgeTurn = last.includes("CANDIDATE ANSWERS") || last.includes("Return ONLY JSON") || last.includes("PANEL RESPONSES");
      if (model === "p/judge") return errResponse(503, "judge down");
      if (isJudgeTurn) return okJson("judged-by-" + model);
      if (model === "p/a") return okJson("ans-a");
      if (model === "p/b") return okJson("ans-b");
      return okJson("ok-" + model);
    });

    const res = await handleFusionChat({
      body: { messages: [{ role: "user", content: "Q" }], stream: false },
      models: ["p/a", "p/b"],
      judgeModel: "p/judge",
      handleSingleModel,
      log: silentLog,
      comboName: "fusion-us1",
    });

    expect(res.ok).toBe(true);
    const body = await res.clone().json();
    const text = body.choices?.[0]?.message?.content || "";
    // should have tried judge then fallen back
    expect(calls.filter((m) => m === "p/judge").length).toBe(1);
    expect(text).toContain("judged-by-");
    // fallback judge should be one of panel models
    expect(calls.some((m) => m === "p/a" || m === "p/b")).toBe(true);
  });

  it("surfaces requestScoped/earliestRetryAfter when all panel models fail", async () => {
    const handleSingleModel = vi.fn(async (_body, model) => {
      if (model === "p/a") {
        return jsonResponse({ error: { message: "Request validation failed", type: "invalid_request_error" } }, 400);
      }
      return jsonResponse({ error: { message: "rate limited", retryAfter: "2099-01-01T00:00:00Z" } }, 429);
    });

    const res = await handleFusionChat({
      body: { messages: [{ role: "user", content: "Q" }] },
      models: ["p/a", "p/b"],
      handleSingleModel,
      log: silentLog,
      comboName: "fusion-us1-scope",
    });

    // should not be generic 503 "All fusion panel models failed" when we have requestScoped info
    const body = await res.clone().json();
    const msg = body?.error?.message || JSON.stringify(body);
    expect(msg).not.toBe("All fusion panel models failed");
    expect(res.status === 400 || res.status === 429 || res.status === 503).toBe(true);
  });

  it("falls back when only one panel answer survives but judge path is needed? no - keeps direct answer", async () => {
    // existing behavior: single survivor returns directly
    const handleSingleModel = vi.fn(async (_body, model) => {
      if (model === "p/ok") return okJson("lone");
      return errResponse(500);
    });
    const res = await handleFusionChat({
      body: { messages: [{ role: "user", content: "Q" }] },
      models: ["p/ok", "p/bad"],
      handleSingleModel,
      log: silentLog,
      comboName: "fusion-us1-lone",
    });
    const body = await res.clone().json();
    expect(body.choices[0].message.content).toBe("lone");
  });
});

describe("US1 - Orchestrate planner/synthesis failover", () => {
  it("falls back via combo when planner fails (no direct single-model retry)", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (body, model) => {
      calls.push(model);
      if (model === "planner") return errResponse(503, "planner down");
      // fallback combo may call workers/planner; return ok
      return okJson("fallback-answer");
    });

    const res = await handleOrchestrateChat({
      body: { messages: [{ role: "user", content: "do thing" }] },
      models: ["worker1", "worker2"],
      plannerModel: "planner",
      handleSingleModel,
      log: silentLog,
      comboName: "orch-us1-planner",
    });

    expect(res.ok).toBe(true);
    // should not call planner as a raw single-model fallback after planner already failed in askPlanner;
    // it should go through combo/fallback path that can pick workers.
    const plannerCalls = calls.filter((m) => m === "planner");
    // planner may be called once (askPlanner) but not as the only fallback target repeatedly in raw mode.
    // At minimum, some worker should have been tried.
    expect(calls.some((m) => m === "worker1" || m === "worker2")).toBe(true);
    expect(plannerCalls.length).toBeLessThanOrEqual(2);
  });

  it("falls back via combo when all workers fail (results.length === 0)", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (body, model) => {
      calls.push(model);
      const last = JSON.stringify(body?.messages?.at?.(-1)?.content || "");
      const isPlan = last.includes("subtasks") && (last.includes("planner") || last.includes("Split") || last.includes("JSON"));
      const isSynthesis = last.includes("WORKER RESULTS") || last.toLowerCase().includes("synthesiz");
      if (model === "planner" && isPlan && !isSynthesis) {
        return okJson(JSON.stringify({ subtasks: [ { worker: "worker1", instruction: "a" }, { worker: "worker2", instruction: "b" } ] }));
      }
      if ((model === "worker1" || model === "worker2") && !isSynthesis) return errResponse(500, "worker fail");
      return okJson("final-fallback");
    });

    const res = await handleOrchestrateChat({
      body: { messages: [{ role: "user", content: "complex task" }] },
      models: ["worker1", "worker2"],
      plannerModel: "planner",
      handleSingleModel,
      log: silentLog,
      comboName: "orch-us1-workers",
    });

    // should return a response (fallback)
    expect(res).toBeTruthy();
    expect(res.status).toBeLessThan(500);
  });

  it("fails over synthesis when planner synthesis fails", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (body, model) => {
      calls.push(model);
      const last = JSON.stringify(body?.messages?.at?.(-1)?.content || "");
      const isPlan = last.includes("subtasks") && (last.includes("planner") || last.includes("Split") || last.includes("JSON"));
      const isSynthesis = last.includes("WORKER RESULTS") || last.includes("Synthesize") || last.includes("synthesize");
      if (model === "planner" && isPlan && !isSynthesis) {
        return okJson(JSON.stringify({ subtasks: [ { worker: "worker1", instruction: "do A" }, { worker: "worker2", instruction: "do B" } ] }));
      }
      if ((model === "worker1" || model === "worker2") && !isSynthesis) return okJson("result-" + model);
      if (model === "planner" && isSynthesis) return errResponse(503, "planner synthesis down");
      if (isSynthesis) return okJson("synthesized-by-" + model);
      return okJson("ok");
    });

    const res = await handleOrchestrateChat({
      body: { messages: [{ role: "user", content: "complex task please split" }] },
      models: ["worker1", "worker2"],
      plannerModel: "planner",
      handleSingleModel,
      log: silentLog,
      comboName: "orch-us1-synth",
    });

    expect(res.ok).toBe(true);
    const body = await res.clone().json();
    const text = body.choices?.[0]?.message?.content || "";
    expect(text.toLowerCase()).toContain("synth");
    // planner synthesis was attempted
    expect(calls.some((m) => m === "planner")).toBe(true);
  });
});

describe("US1 - debug synthesis fallback", () => {
  it("shows synthesis fallback path", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (body, model) => {
      calls.push(model);
      const last = JSON.stringify(body?.messages?.at?.(-1)?.content || "");
      if (model === "planner" && last.includes("PLANNER") && last.includes("subtasks")) {
        return okJson(JSON.stringify({ subtasks: [ { worker: "worker1", instruction: "do A" }, { worker: "worker2", instruction: "do B" } ] }));
      }
      if (model === "worker1") {
        if (last.includes("SYNTHESIZE")) return okJson("synthesized-by-worker");
        return okJson("result A");
      }
      if (model === "worker2") {
        if (last.includes("SYNTHESIZE")) return okJson("synthesized-by-worker2");
        return okJson("result B");
      }
      if (model === "planner" && last.includes("SYNTHESIZE")) {
        return errResponse(503, "planner synthesis down");
      }
      return okJson("ok");
    });

    const { handleOrchestrateChat } = await import("../../open-sse/services/combo.js");
    const res = await handleOrchestrateChat({
      body: { messages: [{ role: "user", content: "complex task please split" }] },
      models: ["worker1", "worker2"],
      plannerModel: "planner",
      handleSingleModel,
      log: silentLog,
      comboName: "orch-us1-synth",
    });

    const body = await res.clone().json();
    const text = body.choices?.[0]?.message?.content || "";
    console.log("result text:", text);
    console.log("calls:", calls);
  });
});

describe("US1 - debug fusion judge fallback", () => {
  it("shows judge fallback path", async () => {
    const calls = [];
    const handleSingleModel = vi.fn(async (_body, model) => {
      calls.push(model);
      if (model === "p/a") return okJson("ans-a");
      if (model === "p/b") return okJson("ans-b");
      if (model === "p/judge") return errResponse(503, "judge down");
      return okJson("judged-by-" + model);
    });
    const { handleFusionChat } = await import("../../open-sse/services/combo.js");
    const res = await handleFusionChat({
      body: { messages: [{ role: "user", content: "Q" }], stream: false },
      models: ["p/a", "p/b"],
      judgeModel: "p/judge",
      handleSingleModel,
      log: silentLog,
      comboName: "fusion-us1",
    });
    const body = await res.clone().json();
    console.log("text:", body?.choices?.[0]?.message?.content || JSON.stringify(body));
    console.log("calls:", calls);
  });
});
