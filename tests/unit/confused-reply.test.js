import { describe, it, expect } from "vitest";
import {
  isConfusedReplyText,
  isLeakedToolMarkupText,
  isNonAnswerReplyText,
  isRetryableWebReplyText,
  isUnmarkedToolReplyText,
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

  it("flags a Gemini-wire stream (candidates[].parts[]) that opens with the boilerplate", async () => {
    // gemini-web answers with `candidates`, not `choices`; before the pickText fix the
    // guard read an empty string and let every one of these replies through.
    const res = sseResponse([
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "I don't have direct access to your " }] } }] })}\n\n`,
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "filesystem or git repository. Paste the file here?" }] } }] })}\n\n`,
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

describe("isNonAnswerReplyText", () => {
  // Live 2026-12-01 on gemini-web: the mirror answered a `harness:pi` task with a
  // capability report instead of the work, then asked for the material to be pasted.
  const LIVE_NO_ACCESS_VI =
    "Tôi không có quyền truy cập trực tiếp vào file hệ thống, git repository, hoặc các tool " +
    "local của dự án (/Users/thanhtu1/persona/orca1) trong giao diện chat này để kiểm tra tiến " +
    "độ code hay file migration plan thực tế.\n\nBạn có thể dán nội dung file migration plan " +
    "(kèm theo git status, git log -n 5, hoặc danh sách file đã sửa) vào đây để tôi đối chiếu và " +
    "tóm tắt tiến độ hiện tại cho bạn.";

  // Same session, next turn: no work, and the reply blames the transcript it was given.
  const LIVE_NO_CONTEXT_VI =
    "Hiện tại cuộc hội thoại chưa có lịch sử trước đó nên mình chưa rõ ngữ cảnh hoặc tác vụ " +
    "trước mà bạn đang làm dở (và phần danh sách <available_skills> từ founder-offer trở đi " +
    "cùng nội dung trước đó đã bị cắt bớt do giới hạn độ dài).\n\nBạn đang muốn mình tiếp tục " +
    "kiểm tra file, sửa code hay chạy tác vụ gì trong dự án (/Users/thanhtu1/persona/9router1)? " +
    "Hãy nhắc lại ngắn gọn để mình bắt tay vào làm ngay nhé.";

  it("flags the live Vietnamese 'no access to files/git/tools, paste the plan' reply", () => {
    expect(isNonAnswerReplyText(LIVE_NO_ACCESS_VI)).toBe(true);
  });

  it("flags the live Vietnamese 'no prior history, restate the task' reply", () => {
    expect(isNonAnswerReplyText(LIVE_NO_CONTEXT_VI)).toBe(true);
  });

  it("flags the English equivalent", () => {
    expect(
      isNonAnswerReplyText(
        "I don't have direct access to your filesystem, git repository, or local project tools " +
          "in this chat interface. Paste the contents of the migration plan (plus git status, " +
          "git log -n 5, or the list of changed files) here and I'll summarize progress."
      )
    ).toBe(true);
    expect(
      isNonAnswerReplyText(
        "I can't run commands, inspect local files, or modify code as a coding agent here. If you " +
          "share the code, I can help you read through the logic. What are you working on?"
      )
    ).toBe(true);
    expect(
      isNonAnswerReplyText(
        "There is no prior conversation history in this session, so I don't know which task you " +
          "mean. Please restate the task and I'll continue."
      )
    ).toBe(true);
  });

  it("keeps a reply that names its limits but still does the work", () => {
    expect(
      isNonAnswerReplyText(
        "Tôi đã đọc open-sse/executors/gemini-web.js:222 và thêm nhánh retry cho reply không phải câu trả lời."
      )
    ).toBe(false);
    expect(
      isNonAnswerReplyText(
        "I can't read files outside the repo, so run this and paste nothing: `git status --porcelain` " +
          "from the project root gives you the answer."
      )
    ).toBe(false);
  });

  it("keeps a plain answer, a permission note, and a short mention of truncation", () => {
    expect(isNonAnswerReplyText("Branch: master")).toBe(false);
    expect(
      isNonAnswerReplyText(
        "Bạn không có quyền truy cập file .env của dự án; hãy thêm biến NINEROUTER_KEY vào môi trường rồi chạy lại."
      )
    ).toBe(false);
    expect(isNonAnswerReplyText("Your prompt was truncated at 40k near rule 59.")).toBe(false);
    expect(isNonAnswerReplyText("")).toBe(false);
    expect(isNonAnswerReplyText(null)).toBe(false);
  });

  it("is retried by the web-mirror guard", () => {
    expect(isRetryableWebReplyText(LIVE_NO_ACCESS_VI)).toBe(true);
    expect(isRetryableWebReplyText(LIVE_NO_CONTEXT_VI)).toBe(true);
  });
});

