import { describe, it, expect } from "vitest";
import {
  continueOnLength,
  continueJsonOnLength,
  detectIncompleteStop,
  CONTINUE_PROMPT,
  CONTINUE_CORRUPTED_PROMPT,
  CONTINUE_INCOMPLETE_PROMPT,
  CONTINUE_BARE_LIST_PROMPT,
} from "../../open-sse/services/lengthContinuation.js";

const enc = new TextEncoder();
const frame = (delta, finish = null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const sse = (frames) => new Response(new ReadableStream({
  start(c) { for (const f of frames) c.enqueue(enc.encode(f)); c.close(); },
}), { status: 200, headers: { "content-type": "text/event-stream" } });

async function collect(res) {
  const raw = await res.text();
  const objs = raw.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)));
  return {
    raw,
    text: objs.map((o) => o.choices[0].delta.content || "").join(""),
    finishes: objs.map((o) => o.choices[0].finish_reason).filter(Boolean),
  };
}

const body = { messages: [{ role: "user", content: "write long" }], stream: true };

describe("continueOnLength", () => {
  it("splices the next member's continuation into one stream", async () => {
    const calls = [];
    const first = sse([frame({ content: "Hello " }), frame({}, "length"), "data: [DONE]\n\n"]);
    const out = continueOnLength(first, {
      body, models: ["a", "b"], from: 0,
      handleSingleModel: async (b, m) => { calls.push({ b, m }); return sse([frame({ content: "world" }), frame({}, "stop"), "data: [DONE]\n\n"]); },
    });
    const r = await collect(out);
    expect(r.text).toBe("Hello world");
    expect(r.finishes).toEqual(["stop"]);
    expect(r.raw.match(/\[DONE\]/g)).toHaveLength(1);
    expect(calls[0].m).toBe("b");
    expect(calls[0].b.messages.slice(-2)).toEqual([{ role: "assistant", content: "Hello " }, { role: "user", content: CONTINUE_PROMPT }]);
  });

  it("trims a restarted word at the seam", async () => {
    const first = sse([frame({ content: "thirteen, fourte" }), frame({}, "length")]);
    const r = await collect(continueOnLength(first, { body, models: ["a", "b"], from: 0, handleSingleModel: async () => sse([frame({ content: "fourteen, fifteen" }), frame({}, "stop")]) }));
    expect(r.text).toBe("thirteen, fourteen, fifteen");
  });

  it("reports each continuation hop through onHops", async () => {
    const hops = [];
    let n = 0;
    const leg = () => sse([frame({ content: `p${n++}` }), frame({}, "length"), "data: [DONE]\n\n"]);
    const out = continueOnLength(leg(), {
      body, models: ["a", "b"], from: 0, maxHops: 2,
      onHops: (h, reason) => hops.push([h, reason]),
      handleSingleModel: async () => leg(),
    });
    await collect(out);
    expect(hops).toEqual([[1, "length"], [2, "length"]]);
  });

  it("stops continuation when the maxAddedMs wall-clock budget is reached", async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let calls = 0;
    const first = sse([frame({ content: "a" }), frame({}, "length"), "data: [DONE]\n\n"]);
    const out = continueOnLength(first, {
      body, models: ["a", "b"], from: 0, maxHops: 10, maxAddedMs: 40,
      handleSingleModel: async () => {
        calls++;
        await sleep(60);
        return sse([frame({ content: "b" }), frame({}, "length"), "data: [DONE]\n\n"]);
      },
    });
    const r = await collect(out);
    expect(calls).toBe(1);
    expect(r.text).toBe("ab");
    expect(r.finishes).toEqual(["length"]);
  });

  it("stops after maxHops and keeps finish_reason length", async () => {
    let n = 0;
    const leg = () => sse([frame({ content: `p${n++}` }), frame({}, "length"), "data: [DONE]\n\n"]);
    const out = continueOnLength(leg(), { body, models: ["a", "b"], from: 0, maxHops: 2, handleSingleModel: async () => leg() });
    const r = await collect(out);
    expect(r.text).toBe("p0p1p2");
    expect(r.finishes).toEqual(["length"]);
  });

  it("continues on the next member with the original body when a length stop produced no text", async () => {
    const calls = [];
    const first = sse([frame({ content: "" }), frame({}, "length"), "data: [DONE]\n\n"]);
    const out = continueOnLength(first, {
      body,
      models: ["a", "b"],
      from: 0,
      handleSingleModel: async (b, m) => { calls.push({ b, m }); return sse([frame({ content: "ok" }), frame({}, "stop"), "data: [DONE]\n\n"]); },
    });
    const r = await collect(out);
    expect(r.text).toBe("ok");
    expect(r.finishes).toEqual(["stop"]);
    expect(calls[0].m).toBe("b");
    expect(JSON.stringify(calls[0].b)).toBe(JSON.stringify(body));
  });

  it("does not continue a cut-off tool call", async () => {
    let called = false;
    const first = sse([frame({ content: "x", tool_calls: [{ index: 0, function: { name: "f", arguments: "{" } }] }), frame({}, "length")]);
    const r = await collect(continueOnLength(first, { body, models: ["a", "b"], from: 0, handleSingleModel: async () => { called = true; } }));
    expect(called).toBe(false);
    expect(r.finishes).toEqual(["length"]);
  });

  it("logs why a length stop was not continued", async () => {
    const warns = [];
    const log = { info() {}, warn: (_t, m) => warns.push(m) };
    const first = sse([frame({ content: "x", tool_calls: [{ index: 0, function: { name: "f", arguments: "{" } }] }), frame({}, "length")]);
    await collect(continueOnLength(first, { body, models: ["a", "b"], from: 0, log, handleSingleModel: async () => { throw new Error("unexpected"); } }));
    expect(warns).toEqual(["length not continued: cut-off tool call"]);
  });

  it("does not retry when the hop limit is reached with empty text", async () => {
    const warns = [];
    const leg = () => sse([frame({ content: "" }), frame({}, "length"), "data: [DONE]\n\n"]);
    const log = { info() {}, warn: (_t, m) => warns.push(m) };
    const out = continueOnLength(leg(), { body, models: ["a", "b"], from: 0, maxHops: 2, log, handleSingleModel: async () => leg() });
    const r = await collect(out);
    expect(r.text).toBe("");
    expect(r.finishes).toEqual(["length"]);
    expect(warns.some((w) => w.includes("hop limit 2 reached"))).toBe(true);
  });

  it("ends with length + [DONE] when the continuation fails", async () => {
    const first = sse([frame({ content: "Hi" }), frame({}, "length"), "data: [DONE]\n\n"]);
    const r = await collect(continueOnLength(first, { body, models: ["a", "b"], from: 0, handleSingleModel: async () => new Response("x", { status: 503 }) }));
    expect(r.text).toBe("Hi");
    expect(r.finishes).toEqual(["length"]);
    expect(r.raw.match(/\[DONE\]/g)).toHaveLength(1);
  });
});

