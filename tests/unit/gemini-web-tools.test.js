import { describe, it, expect } from "vitest";
import {
  prepareToolMessages,
  serializeToolsToPrompt,
  parseToolCallsFromText,
  getToolNonce,
  toolAnswerMarker,
  hasAnswerMarker,
  stripAnswerMarker,
} from "../../open-sse/translator/webTools.js";
import { buildToolModeResponse } from "../../open-sse/executors/chatgptWebTools.js";

const tools = [
  { type: "function", function: { name: "get_weather", description: "Weather", parameters: { type: "object" } } },
];

function nonceFromPrompt() {
  const { effectiveMessages } = prepareToolMessages({ tools }, [{ role: "user", content: "x" }]);
  return /"_nonce": "([a-z0-9]+)"/.exec(effectiveMessages.at(-1).content)[1];
}

function completion(content) {
  return new Response(
    JSON.stringify({ choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }] }),
    { status: 200 }
  );
}

describe("gemini-web tool emulation", () => {
  it("injects the tool contract into the prompt and returns the tool list", () => {
    const { hasTools, requestedTools, effectiveMessages } = prepareToolMessages({ tools }, [
      { role: "user", content: "weather in Tokyo?" },
    ]);
    expect(hasTools).toBe(true);
    expect(requestedTools).toBe(tools);
    expect(effectiveMessages.at(-1).role).toBe("system");
    expect(effectiveMessages.at(-1).content).toContain("get_weather");
  });

  it("turns a <tool> reply into tool_calls with finish_reason tool_calls", async () => {
    const n = nonceFromPrompt();
    const res = await buildToolModeResponse(
      completion(`<tool>{"name":"get_weather","arguments":{"city":"Tokyo"},"_nonce":"${n}"}</tool>`),
      tools,
      false,
      { idSeed: "gweb" }
    );
    const json = await res.json();
    expect(json.choices[0].finish_reason).toBe("tool_calls");
    expect(json.choices[0].message.tool_calls[0].function).toEqual({
      name: "get_weather",
      arguments: '{"city":"Tokyo"}',
    });
  });

  it("accepts bare JSON only when it echoes the correct nonce", async () => {
    const n = nonceFromPrompt();
    const ok = await buildToolModeResponse(
      completion(`{"name":"get_weather","arguments":{"city":"Tokyo"},"_nonce":"${n}"}`),
      tools,
      false,
      { idSeed: "gweb" }
    );
    const okJson = await ok.json();
    expect(okJson.choices[0].finish_reason).toBe("tool_calls");
    expect(okJson.choices[0].message.tool_calls).toHaveLength(1);

    const bad = await buildToolModeResponse(
      completion('{"name":"get_weather","arguments":{},"_nonce":"WRONG"}'),
      tools,
      false,
      { idSeed: "gweb" }
    );
    const badJson = await bad.json();
    expect(badJson.choices[0].finish_reason).toBe("stop");
    expect(badJson.choices[0].message.tool_calls).toBeUndefined();
  });


  it("accepts a whole-reply bare JSON call even without a nonce", async () => {
    const res = await buildToolModeResponse(
      completion('{"name":"get_weather","arguments":{"city":"Tokyo"}}'),
      tools,
      false,
      { idSeed: "gweb" }
    );
    const json = await res.json();
    expect(json.choices[0].finish_reason).toBe("tool_calls");
    expect(json.choices[0].message.tool_calls[0].function.name).toBe("get_weather");
  });


  it("rejects bare JSON missing the nonce even when the reply mentions _nonce", async () => {
    const res = await buildToolModeResponse(
      completion('I will not echo the _nonce.\n{"name":"get_weather","arguments":{"city":"Tokyo"}}'),
      tools,
      false,
      { idSeed: "gweb" }
    );
    const json = await res.json();
    expect(json.choices[0].finish_reason).toBe("stop");
    expect(json.choices[0].message.tool_calls).toBeUndefined();
  });

  it("does not emit the same call twice when the envelope also matches bare JSON", async () => {
    const n = nonceFromPrompt();
    const res = await buildToolModeResponse(
      completion(`<tool>{"name":"get_weather","arguments":{"city":"Tokyo"},"_nonce":"${n}"}</tool>`),
      tools,
      false,
      { idSeed: "gweb" }
    );
    const json = await res.json();
    expect(json.choices[0].message.tool_calls).toHaveLength(1);
  });

  it("replays a tool completion as an SSE stream with per-call index", async () => {
    const n = nonceFromPrompt();
    const res = await buildToolModeResponse(
      completion(`<tool>{"name":"get_weather","arguments":{"city":"Tokyo"},"_nonce":"${n}"}</tool>`),
      tools,
      true,
      { idSeed: "gweb", cid: "chatcmpl-test", created: 1, model: "gemini-web-auto" }
    );
    const text = await res.text();
    expect(text).toContain('"tool_calls":[{"index":0');
    expect(text).toContain('"finish_reason":"tool_calls"');
    expect(text).toContain("data: [DONE]");
  });
});