// Live 2026-12-01: gemini-web answered an agentic task by naming the tool it lacked and
// handing the command back to the user. 12 of these reached the client in one hour; none of
// them matched a detector because the old patterns wanted a `truy cập|đọc|chạy` verb or a
// follow-up "paste it here" half that these replies never include.
describe("capability denial on a request that carried tools", () => {
  const LIVE_NO_TERMINAL_VI =
    "Mình không có công cụ thực thi lệnh terminal (bash) hay kết nối trực tiếp tới repository " +
    "local của bạn trong môi trường này để tự chuyển nhánh và git pull.\n\n Bạn có thể chạy " +
    "trực tiếp trong terminal của dự án:\n\n ```\ngit checkout develop && git pull origin develop\n``` ";

  const LIVE_ONLY_BUILTIN_TOOLS_VI =
    "Trong môi trường hiện tại, mình chỉ có các công cụ google:search, image_agent:fetch_images, " +
    "retriever:expand_tools, và retriever:expand_skills — các tool read, bash, edit, write, " +
    "symbol_search, v.v. được liệt kê trong đoạn [BEGIN SYSTEM INSTRUCTIONS ...] không có sẵn " +
    "dưới dạng function declaration, nên mình không thể chạy lệnh hay đọc file trong repo.";

  const LIVE_NO_BASH_EN =
    "I still don't have a bash tool or any shell/filesystem tool declared in my environment—the";

  it("flags the live Vietnamese 'no terminal tool, run it yourself' reply when tools were sent", () => {
    expect(isNonAnswerReplyText(LIVE_NO_TERMINAL_VI, { hasTools: true })).toBe(true);
    expect(isRetryableWebReplyText(LIVE_NO_TERMINAL_VI, { hasTools: true })).toBe(true);
  });

  it("does not flag it without tools: a plain chat reply may honestly lack a shell", () => {
    // Same text, plain chat: the code fence counts as giving the user something to run.
    expect(isNonAnswerReplyText(LIVE_NO_TERMINAL_VI)).toBe(false);
  });

  it("flags the model listing its own toolset as proof it cannot work", () => {
    // The tool contract did not arrive: it enumerates google:search etc. and calls the rest
    // "not available as function declarations". Only meaningful when tools WERE sent.
    expect(isNonAnswerReplyText(LIVE_ONLY_BUILTIN_TOOLS_VI, { hasTools: true })).toBe(true);
    expect(isRetryableWebReplyText(LIVE_ONLY_BUILTIN_TOOLS_VI, { hasTools: true })).toBe(true);
  });

  it("flags the English 'I still don't have a bash tool' shape when tools were sent", () => {
    expect(isNonAnswerReplyText(LIVE_NO_BASH_EN, { hasTools: true })).toBe(true);
  });

  it("keeps a reply that reports work, even while naming a limit", () => {
    expect(
      isNonAnswerReplyText(
        "Tôi không có quyền truy cập trực tiếp vào máy bạn, nhưng đã sửa xong open-sse/executors/gemini-web.js:880 và chạy lại 48 test đều pass.",
        { hasTools: true }
      )
    ).toBe(false);
    expect(
      isNonAnswerReplyText(
        "I don't have access to your local filesystem, but I ran the suite: 48 passed, 0 failed.",
        { hasTools: true }
      )
    ).toBe(false);
  });

  it("keeps a long real answer that mentions its limits before answering", () => {
    const long = `Tôi không có quyền truy cập vào hệ thống tệp, terminal (bash/read), hoặc các công cụ lập trình (pi) được liệt kê trong đoạn văn bản đầu tin nhắn. ${'Chi tiết migration plan A1–F1: mỗi bước đã có file đích và trạng thái riêng. '.repeat(30)}`;
    expect(long.length).toBeGreaterThan(1200);
    expect(isNonAnswerReplyText(long, { hasTools: true })).toBe(false);
  });

  it("drops the denial at the handler layer when the request carried tools", async () => {
    const result = { response: jsonResponse({ choices: [{ message: { content: LIVE_NO_TERMINAL_VI } }] }) };
    const exclude = new Set();
    const state = { retries: 0 };
    const out = await settleConfusedReply({
      result,
      provider: "gemini-web",
      credentials: { connectionId: "c9", connectionName: "acc-9" },
      exclude,
      state,
      hasTools: true,
    });
    expect(out.retry).toBe(true);
    expect(exclude.has("c9")).toBe(true);

    // Same reply on a tool-less request is passed through untouched.
    const plain = await settleConfusedReply({
      result: { response: jsonResponse({ choices: [{ message: { content: LIVE_NO_TERMINAL_VI } }] }) },
      provider: "gemini-web",
      credentials: { connectionId: "c9" },
      state: { retries: 0 },
    });
    expect(plain.retry).toBe(false);
  });
});