import { addUsage, joinSeam } from "../../open-sse/services/lengthContinuation.js";

const json = (obj) => new Response(JSON.stringify(obj), { status: 200, headers: { "content-type": "application/json" } });
const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

describe("usage + other formats", () => {
  it("sums usage of cut legs into the final usage frame", async () => {
    const first = sse([frame({ content: "a" }), `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "length" }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`]);
    const second = sse([frame({ content: "b" }), `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 3 } })}\n\n`]);
    const r = await collect(continueOnLength(first, { body, models: ["a", "b"], from: 0, handleSingleModel: async () => second }));
    expect(r.text).toBe("ab");
    expect(r.raw).toContain('"completion_tokens":8');
    expect(r.raw).toContain('"prompt_tokens":22');
  });

  it("splices a Claude stream", async () => {
    const leg1 = sse([ev("message_start", { message: { usage: { input_tokens: 4, output_tokens: 0 } } }), ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } }), ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Hi " } }), ev("message_delta", { delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 2 } }), ev("message_stop", {})]);
    const leg2 = sse([ev("message_start", { message: { usage: { input_tokens: 9, output_tokens: 0 } } }), ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } }), ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: "there" } }), ev("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } }), ev("message_stop", {})]);
    const r = await (await continueOnLength(leg1, { body, models: ["a", "b"], from: 0, handleSingleModel: async () => leg2 })).text();
    const text = [...r.matchAll(/"text_delta","text":"([^"]*)"/g)].map((m) => m[1]).join("");
    expect(text).toBe("Hi there");
    expect(r.match(/event: message_stop/g)).toHaveLength(1);
    expect(r).toContain('"stop_reason":"end_turn"');
  });

  it("splices a Responses stream", async () => {
    const leg1 = sse([ev("response.output_text.delta", { delta: "Yo " }), ev("response.incomplete", { response: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, usage: { input_tokens: 3, output_tokens: 2 } } })]);
    const leg2 = sse([ev("response.output_text.delta", { delta: "you" }), ev("response.completed", { response: { status: "completed", usage: { input_tokens: 5, output_tokens: 1 } } })]);
    const r = await (await continueOnLength(leg1, { body, models: ["a", "b"], from: 0, handleSingleModel: async () => leg2 })).text();
    const text = [...r.matchAll(/"delta":"([^"]*)"/g)].map((m) => m[1]).join("");
    expect(text).toBe("Yo you");
    expect(r).toContain('"output_tokens":3');
    expect(r).toContain("response.completed");
  });

  it("does not continue when client set max_tokens", async () => {
    let called = 0;
    const first = sse([frame({ content: "a" }), frame({}, "length")]);
    const out = continueOnLength(first, {
      body: { ...body, max_tokens: 20 }, models: ["a", "b"], from: 0, maxHops: 4,
      handleSingleModel: async () => { called++; return sse([frame({ content: "b" }), frame({}, "stop")]); },
    });
    const r = await collect(out);
    expect(called).toBe(0);
    expect(r.text).toBe("a");
  });

  it("joins non-stream OpenAI JSON legs and sums usage", async () => {
    const first = json({ choices: [{ message: { role: "assistant", content: "Hello " }, finish_reason: "length" }], usage: { prompt_tokens: 2, completion_tokens: 4 } });
    const out = await continueJsonOnLength(first, { body: { messages: body.messages }, models: ["a", "b"], from: 0, handleSingleModel: async () => json({ choices: [{ message: { content: "world" }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 2 } }) });
    const j = await out.json();
    expect(j.choices[0].message.content).toBe("Hello world");
    expect(j.choices[0].finish_reason).toBe("stop");
    expect(j.usage).toEqual({ prompt_tokens: 5, completion_tokens: 6 });
  });

  it("does not continue JSON when client set max_tokens", async () => {
    let called = 0;
    const first = json({ choices: [{ message: { content: "Hello" }, finish_reason: "length" }], usage: { prompt_tokens: 2, completion_tokens: 4 } });
    const out = await continueJsonOnLength(first, {
      body: { messages: body.messages, max_tokens: 20 }, models: ["a", "b"], from: 0,
      handleSingleModel: async () => { called++; return json({ choices: [{ message: { content: " world" }, finish_reason: "stop" }] }); },
    });
    expect(called).toBe(0);
    expect(out).toBe(first);
  });

  it("passes complete non-stream JSON through untouched", async () => {
    const res = json({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] });
    expect(await continueJsonOnLength(res, { body, models: ["a"], from: 0, handleSingleModel: async () => { throw new Error("no"); } })).toBe(res);
  });

  it("addUsage sums only numeric token keys", () => {
    expect(addUsage({ prompt_tokens: 1 }, { prompt_tokens: 2, completion_tokens: 3 })).toEqual({ prompt_tokens: 3, completion_tokens: 3 });
  });

  it("folds leading seam newlines cleanly", () => {
    expect(joinSeam("twenty,", "\n\ntwenty-one")).toBe("twenty, twenty-one");
    expect(joinSeam("twenty, ", "\n\ntwenty-one")).toBe("twenty, twenty-one");
  });

  it("joins non-stream Claude JSON legs and sums usage", async () => {
    const first = json({ id: "msg_1", type: "message", role: "assistant", content: [{ type: "text", text: "One, " }], stop_reason: "max_tokens", usage: { input_tokens: 10, output_tokens: 4 } });
    const out = await continueJsonOnLength(first, {
      body: { messages: body.messages }, models: ["a", "b"], from: 0,
      handleSingleModel: async () => json({ id: "msg_2", type: "message", role: "assistant", content: [{ type: "text", text: "two" }], stop_reason: "end_turn", usage: { input_tokens: 15, output_tokens: 2 } }),
    });
    const j = await out.json();
    expect(j.content).toEqual([{ type: "text", text: "One, two" }]);
    expect(j.stop_reason).toBe("end_turn");
    expect(j.usage).toEqual({ input_tokens: 25, output_tokens: 6 });
  });

  it("joins non-stream Responses JSON legs and clears incomplete_details", async () => {
    const first = json({
      id: "resp_1", object: "response", status: "incomplete", incomplete_details: { reason: "max_output_tokens" },
      output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Alpha " }] }],
      usage: { input_tokens: 8, output_tokens: 3, total_tokens: 11 },
    });
    const out = await continueJsonOnLength(first, {
      body: { input: "list" }, models: ["a", "b"], from: 0,
      handleSingleModel: async () => json({
        id: "resp_2", object: "response", status: "completed",
        output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "\nBeta" }] }],
        usage: { input_tokens: 12, output_tokens: 2, total_tokens: 14 },
      }),
    });
    const j = await out.json();
    expect(j.status).toBe("completed");
    expect(j.incomplete_details).toBeUndefined();
    expect(j.output[0].content[0].text).toBe("Alpha Beta");
    expect(j.usage).toEqual({ input_tokens: 20, output_tokens: 5, total_tokens: 25 });
  });

  it("remaps Responses output_index and sequence_number across spliced SSE legs", async () => {
    const leg1 = sse([
      ev("response.created", { sequence_number: 0, response: { id: "r1", status: "in_progress" } }),
      ev("response.output_item.added", { sequence_number: 1, output_index: 0, item: { id: "m1", type: "message" } }),
      ev("response.output_text.delta", { sequence_number: 2, output_index: 0, delta: "A" }),
      ev("response.output_item.done", { sequence_number: 3, output_index: 0, item: { id: "m1", type: "message", content: [{ type: "output_text", text: "A" }] } }),
      ev("response.incomplete", { sequence_number: 4, response: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [], usage: { input_tokens: 5, output_tokens: 1 } } }),
    ]);
    const leg2 = sse([
      ev("response.created", { sequence_number: 0, response: { id: "r2", status: "in_progress" } }),
      ev("response.output_item.added", { sequence_number: 1, output_index: 0, item: { id: "m2", type: "message" } }),
      ev("response.output_text.delta", { sequence_number: 2, output_index: 0, delta: "B" }),
      ev("response.output_item.done", { sequence_number: 3, output_index: 0, item: { id: "m2", type: "message", content: [{ type: "output_text", text: "B" }] } }),
      ev("response.completed", { sequence_number: 4, response: { status: "completed", output: [], usage: { input_tokens: 7, output_tokens: 1 } } }),
    ]);
    const raw = await (await continueOnLength(leg1, { body: { input: "hi" }, models: ["a", "b"], from: 0, handleSingleModel: async () => leg2 })).text();
    const objs = raw.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)));
    expect(objs.filter((o) => o.type === "response.created")).toHaveLength(1);
    expect(objs.map((o) => o.sequence_number)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(objs.filter((o) => o.type === "response.output_item.added").map((o) => o.output_index)).toEqual([0, 1]);
    const done = objs.find((o) => o.type === "response.completed");
    expect(done.response.output.map((i) => i.id)).toEqual(["m1", "m2"]);
    expect(done.response.usage).toEqual({ input_tokens: 12, output_tokens: 2 });
  });
});

