import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

let tempDir;
beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-dep-"));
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

describe("errorResponse — HTTP 410 model_deprecated", () => {
  it("maps status 410 to code model_deprecated and default message", async () => {
    const { errorResponse, buildErrorBody } = await import("../../open-sse/utils/error.js");
    expect(buildErrorBody(410)).toEqual({
      error: {
        message: "Model has been deprecated",
        type: "invalid_request_error",
        code: "model_deprecated",
      },
    });
    const res = errorResponse(410, "Model beam-free has been deprecated.");
    expect(res.status).toBe(410);
    const json = await res.json();
    expect(json.error).toEqual({
      message: "Model beam-free has been deprecated.",
      type: "invalid_request_error",
      code: "model_deprecated",
    });
  });
});

describe("suggested-models filters — opencode-free", () => {
  it("filters out beam-free and deepseek-v4-flash-free while keeping active free models", async () => {
    const { FILTERS } = await import("../../src/app/api/providers/suggested-models/filters.js");
    const out = FILTERS["opencode-free"]([
      { id: "beam-free" },
      { id: "deepseek-v4-flash-free" },
      { id: "big-pickle" },
      { id: "minimax-m2.5-free" },
      { id: "gpt-5-paid" },
    ]);
    expect(out.map((m) => m.id)).toEqual(["big-pickle", "minimax-m2.5-free"]);
  });
});

describe("systemoneRouter — addHealth & recentFailures for deprecated models", () => {
  it("annotates deprecated models and excludes them from recentFailures", async () => {
    const { markComboMember } = await import("../../open-sse/services/combo.js");
    const { ERROR_KIND } = await import("../../open-sse/config/errorConfig.js");
    const { addHealth, recentFailures } = await import("../../src/sse/services/systemoneRouter.js");

    markComboMember("jev-dep", "oc/beam-free", true, true, 0, ERROR_KIND.MODEL, "Model beam-free has been deprecated.", { deprecated: true });
    markComboMember("jev-dep", "oc/live-free", false, false, 0);

    const criteria = addHealth({ "oc/beam-free": "fast free", "oc/live-free": "fast free" }, "jev-dep");
    expect(criteria["oc/beam-free"]).toContain("DEPRECATED — do not pick");
    expect(criteria["oc/live-free"]).toBe("fast free");

    const excluded = recentFailures("jev-dep");
    expect(excluded.has("oc/beam-free")).toBe(true);
    expect(excluded.has("oc/live-free")).toBe(false);
  });
});

describe("chat handler — auto-disables deprecated models & skips futile rotation", () => {
  it("auto-disables oc/beam-free in disabledModels on 410 ModelDeprecated without rotating accounts", async () => {
    const mockHandleChatCore = vi.fn(async () => ({
      success: false,
      status: 410,
      error: '[410]: {"type":"error","error":{"type":"ModelDeprecated","message":"Model beam-free has been deprecated."},"metadata":{"model":"beam-free"}}',
      response: new Response(
        JSON.stringify({
          type: "error",
          error: { type: "ModelDeprecated", message: "Model beam-free has been deprecated." },
          metadata: { model: "beam-free" },
        }),
        { status: 410, headers: { "content-type": "application/json" } }
      ),
    }));

    vi.doMock("open-sse/handlers/chatCore.js", async (importOriginal) => {
      const orig = await importOriginal();
      return { ...orig, handleChatCore: mockHandleChatCore };
    });

    const { updateSettings } = await import("@/lib/localDb");
    await updateSettings({ requireApiKey: false });
    const { handleChat } = await import("../../src/sse/handlers/chat.js");
    const { getDisabledModels } = await import("@/lib/disabledModelsDb");

    const req = new Request("http://localhost:20128/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "oc/beam-free", messages: [{ role: "user", content: "hi" }] }),
    });

    const res = await handleChat(req);
    expect(res.status).toBe(410);
    // Single attempt only — must not loop/rotate
    expect(mockHandleChatCore).toHaveBeenCalledTimes(1);

    await new Promise((r) => setTimeout(r, 30));
    const disabled = await getDisabledModels();
    expect(disabled.oc || []).toContain("beam-free");
  });
});