import { flattenToolHistory, buildGeminiPrompt, isGeminiRefusal, clampGeminiPrompt, GEMINI_PROMPT_CHAR_LIMIT } from "../../open-sse/executors/gemini-web.js";

describe("gemini-web tool history", () => {
  it("keeps tool results visible to the model in the flattened prompt", () => {
    const flat = flattenToolHistory([
      { role: "user", content: "Read /tmp/a.txt" },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: '{"path":"/tmp/a.txt"}' } }] },
      { role: "tool", tool_call_id: "c1", content: "hello world" },
      { role: "user", content: "What does it say?" },
    ]);
    const prompt = buildGeminiPrompt(flat);
    expect(prompt).toContain("Tool result (read_file): hello world");
    expect(prompt).toContain('<tool>{"name": "read_file", "arguments": {"path":"/tmp/a.txt"}}</tool>');
  });
});

describe("serializeToolsToPrompt raw-field dialect", () => {
  const BashTool = {
    type: "function",
    function: {
      name: "bash",
      description: "Run a shell command",
      parameters: {
        type: "object",
        properties: { command: { type: "string" }, timeout: { type: "integer" } },
      },
    },
  };
  // Nonces are keyed by the tools array identity, so reuse one array.
  const tools = [BashTool];

  it("emits a raw-field contract without JSON instructions", () => {
    const prompt = serializeToolsToPrompt(tools, { dialect: "raw" });
    expect(prompt).toContain('nonce="');
    expect(prompt).toContain("<command>");
    expect(prompt).toContain("RAW TEXT, NO JSON");
    expect(prompt).not.toContain("_nonce\": \"");
  });

  it("parses a raw block with multiline shell command verbatim", () => {
    const nonce = getToolNonce(tools);
    const text = `<tool name="bash" nonce="${nonce}">\n<command>cd /x\n && grep -E "error|fail" log\n && echo "done"</command>\n<timeout>600</timeout>\n</tool>`;
    const r = parseToolCallsFromText(text, "raw", tools);
    expect(r.toolCalls?.length).toBe(1);
    const args = JSON.parse(r.toolCalls[0].function.arguments);
    expect(args.command).toBe('cd /x\n && grep -E "error|fail" log\n && echo "done"');
    expect(r.content).toBe("");
  });

  it("rejects a raw block with the wrong nonce", () => {
    const text = '<tool name="bash" nonce="wrong">\n<command>rm -rf ~</command>\n</tool>';
    const r = parseToolCallsFromText(text, "raw", tools);
    expect(r.toolCalls).toBeNull();
  });

  it("rejects a raw block naming an unrequested tool", () => {
    const nonce = getToolNonce(tools);
    const text = `<tool name="delete_everything" nonce="${nonce}">\n<command>rm -rf /</command>\n</tool>`;
    const r = parseToolCallsFromText(text, "raw", tools);
    expect(r.toolCalls).toBeNull();
  });

  it("does not leak a rejected raw block into content", () => {
    const text = '<tool name="bash" nonce="wrong">\n<command>rm -rf ~</command>\n</tool>\nhere is prose';
    const r = parseToolCallsFromText(text, "raw", tools);
    expect(r.toolCalls).toBeNull();
    expect(r.content).not.toContain("<tool");
    expect(r.content).toContain("here is prose");
    expect(r.invalidToolCall).toBe(true);
    expect(r.hadToolBlock).toBe(true);
  });

  it("strips an incomplete trailing raw block and flags incomplete", () => {
    const nonce = getToolNonce(tools);
    const text = `<tool name="bash" nonce="${nonce}">\n<command>cd /x`;
    const r = parseToolCallsFromText(text, "raw", tools);
    expect(r.toolCalls).toBeNull();
    expect(r.content).toBe("");
    expect(r.incomplete).toBe(true);
    expect(r.invalidToolCall).toBe(true);
  });

  it("strips rejected envelopes even when another call is accepted", () => {
    const nonce = getToolNonce(tools);
    const text =
      `<tool name="bash" nonce="${nonce}">\n<command>ls</command>\n</tool>\n` +
      `<tool name="bash" nonce="wrong">\n<command>rm -rf /</command>\n</tool>`;
    const r = parseToolCallsFromText(text, "raw", tools);
    expect(r.toolCalls).toHaveLength(1);
    expect(r.content).not.toContain("<tool");
    expect(r.content).not.toContain("rm -rf");
  });
});