describe("incomplete / corrupted stop auto-continuation", () => {
  const garbledReply =
    "Tôi sẽ kiểm tra chi tiết từng màn hình để đảmKi bảo đa ngôn ngữểm tra lại\n" +
    " toàn đã được bộ màn hình xem implement đầy đủ.\n\n" +
    " @@ đã hoàn thành việcCALL_TOOL#4 implement đa ngôn ngữ9bde1 chưa\n\n" +
    " Đã chạy64 name=b audit script `scriptsash";

  it("detects leaked/interleaved CALL_TOOL# markers and unclosed code/backticks/cutoffs", () => {
    expect(detectIncompleteStop(garbledReply)).toBe("leaked_tool_call");
    expect(detectIncompleteStop("Checking now @@CALL_TOOL#49bde164 name=bash")).toBe("leaked_tool_call");
    expect(detectIncompleteStop(
      "atem:function_calls\n <atem:invoke name=\"bash\">cat open-sse/providers/registry/vertex-ai-express.js</atem:invoke>\n </atem:function_calls>"
    )).toBe("leaked_tool_call");
    expect(detectIncompleteStop("<minimax:tool_call><invoke name=\"bash\"></minimax:tool_call>")).toBe("leaked_tool_call");
    expect(detectIncompleteStop("<|FunctionCallBegin|>bash<|FunctionCallEnd|>")).toBe("leaked_tool_call");
    expect(detectIncompleteStop("<｜DSML｜function_calls>")).toBe("leaked_tool_call");
    expect(detectIncompleteStop('{"name": "bash", "arguments": {"cmd": "ls"}}', { requestHasTools: true })).toBe("leaked_tool_call");
    expect(detectIncompleteStop("Running <tool_call>{\"name\":\"bash\"")).toBe("leaked_tool_call");
    expect(detectIncompleteStop("<tool_call>{\"name\":\"bash\"}</tool_call>", { requestHasTools: true })).toBe("leaked_tool_call");
    expect(detectIncompleteStop("Example: <tool_call>{\"name\":\"bash\"}</tool_call>")).toBeNull();
    expect(detectIncompleteStop("```js\nconst a = 1;")).toBe("unclosed_code_fence");
    expect(detectIncompleteStop("```js\nconst a = 1;\n```")).toBeNull();
    expect(detectIncompleteStop("Đã chạy audit script `scriptsash")).toBe("unclosed_backtick");
    expect(detectIncompleteStop("Đã chạy audit script `scripts/audit.sh`.")).toBeNull();
    expect(detectIncompleteStop("The files are a.js,")).toBe("abrupt_cutoff");
    expect(detectIncompleteStop("Tôi sẽ kiểm tra chi tiết từng màn hình:")).toBe("abrupt_cutoff");
    expect(detectIncompleteStop("Tôi sẽ kiểm tra chi tiết từng màn hình.", { requestHasTools: true })).toBe("stalled_intent");
    expect(detectIncompleteStop("Tôi sẽ kiểm tra chi tiết từng màn hình.", { requestHasTools: false })).toBeNull();
    expect(detectIncompleteStop("<thinking>Let me analyze the problem")).toBe("unclosed_thinking");
    expect(detectIncompleteStop('{"items": [1, 2, 3', { requestHasTools: false })).toBe("unclosed_json");
    expect(detectIncompleteStop('{"a": {"b": 1}', { requestHasTools: false })).toBe("unclosed_json");
    expect(detectIncompleteStop("1. First step\n2.")).toBe("abrupt_cutoff");
    expect(detectIncompleteStop("See [details](")).toBe("abrupt_cutoff");
    expect(detectIncompleteStop("Tôi đang kiểm tra để đảmKi bảo đa ngôn ngữểm tra lại toàn bộ màn hình")).toBe("interleaved_text");
    expect(detectIncompleteStop("Checking the same line again. ".repeat(6).trim())).toBe("repetition_loop");
    expect(detectIncompleteStop(
      "This is a long prose explanation that keeps going for more than eighty characters and suddenly cuts off mid sentence"
    )).toBe("mid_sentence_cutoff");
    expect(detectIncompleteStop("", { sawReasoning: true })).toBe("reasoning_only");
    expect(detectIncompleteStop(
      " /workspace/openspec/changes/stabilize-overlay-polish-and-doc-gaps/tasks.md:1-\n" +
      " 120\n" +
      " /workspace/openspec/changes/stabilize-overlay-polish-and-doc-gaps/proposal.md\n" +
      " :1-200\n" +
      " /workspace/openspec/changes/stabilize-overlay-polish-and-doc-gaps/design.md:1\n" +
      " -200\n" +
      " /workspace/openspec/config.yaml:1-200"
    )).toBe("bare_file_list");
    expect(detectIncompleteStop("src/a.js\nsrc/b.js", { requestHasTools: true })).toBe("bare_file_list");
    expect(detectIncompleteStop("src/a.js\nsrc/b.js", { requestHasTools: false })).toBeNull();
    expect(detectIncompleteStop("diff --git a/x b/x\n@@ -1,3 +1,4 @@\n+line")).toBeNull();
    expect(detectIncompleteStop("OK")).toBeNull();
  });

  it("auto-continues bare file/line-range list across multiple hops until request completes", async () => {
    const bareList =
      "/workspace/openspec/changes/stabilize-overlay-polish-and-doc-gaps/tasks.md:1-\n120\n" +
      "/workspace/openspec/config.yaml:1-200";
    const calls = [];
    const first = sse([frame({ content: bareList }), frame({}, "stop"), "data: [DONE]\n\n"]);
    const out = continueOnLength(first, {
      body: { ...body, tools: [{ type: "function", function: { name: "read" } }] },
      models: ["a", "b"],
      from: 0,
      handleSingleModel: async (b) => {
        calls.push(b);
        if (calls.length === 1) {
          return sse([frame({ content: "Tôi sẽ kiểm tra chi tiết từng file." }), frame({}, "stop"), "data: [DONE]\n\n"]);
        }
        return sse([
          frame({ content: "", tool_calls: [{ index: 0, id: "tc_1", type: "function", function: { name: "read", arguments: "{}" } }] }),
          frame({}, "tool_calls"),
          "data: [DONE]\n\n",
        ]);
      },
    });
    const r = await collect(out);
    expect(calls).toHaveLength(2);
    expect(calls[0].messages.at(-1)).toEqual({ role: "user", content: CONTINUE_BARE_LIST_PROMPT });
    expect(r.finishes).toEqual(["tool_calls"]);
  });

  it("stops instead of looping when a continuation leg repeats the exact same incomplete text", async () => {
    let calls = 0;
    const broken = "1. First step\n2.";
    const first = sse([frame({ content: broken }), frame({}, "stop"), "data: [DONE]\n\n"]);
    const out = continueOnLength(first, {
      body, models: ["a", "b", "c"], from: 0, maxHops: 2,
      handleSingleModel: async () => {
        calls++;
        return sse([frame({ content: broken }), frame({}, "stop"), "data: [DONE]\n\n"]);
      },
    });
    const r = await collect(out);
    expect(calls).toBe(1);
    expect(r.finishes).toEqual(["stop"]);
  });

  it("auto-continues when reasoning_content was emitted with no visible content", async () => {
    const first = sse([frame({ reasoning_content: "Thinking..." }), frame({}, "stop"), "data: [DONE]\n\n"]);
    const out = continueOnLength(first, {
      body, models: ["a", "b"], from: 0,
      handleSingleModel: async () => sse([frame({ content: "Final answer." }), frame({}, "stop"), "data: [DONE]\n\n"]),
    });
    const r = await collect(out);
    expect(r.text).toBe("Final answer.");
    expect(r.finishes).toEqual(["stop"]);
  });

  it("falls back to the next combo member if the first continuation candidate fails", async () => {
    const tried = [];
    const first = sse([frame({ content: "Start " }), frame({}, "length"), "data: [DONE]\n\n"]);
    const out = continueOnLength(first, {
      body, models: ["a", "b", "c"], from: 0,
      handleSingleModel: async (_b, m) => {
        tried.push(m);
        if (m === "b") return new Response("down", { status: 503 });
        return sse([frame({ content: "Finish." }), frame({}, "stop"), "data: [DONE]\n\n"]);
      },
    });
    const r = await collect(out);
    expect(tried).toEqual(["b", "c"]);
    expect(r.text).toBe("Start Finish.");
    expect(r.finishes).toEqual(["stop"]);
  });

  it("auto-continues OpenAI SSE when finish_reason=stop has leaked CALL_TOOL# / garbled text", async () => {
    const calls = [];
    const first = sse([frame({ content: garbledReply }), frame({}, "stop"), "data: [DONE]\n\n"]);
    const out = continueOnLength(first, {
      body, models: ["a", "b"], from: 0,
      handleSingleModel: async (b, m) => {
        calls.push({ b, m });
        return sse([frame({ content: "\nHoàn tất kiểm tra." }), frame({}, "stop"), "data: [DONE]\n\n"]);
      },
    });
    const r = await collect(out);
    expect(calls).toHaveLength(1);
    expect(calls[0].b.messages.at(-1)).toEqual({ role: "user", content: CONTINUE_CORRUPTED_PROMPT });
    expect(r.text).toContain("Hoàn tất kiểm tra.");
    expect(r.finishes).toEqual(["stop"]);
    expect(r.raw.match(/\[DONE\]/g)).toHaveLength(1);
  });

  it("auto-continues OpenAI SSE on unexpected EOF without finish_reason", async () => {
    const calls = [];
    const first = sse([frame({ content: "Đang kiểm tra màn hình..." })]);
    const out = continueOnLength(first, {
      body, models: ["a", "b"], from: 0,
      handleSingleModel: async (b) => {
        calls.push(b);
        return sse([frame({ content: " Xong." }), frame({}, "stop"), "data: [DONE]\n\n"]);
      },
    });
    const r = await collect(out);
    expect(calls).toHaveLength(1);
    expect(calls[0].messages.at(-1)).toEqual({ role: "user", content: CONTINUE_INCOMPLETE_PROMPT });
    expect(r.text).toBe("Đang kiểm tra màn hình... Xong.");
    expect(r.finishes).toEqual(["stop"]);
  });

  it("auto-continues Claude SSE when end_turn leaves an unclosed code fence and stops once closed", async () => {
    let hops = 0;
    const leg1 = sse([
      ev("message_start", { type: "message_start", message: { usage: { input_tokens: 10 } } }),
      ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
      ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "```js\nconst x = 1" } }),
      ev("content_block_stop", { type: "content_block_stop", index: 0 }),
      ev("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } }),
      ev("message_stop", { type: "message_stop" }),
    ]);
    const leg2 = sse([
      ev("message_start", { type: "message_start", message: { usage: { input_tokens: 20 } } }),
      ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
      ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "\n```" } }),
      ev("content_block_stop", { type: "content_block_stop", index: 0 }),
      ev("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } }),
      ev("message_stop", { type: "message_stop" }),
    ]);
    const raw = await (await continueOnLength(leg1, {
      body, models: ["a", "b"], from: 0,
      handleSingleModel: async () => { hops++; return leg2; },
    })).text();
    expect(hops).toBe(1);
    const objs = raw.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)));
    expect(objs.filter((o) => o.type === "message_stop")).toHaveLength(1);
    const text = objs.filter((o) => o.type === "content_block_delta").map((o) => o.delta.text).join("");
    expect(text).toBe("```js\nconst x = 1\n```");
  });

  it("auto-continues non-stream OpenAI JSON with garbled tool marker and preserves continuation tool_calls", async () => {
    const first = json({
      id: "chat_1", object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: garbledReply }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
    });
    const out = await continueJsonOnLength(first, {
      body: { ...body, tools: [{ type: "function", function: { name: "bash" } }] },
      models: ["a", "b"], from: 0,
      handleSingleModel: async () => json({
        id: "chat_2", object: "chat.completion",
        choices: [{
          index: 0,
          message: { role: "assistant", content: "", tool_calls: [{ id: "tc_1", type: "function", function: { name: "bash", arguments: "{}" } }] },
          finish_reason: "tool_calls",
        }],
        usage: { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 },
      }),
    });
    const j = await out.json();
    expect(j.choices[0].finish_reason).toBe("tool_calls");
    expect(j.choices[0].message.tool_calls).toHaveLength(1);
    expect(j.usage).toEqual({ prompt_tokens: 40, completion_tokens: 25, total_tokens: 65 });
  });
});
