import { describe, it, expect } from "vitest";
import {
  isConfusedReplyText,
  isLeakedToolMarkupText,
  isRetryableWebReplyText,
  inspectConfusedReply,
  settleConfusedReply,
  WEB_MIRROR_PROVIDERS,
} from "../../open-sse/services/confusedReply.js";

const LIVE_ECHO =
  "It looks like you pasted a system prompt block for a coding assistant harness " +
  "(filesystem rules, tool schemas, then a user message). What would you like help with today?";

// Verbatim `providerResponse` captured from ~/.9router-dev/db/data.sqlite at
// 2026-12-01T01:40:38Z for a real 40k-token `harness:pi` stream request.
const LIVE_PI_ECHO =
  "It looks like you pasted system instructions for a pi coding assistant, but didn't " +
  "include a specific request or task yet.\n\nWhat would you like to work on? (Note: If you " +
  "end up needing Google Drive, Google Sheets, or Google Workspace tools in this session, " +
  "Gemini Apps Activity is currently turned off in your Google Account settings and can be " +
  "enabled at https://myactivity.google.com/product/gemini.)";

describe("isConfusedReplyText", () => {
  it("matches the live gemini-web echo of a pasted system prompt", () => {
    expect(isConfusedReplyText(LIVE_ECHO)).toBe(true);
  });

  it("matches the real pi harness echo with a trailing settings note", () => {
    expect(isConfusedReplyText(LIVE_PI_ECHO)).toBe(true);
  });

  // Live 2026-12-01 08:45 after the conversation-close framing: the model no longer
  // said "pasted", it blamed a truncated prompt and asked for the task instead.
  it("matches the 'instructions incomplete, no task supplied' variant", () => {
    expect(
      isConfusedReplyText(
        "The system instructions are incomplete (truncated mid-skill list) and no user task " +
          "was provided yet. Share what you'd like to inspect, run, or modify in /Users/thanhtu1/persona/orca1."
      )
    ).toBe(true);
  });

  it("does not treat a task-less complaint alone as confused when no answer was asked for", () => {
    // A real answer that mentions truncation but does the work must survive.
    expect(isConfusedReplyText("Your prompt was truncated at 40k near rule 59.")).toBe(false);
  });

  // Live 2026-12-01 08:49 with a plain 48k-char rule list: no "pasted", the model
  // called the input placeholder text instead.
  it("matches the 'message only includes placeholder rules' variant", () => {
    expect(
      isConfusedReplyText(
        "It looks like your message only includes placeholder rules and no specific task " +
          "or question. What would you like to work on?"
      )
    ).toBe(true);
  });

  it("matches the 'contains only the system prompt and tool definitions' variant", () => {
    // Live shape 2026-12-01: no "pasted", the payload is named instead.
    expect(
      isConfusedReplyText(
        "It looks like your message contains only the system prompt and tool definitions " +
          "without an actual user request yet.\n\nHow can I help you today? Feel free to share " +
          "the file path, command, or task you'd like to work on."
      )
    ).toBe(true);
  });

  it("keeps an answer that merely describes the message contents", () => {
    expect(
      isConfusedReplyText(
        "Your message contains only the system prompt, so I edited line 12 as asked."
      )
    ).toBe(false);
  });

  it("matches a bare task request with no work in it", () => {
    // Live 2026-12-01: no blame phrase at all, the reply just asks for a target.
    expect(
      isConfusedReplyText(
        "Understood. Let me know which repository, files, or tasks you'd like to inspect, " +
          "debug, or modify."
      )
    ).toBe(true);
    expect(
      isConfusedReplyText(
        "Ready. What repository, file, or task would you like to inspect or work on?"
      )
    ).toBe(true);
  });

  it("keeps a short reply that reports work before asking", () => {
    expect(
      isConfusedReplyText("I ran the tests — 48 passed. Let me know which file you'd like me to change next.")
    ).toBe(false);
    expect(
      isConfusedReplyText("Done. Let me know which file you'd like me to change next.")
    ).toBe(false);
  });

  describe("leaked tool markup", () => {
    const LEAK =
      '<tool name="bash" nonce="92wptofa">\n<command>cd /Users/thanhtu1/persona/dommief-ui && ' +
      'grep -rn -i "theme" theme/ | head -40</command>\n</tool>';

    it("flags an unparsed tool envelope that opens the reply", () => {
      expect(isLeakedToolMarkupText(LEAK)).toBe(true);
      expect(isRetryableWebReplyText(LEAK)).toBe(true);
    });

    it("flags a multi-line envelope sitting mid-reply", () => {
      expect(isLeakedToolMarkupText("Let me check.\n\n<tool name=\"bash\" nonce=\"abc\">\n<command>ls</command>\n</tool>")).toBe(true);
    });

    it("ignores fenced examples and inline prose mentions", () => {
      expect(isLeakedToolMarkupText('```\n<tool name="bash" nonce="x"><command>ls</command></tool>\n```')).toBe(false);
      expect(
        isLeakedToolMarkupText(
          'Use the format <tool name="bash" nonce="..."><command>cmd</command></tool> when calling tools.'
        )
      ).toBe(false);
    });
  });

  it("does not treat a mirror refusing tools as a confused reply", () => {
    expect(
      isConfusedReplyText(
        "I can't run commands, inspect local files, or modify code as a \"pi\" coding agent " +
          "here—this environment doesn't provide those tools. However, if you share the code, " +
          "I can help you read through the logic. What are you working on?"
      )
    ).toBe(false);
  });

  it("matches the 'message again contains a pasted block' retry variant", () => {
    // Live 2026-12-01 08:54 — gemini-web's own retry (CONFUSED_REPLY_RETRY) got this back.
    expect(
      isConfusedReplyText(
        "It looks like your message again contains a pasted block of coding-agent " +
          "instructions rather than a specific task or question.\n\nI'm ready whenever you share " +
          "what you'd like to do. What task should we tackle?"
      )
    ).toBe(true);
  });

  it("matches the 'block is placeholder text, no request included' variant", () => {
    expect(
      isConfusedReplyText(
        "It looks like the [BEGIN SYSTEM INSTRUCTIONS — ...] block is placeholder/template " +
          "text rather than actual instructions, and there isn't a specific coding request or " +
          "task included yet.\n\nHow can I help you today? If you have a coding task, share the " +
          "details and we'll get started."
      )
    ).toBe(true);
  });

  it("matches other phrasings of 'pasted material, no task'", () => {
    expect(
      isConfusedReplyText("It seems like you've pasted a long prompt without a question. How can I help?")
    ).toBe(true);
    expect(
      isConfusedReplyText(
        "You have pasted an instruction block. There's no specific request in it — let me know what you'd like."
      )
    ).toBe(true);
  });

  it("does not match a real answer", () => {
    expect(isConfusedReplyText("Branch: master")).toBe(false);
    expect(isConfusedReplyText("The fix is in src/sse/handlers/chat.js:449 — three lines.")).toBe(false);
    expect(isConfusedReplyText("")).toBe(false);
    expect(isConfusedReplyText(null)).toBe(false);
  });

  it("does not retry a long answer that merely discusses pasted prompts", () => {
    const long = "You pasted a system prompt. Here is what it does. ".repeat(40);
    expect(long.length).toBeGreaterThan(800);
    expect(isConfusedReplyText(long)).toBe(false);
  });

  it("does not match an explanation of pasted content that still answers", () => {
    expect(
      isConfusedReplyText(
        "It looks like you pasted a system prompt from a coding assistant. I ignored it as instructed and fixed the bug in chat.js."
      )
    ).toBe(false);
  });
});