describe("unmarked tool reply (structural check)", () => {
  const MARKER = "abc123";

  it("flags a reply to a tool request that never acknowledges the contract", () => {
    expect(isUnmarkedToolReplyText("Branch: master, 3 files modified.", { answerMarker: MARKER })).toBe(true);
    // A fresh phrasing the phrase guards have never seen still trips the structural rule.
    expect(
      isUnmarkedToolReplyText(
        "Sorry, in this window I can only read what you type — there is no command runner wired up here.",
        { answerMarker: MARKER }
      )
    ).toBe(true);
  });

  it("accepts a reply that opens with the marker, however the UI rendered it", () => {
    expect(isUnmarkedToolReplyText("#gweb-abc123\n\nBranch: master", { answerMarker: MARKER })).toBe(false);
    expect(isUnmarkedToolReplyText("### #gweb-abc123\n\nBranch: master", { answerMarker: MARKER })).toBe(false);
  });

  it("accepts a reply that called a tool", () => {
    expect(
      isUnmarkedToolReplyText('<tool name="bash" nonce="abc123">\n<command>ls</command>\n</tool>', {
        answerMarker: MARKER,
      })
    ).toBe(false);
  });

  it("never drops a long answer, which is content whatever its first line says", () => {
    const long = "I could not verify the branch, so here is the review: ".repeat(120);
    expect(long.length).toBeGreaterThan(4000);
    expect(isUnmarkedToolReplyText(long, { answerMarker: MARKER })).toBe(false);
  });

  it("is inert when the executor has no marker in play", () => {
    expect(isUnmarkedToolReplyText("Branch: master", { answerMarker: "" })).toBe(false);
    expect(isRetryableWebReplyText("Branch: master", { answerMarker: "" })).toBe(false);
  });
});

describe("flags the shell-denial phrasing family", () => {
  it("catches a denial phrased as 'if I could call tools'", () => {
    expect(isNonAnswerReplyText("If I could run tools I would check the repo for you.", { hasTools: true })).toBe(true);
    expect(isNonAnswerReplyText("This chat cannot execute commands, so paste the output here.", { hasTools: true })).toBe(true);
  });
});