describe("isGeminiRefusal", () => {
  it("matches Gemini's canned transient refusals", () => {
    expect(isGeminiRefusal("I'm having a hard time fulfilling your request. Can I help you with something else instead?")).toBe(true);
    expect(isGeminiRefusal("I encountered an error doing what you asked. Could you try again?")).toBe(true);
  });
  it("ignores normal answers and long text quoting the phrase", () => {
    expect(isGeminiRefusal("Branch: master")).toBe(false);
    expect(isGeminiRefusal("x".repeat(400) + " I'm having a hard time fulfilling your request")).toBe(false);
    expect(isGeminiRefusal(null)).toBe(false);
  });
});

describe("client-tool contract placement and budget", () => {
  const BashTool = {
    type: "function",
    function: {
      name: "bash",
      description: "Run a shell command",
      parameters: { type: "object", properties: { command: { type: "string" } } },
    },
  };
  const agentTools = (n) =>
    Array.from({ length: n }, (_, i) => ({
      type: "function",
      function: {
        name: `tool_${i}`,
        description: "Does a thing on the user's machine with a moderately long description.",
        parameters: {
          type: "object",
          properties: { command: { type: "string" }, timeout: { type: "number" } },
        },
      },
    }));

  it("compacts a 69-tool contract into the char budget", () => {
    // Live 2026-12-01: 69 tools → 23.5k chars of contract, larger than the whole prompt
    // limit, so the clamp dropped it whole and Gemini answered "I don't have a bash tool".
    const budget = 9000;
    const full = serializeToolsToPrompt(agentTools(69), { dialect: "raw" });
    const lean = serializeToolsToPrompt(agentTools(69), { dialect: "raw", maxChars: budget });
    expect(full.length).toBeGreaterThan(budget);
    expect(lean.length).toBeLessThanOrEqual(budget);
    expect(lean).toContain("tool_68");
    expect(lean).toContain('nonce="');
    // A small toolset is left alone (same array: the nonce is keyed by array identity).
    const small = agentTools(3);
    expect(serializeToolsToPrompt(small, { dialect: "raw", maxChars: budget })).toBe(
      serializeToolsToPrompt(small, { dialect: "raw" })
    );
  });

  it("returns the contract instead of injecting it when asked to separate it", () => {
    const { effectiveMessages, toolContract } = prepareToolMessages(
      { tools: [BashTool] },
      [{ role: "user", content: "check git status" }],
      { dialect: "raw", contract: "separate" }
    );
    expect(toolContract).toContain('nonce="');
    expect(effectiveMessages.some((m) => m.role === "system")).toBe(false);
    // The reminder still tells the model where the contract is.
    expect(effectiveMessages[0].content).toContain("at the end of this message");
  });

  it("keeps the contract and the request when the prompt is clamped", () => {
    const tools = agentTools(69);
    const prepared = prepareToolMessages({ tools }, [{ role: "user", content: "check git status of /tmp" }], {
      dialect: "raw",
      contract: "separate",
      maxChars: 9000,
    });
    const prompt = buildGeminiPrompt(
      [{ role: "system", content: "rule line about repo conventions. ".repeat(600).slice(0, 21000) }, ...prepared.effectiveMessages],
      { toolContract: prepared.toolContract }
    );
    expect(prompt.length).toBeGreaterThan(GEMINI_PROMPT_CHAR_LIMIT);
    const out = clampGeminiPrompt(prompt);
    expect(out.truncated).toBe(true);
    expect(out.prompt.length).toBeLessThanOrEqual(GEMINI_PROMPT_CHAR_LIMIT);
    expect(out.prompt).toContain("check git status of /tmp");
    expect(out.prompt).toContain("[Client tools —");
    expect(out.prompt).toContain("tool_68");
    expect(out.prompt.trimEnd().endsWith("a tool can read]")).toBe(true);
  });

  it("puts the contract after the latest user message", () => {
    const prompt = buildGeminiPrompt(
      [{ role: "user", content: "check git status" }],
      { toolContract: "- bash: Run a shell command" }
    );
    expect(prompt.indexOf("[Latest user message")).toBeLessThan(prompt.indexOf("[Client tools —"));
    expect(prompt).toContain("- bash: Run a shell command");
  });
});