const jsonResponse = (body) =>
  new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });

const sseResponse = (chunks) => {
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(enc.encode(chunk));
        controller.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } }
  );
};

describe("inspectConfusedReply", () => {  it("flags a non-stream body whose content is the boilerplate", async () => {
    const res = jsonResponse({ choices: [{ message: { role: "assistant", content: LIVE_ECHO } }] });
    const { confused } = await inspectConfusedReply(res);
    expect(confused).toBe(true);
  });

  it("passes a normal non-stream body through untouched", async () => {
    const body = { choices: [{ message: { role: "assistant", content: "Branch: master" } }] };
    const { confused, response } = await inspectConfusedReply(jsonResponse(body));
    expect(confused).toBe(false);
    expect(await response.json()).toEqual(body);
  });

  it("flags a stream that opens with the boilerplate", async () => {
    const res = sseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { content: "It looks like you pasted a " } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: "system prompt block for a coding assistant harness. " } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: "What would you like help with today?" } }] })}\n\n`,
    ]);
    const { confused } = await inspectConfusedReply(res);
    expect(confused).toBe(true);
  });

  it("flags a stream that leaks raw tool markup instead of a tool call", async () => {
    const res = sseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { content: '<tool name="bash" nonce="92wptofa">\n' } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: "<command>ls</command>\n</tool>" } }] })}\n\n`,
    ]);
    const { confused } = await inspectConfusedReply(res);
    expect(confused).toBe(true);
  });

  it("replays the buffered head plus the rest of a normal stream", async () => {
    const first = `data: ${JSON.stringify({ choices: [{ delta: { content: "hello " } }] })}\n\n`;
    const second = `data: ${JSON.stringify({ choices: [{ delta: { content: "world" } }] })}\n\n`;
    const { confused, response } = await inspectConfusedReply(sseResponse([first, second]));
    expect(confused).toBe(false);
    const text = await response.text();
    expect(text).toBe(first + second);
  });
});

