// Streaming usage-wall detection: a 2xx SSE stream whose text is a quota/allowance notice
// must be reported as "notice" so the caller rotates the account instead of streaming the
// wall to the client.
import { describe, it, expect } from "vitest";
import { peekStreamForContent, reconstructStream } from "../../open-sse/services/emptyFailover.js";

const enc = new TextEncoder();
const dec = new TextDecoder();

function sseStream(frames) {
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      if (i >= frames.length) { controller.close(); return; }
      controller.enqueue(enc.encode(frames[i]));
      i++;
    },
  });
}

const SYNAP = [
  "[Synap402 notice — not model output]\n",
  "The free Synap402 allowance of this account is used up for today, so this\n",
  "request was not sent to the model and nothing was charged.\n",
  "The free allowance resets at 00:00 UTC (2026-12-03T00:00:00.000Z).\n",
];

// OpenAI chat frames carrying `text` in one delta.
const oa = (text) => `data: ${JSON.stringify({ id: "x", choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\n`;
const oaStop = `data: {"id":"x","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n`;

describe("peekStreamForContent — usage wall over SSE", () => {
  it("detects the Synap402 wall split across many OpenAI frames", async () => {
    const p = await peekStreamForContent(sseStream(SYNAP.map(oa).concat(oaStop)), { minNoticeChars: 200 });
    expect(p.outcome).toBe("notice");
    expect(p.text).toContain("Synap402");
  });

  it("default options still detect a wall (combos pass no minNoticeChars)", async () => {
    const p = await peekStreamForContent(sseStream(SYNAP.map(oa).concat(oaStop)));
    expect(p.outcome).toBe("notice");
  });

  it("detects a wall in the Anthropic Messages client format", async () => {
    const claude = SYNAP.map((t) => `data: ${JSON.stringify({
      type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t },
    })}\n\n`);
    const stop = `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" } })}\n\n`;
    const p = await peekStreamForContent(sseStream(claude.concat(stop)), { minNoticeChars: 200 });
    expect(p.outcome).toBe("notice");
  });

  it("detects a wall in the OpenAI Responses client format", async () => {
    const resp = SYNAP.map((t) => `data: ${JSON.stringify({
      type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: t,
    })}\n\n`);
    const done = `data: ${JSON.stringify({ type: "response.completed", response: { id: "r", status: "completed" } })}\n\n`;
    const p = await peekStreamForContent(sseStream(resp.concat(done)), { minNoticeChars: 200 });
    expect(p.outcome).toBe("notice");
  });

  it("a real answer is NOT a notice and replays byte-faithfully", async () => {
    const frames = [
      oa("When you hit a rate limit, retry with exponential backoff and respect Retry-After."),
      oaStop,
    ];
    const p = await peekStreamForContent(sseStream(frames), { minNoticeChars: 200 });
    expect(p.outcome).toBe("content");

    const rd = reconstructStream(p.head, p.reader).getReader();
    let out = "";
    while (true) { const { done, value } = await rd.read(); if (done) break; out += dec.decode(value); }
    expect(out).toBe(frames.join(""));
  });

  it("minNoticeChars only delays the commit, it does not swallow a short real answer", async () => {
    const frames = [oa("Hello!"), oaStop];
    const p = await peekStreamForContent(sseStream(frames), { minNoticeChars: 200 });
    expect(p.outcome).toBe("content");
    const rd = reconstructStream(p.head, p.reader).getReader();
    let out = "";
    while (true) { const { done, value } = await rd.read(); if (done) break; out += dec.decode(value); }
    expect(out).toBe(frames.join(""));
    expect(out).toContain("Hello!");
  });

  it("detects echoed harness context split across OpenAI, Claude, and Responses SSE frames", async () => {
    const echoChunks = [
      "/workspace: /Users/thanhtu1/persona/9router1\n",
      " range: m00086–m01490\n",
      " summary: feature 003-auto-response-cache implementation complete.\n",
      "<system-reminder source=\"graphify\">hint</system-reminder>",
    ];

    const oaEcho = await peekStreamForContent(sseStream(echoChunks.map(oa).concat(oaStop)), { minNoticeChars: 200 });
    expect(oaEcho.outcome).toBe("echo");

    const claudeEcho = await peekStreamForContent(
      sseStream(
        echoChunks
          .map((t) => `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } })}\n\n`)
          .concat(`data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" } })}\n\n`)
      ),
      { minNoticeChars: 200 }
    );
    expect(claudeEcho.outcome).toBe("echo");

    const respEcho = await peekStreamForContent(
      sseStream(
        echoChunks
          .map((t) => `data: ${JSON.stringify({ type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: t })}\n\n`)
          .concat(`data: ${JSON.stringify({ type: "response.completed", response: { id: "r", status: "completed" } })}\n\n`)
      ),
      { minNoticeChars: 200 }
    );
    expect(respEcho.outcome).toBe("echo");
  });

  it("does not misclassify normal answers starting with Work or workspace: as echo", async () => {
    const frames1 = [oa("Work on the auth module next."), oaStop];
    const p1 = await peekStreamForContent(sseStream(frames1), { minNoticeChars: 200 });
    expect(p1.outcome).toBe("content");

    const frames2 = [oa("workspace: foo\n"), oa("Here is my actual answer."), oaStop];
    const p2 = await peekStreamForContent(sseStream(frames2), { minNoticeChars: 200 });
    expect(p2.outcome).toBe("content");
  });
});