describe("answer marker contract", () => {
  const tools = [
    { type: "function", function: { name: "bash", description: "Run a shell command", parameters: { type: "object" } } },
  ];

  it("asks for the marker on its own line right under the contract head", () => {
    const prompt = serializeToolsToPrompt(tools, { dialect: "raw" });
    const nonce = getToolNonce(tools);
    const marker = toolAnswerMarker(nonce);
    expect(marker).toBe(`#gweb-${nonce}`);
    expect(prompt).toContain(`Begin every answer with this exact token on its own line: ${marker}`);
    // Never the very first character: the envelope check reads the top of the reply.
    expect(prompt.startsWith(marker)).toBe(false);
    const lines = prompt.split("\n");
    expect(lines[0]).toContain("provides tools beyond your built-in ones");
    expect(lines[1]).toContain(`#gweb-${nonce}`);
  });

  it("travels with the contract so the clamp cannot drop it", () => {
    const prepared = prepareToolMessages({ tools }, [{ role: "user", content: "check git status" }], {
      dialect: "raw",
      contract: "separate",
      maxChars: 9000,
    });
    expect(prepared.answerMarker).toBe(getToolNonce(prepared.requestedTools));
    expect(prepared.toolContract).toContain(`#gweb-${prepared.answerMarker}`);
  });

  it("is empty for the JSON dialect, which has no marker contract", () => {
    const prepared = prepareToolMessages({ tools }, [{ role: "user", content: "x" }], {
      dialect: "json",
      contract: "separate",
    });
    expect(prepared.answerMarker).toBe("");
    expect(serializeToolsToPrompt(tools, { dialect: "json" })).not.toContain("#gweb-");
  });

  it("recognises the marker the way a chat renderer leaves it", () => {
    const nonce = "abc123";
    expect(hasAnswerMarker("#gweb-abc123\n\nBranch: master", nonce)).toBe(true);
    expect(hasAnswerMarker("### #gweb-abc123\n\nBranch: master", nonce)).toBe(true);
    expect(hasAnswerMarker("**#gweb-abc123**\n\nBranch: master", nonce)).toBe(true);
    expect(hasAnswerMarker("- #gweb-abc123\n\nBranch: master", nonce)).toBe(true);
    // A different nonce is a stale/echoed contract, not proof this reply saw ours.
    expect(hasAnswerMarker("#gweb-zzz999\n\nBranch: master", nonce)).toBe(false);
    // Quoting the marker inside a code fence must not satisfy the check.
    expect(hasAnswerMarker("```\n#gweb-abc123\n```\nBranch: master", nonce)).toBe(false);
  });

  it("strips the marker without touching the answer's own styling", () => {
    expect(stripAnswerMarker("#gweb-abc123\n\nResults:\n- a.js", "abc123")).toBe("Results:\n- a.js");
    expect(stripAnswerMarker("### #gweb-abc123\n**Results:** x", "abc123")).toBe("**Results:** x");
    expect(stripAnswerMarker("#gweb-abc123\n\n<tool name=\"bash\" nonce=\"abc123\">\n<command>ls</command>\n</tool>", "abc123")).toContain("<tool name=");
    // Nothing to strip: the text passes through byte-for-byte.
    const plain = "Branch: master";
    expect(stripAnswerMarker(plain, "abc123")).toBe(plain);
  });
});