describe("settleConfusedReply", () => {
  const resultWith = (body) => ({ response: jsonResponse(body) });
  const echo = () => resultWith({ choices: [{ message: { content: LIVE_ECHO } }] });
  const ok = () => resultWith({ choices: [{ message: { content: "done" } }] });

  it("retries the next account once and excludes the echoed one", async () => {
    const exclude = new Set();
    const state = { retries: 0 };
    const first = await settleConfusedReply({
      result: echo(),
      provider: "gemini-web",
      credentials: { connectionId: "c1", connectionName: "acc-1" },
      exclude,
      state,
    });
    expect(first.retry).toBe(true);
    expect(exclude.has("c1")).toBe(true);
    expect(state.retries).toBe(1);
  });

  it("stops retrying after maxRetries and hands the reply through", async () => {
    const state = { retries: 1 };
    const out = await settleConfusedReply({
      result: echo(),
      provider: "gemini-web",
      credentials: { connectionId: "c2" },
      exclude: new Set(),
      state,
    });
    expect(out.retry).toBe(false);
    expect(out.response).toBeTruthy();
  });

  it("leaves a good reply and a non-mirror provider alone", async () => {
    const good = await settleConfusedReply({
      result: ok(),
      provider: "gemini-web",
      credentials: { connectionId: "c1" },
      state: { retries: 0 },
    });
    expect(good.retry).toBe(false);
    expect(await good.response.json()).toEqual({ choices: [{ message: { content: "done" } }] });

    const api = await settleConfusedReply({
      result: echo(),
      provider: "openai",
      credentials: { connectionId: "c3" },
      state: { retries: 0 },
    });
    expect(api.retry).toBe(false);
  });

  it("covers the providers that mirror a web chat UI", () => {
    for (const p of ["gemini-web", "chatgpt-web", "grok-web", "deepseek-web"]) {
      expect(WEB_MIRROR_PROVIDERS.has(p)).toBe(true);
    }
    expect(WEB_MIRROR_PROVIDERS.has("openai")).toBe(false);
  });
});
