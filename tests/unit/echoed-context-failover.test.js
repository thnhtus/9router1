import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const noopLog = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} };

const ECHO_REPLY = `/workspace: /Users/thanhtu1/persona/9router1
 range: m00086–m01490
 summary: feature 003-auto-response-cache implementation complete (code +
 tests + docs); T017 live-verify skipped due to no real provider credential
 on :20128; selfcheck + vitest PASS; working tree clean after commit/push.

<system-reminder source="graphify">
 graphify: this project has a knowledge graph at graphify-out/graph.json.
</system-reminder>`;

function jsonRes(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function sseRes(chunks) {
  const enc = new TextEncoder();
  let i = 0;
  return new Response(
    new ReadableStream({
      pull(controller) {
        if (i >= chunks.length) {
          controller.enqueue(enc.encode("data: [DONE]\n\n"));
          controller.close();
          return;
        }
        controller.enqueue(
          enc.encode(`data: ${JSON.stringify({ id: "x", choices: [{ index: 0, delta: { content: chunks[i] }, finish_reason: null }] })}\n\n`)
        );
        i++;
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } }
  );
}

let tempDir;
beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-echo-"));
  process.env.DATA_DIR = tempDir;
  delete global._dbAdapter;
  vi.resetModules();
});
afterEach(() => {
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  vi.restoreAllMocks();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("echoed harness context failover", () => {
  it("fails over on JSON and SSE echoed context in handleComboChat and benches after 2 repeats", async () => {
    const repo = await import("@/lib/db/repos/combosRepo.js");
    const { handleComboChat, getComboBench } = await import("../../open-sse/services/combo.js");
    await repo.createCombo({ name: "echoCombo", models: ["p1/echo", "p2/good"] });

    // Turn 1: JSON echo from p1/echo -> fails over to p2/good
    const r1 = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["p1/echo", "p2/good"],
      comboName: "echoCombo",
      comboStrategy: "fallback",
      log: noopLog,
      handleSingleModel: async (_b, m) =>
        m === "p1/echo"
          ? jsonRes({ choices: [{ message: { role: "assistant", content: ECHO_REPLY }, finish_reason: "stop" }] })
          : jsonRes({ choices: [{ message: { role: "assistant", content: "real answer 1" }, finish_reason: "stop" }] }),
    });
    expect(r1.status).toBe(200);
    expect((await r1.json()).choices[0].message.content).toBe("real answer 1");

    // Turn 2: SSE echo from p1/echo -> fails over to p2/good and benches p1/echo.
    // forceModel pins p1/echo first: immediate demotion (1a75b4d6) otherwise soft-moves a
    // member that failed on the previous turn to the back, so with a healthy p2/good the
    // demoted echo member would not be reached in-turn and the repeat-echo bench could not
    // be exercised. The lane/sticky pin is the real production path that keeps it eligible.
    const r2 = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }], stream: true },
      models: ["p1/echo", "p2/good"],
      comboName: "echoCombo",
      comboStrategy: "fallback",
      forceModel: "p1/echo",
      log: noopLog,
      handleSingleModel: async (_b, m) =>
        m === "p1/echo"
          ? sseRes(["/workspace: /Users/thanhtu1/persona/9router1\n", " range: m00086–m01490\n", " summary: done."])
          : jsonRes({ choices: [{ message: { role: "assistant", content: "real answer 2" }, finish_reason: "stop" }] }),
    });
    expect(r2.status).toBe(200);
    expect(getComboBench("echoCombo")["p1/echo"]).toBeGreaterThan(0);

    // Turn 3: benched p1/echo is demoted -> p2/good runs first
    const attempts = [];
    const r3 = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["p1/echo", "p2/good"],
      comboName: "echoCombo",
      comboStrategy: "fallback",
      log: noopLog,
      handleSingleModel: async (_b, m) => {
        attempts.push(m);
        return jsonRes({ choices: [{ message: { role: "assistant", content: "direct" }, finish_reason: "stop" }] });
      },
    });
    expect(r3.status).toBe(200);
    expect(attempts).toEqual(["p2/good"]);
  });

  it("discards echoed panel answers in handleFusionChat", async () => {
    const { handleFusionChat } = await import("../../open-sse/services/combo.js");
    const res = await handleFusionChat({
      body: { messages: [{ role: "user", content: "Explain fusion routing carefully" }] },
      models: ["p1/echo", "p2/good"],
      log: noopLog,
      handleSingleModel: async (_b, m) =>
        m === "p1/echo"
          ? jsonRes({ choices: [{ message: { role: "assistant", content: ECHO_REPLY }, finish_reason: "stop" }] })
          : jsonRes({ choices: [{ message: { role: "assistant", content: "clean panel answer" }, finish_reason: "stop" }] }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).choices[0].message.content).toBe("clean panel answer");
  });

  it("converts an echoed context 200 reply on a noauth provider into HTTP 502 in handleChat", async () => {
    const mockHandleChatCore = vi.fn(async () => ({
      success: true,
      response: jsonRes({ choices: [{ message: { role: "assistant", content: ECHO_REPLY }, finish_reason: "stop" }] }),
    }));
    vi.doMock("open-sse/handlers/chatCore.js", async (importOriginal) => {
      const orig = await importOriginal();
      return { ...orig, handleChatCore: mockHandleChatCore };
    });

    const { updateSettings } = await import("@/lib/localDb");
    await updateSettings({ requireApiKey: false });
    const { handleChat } = await import("../../src/sse/handlers/chat.js");

    const req = new Request("http://localhost:20128/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "oc/big-pickle", messages: [{ role: "user", content: "hi" }] }),
    });
    const res = await handleChat(req);
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.error?.message).toContain("context echo");
  });
});
