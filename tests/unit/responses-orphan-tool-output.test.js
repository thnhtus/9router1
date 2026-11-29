// A Responses request can carry a `function_call_output` whose `function_call`
// was dropped (nameless call, or the client trimmed history). Strict upstreams
// answer "No tool call found for function call output with call_id ..." and the
// whole request fails, so orphan outputs must be pruned before forwarding.
import { describe, expect, it } from "vitest";
import "../translator/registerAll.js";
import { pruneOrphanResponsesOutputs, normalizeResponsesInput } from "../../open-sse/translator/formats/responsesApi.js";
import {
  openaiResponsesToOpenAIRequest,
  openaiToOpenAIResponsesRequest,
} from "../../open-sse/translator/request/openai-responses.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

const ORPHAN_ID = "call_f2b5a21730724a8f9749ddc2";

describe("pruneOrphanResponsesOutputs", () => {
  it("keeps outputs whose call survived and drops orphans", () => {
    const pruned = pruneOrphanResponsesOutputs([
      { type: "function_call", call_id: "good", name: "fn" },
      { type: "function_call", call_id: "bad", name: "   " },
      { type: "function_call_output", call_id: "good", output: "keep" },
      { type: "function_call_output", call_id: "bad", output: "drop" },
      { type: "function_call_output", call_id: ORPHAN_ID, output: "drop" },
    ]);
    expect(pruned.map((item) => item.call_id)).toEqual(["good", "bad", "good"]);
  });

  it("keeps custom_tool_call outputs linked to a named custom call", () => {
    const pruned = pruneOrphanResponsesOutputs([
      { type: "custom_tool_call", call_id: "c1", name: "shell" },
      { type: "custom_tool_call_output", call_id: "c1", output: "ok" },
      { type: "custom_tool_call_output", call_id: "c2", output: "orphan" },
    ]);
    expect(pruned.map((item) => item.call_id)).toEqual(["c1", "c1"]);
  });

  it("leaves message and reasoning items untouched", () => {
    const items = [
      { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
      { type: "reasoning", summary: [{ type: "summary_text", text: "t" }] },
    ];
    expect(pruneOrphanResponsesOutputs(items)).toEqual(items);
  });

  it("is applied by normalizeResponsesInput", () => {
    const normalized = normalizeResponsesInput([
      { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
      { type: "function_call_output", call_id: ORPHAN_ID, output: "stale" },
    ]);
    expect(normalized.map((item) => item.type)).toEqual(["message"]);
  });
});

describe("Responses <-> Chat translation keeps tool calls and results paired", () => {
  it("chat -> responses drops a tool message whose call was nameless", () => {
    const out = openaiToOpenAIResponsesRequest("gpt-5", {
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "bad", type: "function", function: { name: "", arguments: "{}" } },
            { id: "good", type: "function", function: { name: "fn", arguments: "{}" } },
          ],
        },
        { role: "tool", tool_call_id: "bad", content: "drop" },
        { role: "tool", tool_call_id: "good", content: "keep" },
      ],
    }, true, {});

    const outputs = out.input.filter((item) => item.type === "function_call_output");
    expect(outputs.map((item) => item.call_id)).toEqual(["good"]);
    expect(outputs[0].output).toBe("keep");
  });

  it("chat -> responses prunes orphans when the body is already Responses-shaped", () => {
    const out = openaiToOpenAIResponsesRequest("gpt-5", {
      input: [
        { type: "function_call", call_id: "good", name: "fn", arguments: "{}" },
        { type: "function_call_output", call_id: "good", output: "keep" },
        { type: "function_call_output", call_id: ORPHAN_ID, output: "drop" },
      ],
    }, true, {});

    expect(out.input.map((item) => item.call_id)).toEqual(["good", "good"]);
  });

  it("responses -> chat drops a tool result whose call was nameless", () => {
    const out = openaiResponsesToOpenAIRequest("gpt-5", {
      input: [
        { type: "function_call", call_id: "bad", name: "   ", arguments: "{}" },
        { type: "function_call_output", call_id: "bad", output: "drop" },
        { type: "function_call", call_id: "good", name: "fn", arguments: "{}" },
        { type: "function_call_output", call_id: "good", output: "keep" },
      ],
    }, false, {});

    const toolMessages = out.messages.filter((msg) => msg.role === "tool");
    expect(toolMessages.map((msg) => msg.tool_call_id)).toEqual(["good"]);
  });

  it("survives the full translateRequest pivot in both directions", () => {
    const toResponses = translateRequest(FORMATS.OPENAI, FORMATS.OPENAI_RESPONSES, "gpt-5", {
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "bad", type: "function", function: { name: "", arguments: "{}" } },
            { id: "good", type: "function", function: { name: "fn", arguments: "{}" } },
          ],
        },
        { role: "tool", tool_call_id: "bad", content: "drop" },
        { role: "tool", tool_call_id: "good", content: "keep" },
      ],
    }, true, null);

    const kept = toResponses.input.filter((item) => item.type === "function_call_output");
    expect(kept.map((item) => item.call_id)).toEqual(["good"]);

    const toChat = translateRequest(FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI, "gpt-5", {
      input: [
        { type: "function_call", call_id: "bad", name: " ", arguments: "{}" },
        { type: "function_call_output", call_id: "bad", output: "drop" },
        { type: "function_call", call_id: "good", name: "fn", arguments: "{}" },
        { type: "function_call_output", call_id: "good", output: "keep" },
      ],
    }, false, null);

    expect(toChat.messages.filter((msg) => msg.role === "tool").map((msg) => msg.tool_call_id)).toEqual(["good"]);
  });
});
