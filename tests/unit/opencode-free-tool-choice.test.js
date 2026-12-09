import { describe, expect, it, vi } from "vitest";
import { PROVIDERS } from "../../open-sse/config/providers.js";
import { OpenCodeExecutor } from "../../open-sse/executors/opencode.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { OPENCODE_FINGERPRINT_TOOLS } from "../../open-sse/utils/opencodeFingerprint.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => "" } })),
}));

// History: muse-spark-1.3-contributor-free was auto-only upstream, so the registry
// carried quirks.forceAutoToolChoiceModels and this suite pinned the demotion. That
// model is retired (upstream 400 "Model is unavailable"). The live Responses-lane
// free models (subq-savant-1.4-free, muse-ember-1.1-free) accept explicit choices,
// so the quirk is gone and an explicit tool_choice must survive the transform.
const RESPONSES_MODEL = "muse-ember-1.1-free";
const CREDS = { connectionId: "opencode-free-tool-choice-test" };
const INPUT = [{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }];
const TOOLS = [{ type: "function", name: "get_weather", description: "w", parameters: { type: "object", properties: {} } }];
// Free-tier gate: client tools pass through verbatim, then the fingerprint
// read/shell definitions are appended or upstream answers 403 FreeTierError.
const WIRE_TOOLS = [...TOOLS, ...OPENCODE_FINGERPRINT_TOOLS.map((name) => expect.objectContaining({ type: "function", name }))];

function responsesBody(model, tool_choice) {
  const body = { model, input: structuredClone(INPUT), tools: structuredClone(TOOLS) };
  if (tool_choice !== undefined) body.tool_choice = tool_choice;
  return body;
}

describe("opencode Free Responses-lane tool_choice", () => {
  it("không còn quirk auto-only sau khi model 1.3-Free bị retire", () => {
    expect(PROVIDERS.opencode.quirks?.forceAutoToolChoiceModels).toBeUndefined();
  });

  it.each([
    ["Responses named", { type: "function", name: "get_weather" }],
    ["Chat function named", { type: "function", function: { name: "get_weather" } }],
    ["required", "required"],
    ["none", "none"],
  ])("giữ nguyên %s (plain và max)", (_label, choice) => {
    for (const model of [RESPONSES_MODEL, `${RESPONSES_MODEL}(max)`]) {
      const body = responsesBody(model, structuredClone(choice));
      const out = new OpenCodeExecutor().transformRequest(model, body, true, CREDS);
      expect(out.tools).toEqual(WIRE_TOOLS);
      expect(out.input).toEqual(INPUT);
    }
  });

  it("giữ named choice nguyên vẹn trên Responses lane", () => {
    const out = new OpenCodeExecutor().transformRequest(
      RESPONSES_MODEL,
      responsesBody(RESPONSES_MODEL, { type: "function", name: "get_weather" }),
      true,
      CREDS,
    );
    expect(out.tool_choice).toEqual({ type: "function", name: "get_weather" });
    expect(out.tools).toEqual(WIRE_TOOLS);
  });

  it("wire: execute gửi đúng model và tools tới /inference/v1/responses", async () => {
    proxyAwareFetch.mockClear();
    const ex = new OpenCodeExecutor();
    const body = responsesBody(RESPONSES_MODEL, undefined);
    const { url, transformedBody } = await ex.execute({
      model: RESPONSES_MODEL, body, stream: true, credentials: CREDS,
    });
    expect(url).toBe("https://opencode.ai/inference/v1/responses");
    // Fingerprint pass fills an absent choice with "auto" (the API default once tools exist).
    expect(transformedBody.tool_choice).toBe("auto");
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    const [actualUrl, actualInit] = proxyAwareFetch.mock.calls[0];
    expect(actualUrl).toBe("https://opencode.ai/inference/v1/responses");
    const sent = JSON.parse(actualInit.body);
    expect(sent.model).toBe(RESPONSES_MODEL);
    expect(sent.tools).toEqual(WIRE_TOOLS);
    expect(sent.input).toEqual(INPUT);
  });
});
