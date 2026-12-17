import { describe, expect, it } from "vitest";
import {
  createFinalAnswerStripper,
  createResponseTextStripper,
  createSystemReminderStripper,
  echoedContextFromBody,
  extractAssistantText,
  detectInternalEchoMarker,
  isEchoedContextResponse,
  isNoticeOrQuotaResponse,
  normalizeFinalAnswer,
  normalizeResponseText,
  noticeResetMs,
  noticeTextFromBody,
  stripSystemReminders,
  summarizeNotice,
} from "../../open-sse/services/responseNormalize.js";

const SYNAP_NOTICE = `[Synap402 notice — not model output]
The free Synap402 allowance of this account is used up for today, so this
request was not sent to the model and nothing was charged. The free
allowance resets at 00:00 UTC (2026-12-03T00:00:00.000Z).
Eligible first-time accounts can continue now on the Start plan: $2 for the
first 7 days (90% off), then $20/month.`;

describe("isNoticeOrQuotaResponse", () => {
  it("detects Synap402 wall notice", () => {
    expect(isNoticeOrQuotaResponse(SYNAP_NOTICE)).toBe(true);
  });

  it("does not flag a normal answer that discusses rate limits", () => {
    const answer = "When you hit a rate limit, retry with exponential backoff and respect Retry-After.";
    expect(isNoticeOrQuotaResponse(answer)).toBe(false);
  });

  it("does not flag long technical content mentioning quota", () => {
    const long = "quota exceeded ".repeat(200);
    expect(isNoticeOrQuotaResponse(long)).toBe(false);
  });
});

describe("noticeResetMs", () => {
  const NOW = Date.UTC(2026, 11, 2, 10, 0, 0); // before the notice's reset

  it("reads the absolute reset timestamp the notice names", () => {
    expect(noticeResetMs(SYNAP_NOTICE, NOW)).toBe(Date.UTC(2026, 11, 3, 0, 0, 0));
  });

  it("falls forward a day for an HH:MM UTC reset already passed today", () => {
    const text = "Free allowance used up. Your allowance resets at 08:00 UTC.";
    expect(noticeResetMs(text, NOW)).toBe(Date.UTC(2026, 11, 3, 8, 0, 0));
  });

  it("returns null when the notice names no reset time", () => {
    expect(noticeResetMs("quota exceeded", NOW)).toBe(null);
    expect(noticeResetMs("", NOW)).toBe(null);
  });
});

describe("noticeTextFromBody / summarizeNotice", () => {
  it("extracts notice from OpenAI chat completion body", () => {
    const body = { choices: [{ message: { role: "assistant", content: SYNAP_NOTICE }, finish_reason: "stop" }] };
    const text = noticeTextFromBody(body);
    expect(text).toContain("Synap402");
    expect(summarizeNotice(text).length).toBeLessThanOrEqual(403);
  });

  it("returns empty for normal body", () => {
    expect(noticeTextFromBody({ choices: [{ message: { content: "Hello" } }] })).toBe("");
  });
});

describe("normalizeFinalAnswer", () => {
  it("strips final_answer envelope and keeps inner text", () => {
    expect(normalizeFinalAnswer("<final_answer>hello world</final_answer>")).toBe("hello world");
  });

  it("renders workspace/range envelope as readable one-liner", () => {
    const raw = `<final_answer>
/workspace: /Users/thanhtu1/persona/9router1
/ range: m00001-00062
</final_answer>`;
    expect(normalizeFinalAnswer(raw)).toBe("workspace: /Users/thanhtu1/persona/9router1 · range: m00001-00062");
  });

  it("leaves plain text unchanged", () => {
    expect(normalizeFinalAnswer("plain")).toBe("plain");
  });
});

describe("createFinalAnswerStripper", () => {
  it("handles tags split across chunks", () => {
    const s = createFinalAnswerStripper();
    let out = "";
    out += s.push("<fina");
    out += s.push("l_answer>he");
    out += s.push("llo</final_");
    out += s.push("answer>");
    out += s.flush();
    expect(out).toBe("hello");
    expect(s.sawEnvelope()).toBe(true);
  });
});

describe("extractAssistantText", () => {
  it("reads OpenAI message content", () => {
    expect(extractAssistantText({ choices: [{ message: { content: "hi" } }] })).toBe("hi");
  });
  it("reads Claude content blocks", () => {
    expect(extractAssistantText({ content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] })).toBe("a\nb");
  });
  it("reads Gemini candidate parts, skipping thought", () => {
    expect(extractAssistantText({ candidates: [{ content: { parts: [{ thought: true, text: "t" }, { text: "ok" }] } }] })).toBe("ok");
  });
});

const USER_ECHO_SAMPLE = `/workspace: /Users/thanhtu1/persona/9router1
 range: m00086–m01490
 summary: feature 003-auto-response-cache implementation complete (code +
 tests + docs); T017 live-verify skipped due to no real provider credential
 on :20128; selfcheck + vitest PASS; working tree clean after commit/push;
 user's m01493 partially satisfied; open objective: run smoke test after
 commit+push; open questions: (a) whether to smoke-test 003 cache or
 unrelated combo/account-fallback work, (b) whether to commit the 10 dirty
 unrelated files.

<system-reminder source="graphify">
 graphify: this project has a knowledge graph at graphify-out/graph.json.
 \`graphify query "<question>"\` returns the files and relations that matter for a
 question, usually in far fewer tokens than grepping raw files. Finding where
 something lives is what the graph has already named.
 Start with: \`graphify explain "parseQuotaData"\`
</system-reminder>`;

describe("stripSystemReminders / createSystemReminderStripper", () => {
  it("strips leaked system-reminder blocks while keeping surrounding answer text", () => {
    const input = `Here is the fix.\n\n<system-reminder source="graphify">\nsecret hint\n</system-reminder>\n\nDone.`;
    expect(stripSystemReminders(input)).toBe("Here is the fix.\n\nDone.");
  });

  it("strips unclosed trailing system-reminder leaks", () => {
    const input = `Answer first.\n<system-reminder source="graphify">\ntruncated`;
    expect(stripSystemReminders(input)).toBe("Answer first.");
  });

  it("preserves system-reminder inside markdown code fences and inline backticks", () => {
    const fenced = "Example:\n```xml\n<system-reminder source=\"x\">keep</system-reminder>\n```\nInline: `<system-reminder>`";
    expect(stripSystemReminders(fenced)).toBe(fenced);
  });

  it("strips chunk-split system-reminder and final_answer tags via createResponseTextStripper", () => {
    const s = createResponseTextStripper();
    const chunks = [
      "<final_an",
      "swer>Hello ",
      "world<sys",
      "tem-reminder source=\"graph",
      "ify\">hidden",
      "</system-re",
      "minder>!</final_answer>",
    ];
    let out = "";
    for (const c of chunks) out += s.push(c);
    out += s.flush();
    expect(out).toBe("Hello world!");
    expect(s.sawEnvelope()).toBe(true);
    expect(s.sawReminder()).toBe(true);
  });

  it("normalizeResponseText normalizes final_answer and strips system-reminder", () => {
    const raw = `<final_answer>Answer<system-reminder>noise</system-reminder></final_answer>`;
    expect(normalizeResponseText(raw)).toBe("Answer");
  });
});

describe("internal orchestration echo (spec 035 FR-007)", () => {
  it("blocks an explore tool-call wrapper", () => {
    expect(detectInternalEchoMarker("I will check. [explore tool call] messages: [{content: x}]")).toBe("explore_tool_call");
    expect(isEchoedContextResponse("I will check. [explore tool call] messages: [{content: x}]")).toBe(true);
  });

  it("blocks planner wrappers and system prompts", () => {
    expect(detectInternalEchoMarker("[EXECUTION PLAN FROM BRAIN]\n1. step")).toBe("execution_plan_wrapper");
    expect(detectInternalEchoMarker("You are the BRAIN (architect & planner).")).toBe("brain_system_prompt");
    expect(detectInternalEchoMarker("You are the PLANNER of a multi-agent team. Reply with JSON.")).toBe("planner_system_prompt");
    expect(isEchoedContextResponse("[EXECUTION PLAN FROM BRAIN]\n1. inspect")).toBe(true);
  });

  it("requires plan context for weak routing fragments", () => {
    expect(detectInternalEchoMarker("skipped: none")).toBe("");
    expect(detectInternalEchoMarker("[EXECUTION PLAN FROM BRAIN]\nskipped: none / add when: tools")).toBe("execution_plan_wrapper");
    expect(detectInternalEchoMarker("You are the BRAIN. skipped: none / add when: tools")).toBe("brain_system_prompt");
    expect(detectInternalEchoMarker("You are the planner. skipped: none but not wrapped")).toBe("selection_fragment");
  });

  it("does not flag a normal answer that mentions BRAIN in prose", () => {
    const answer = "The brain is the control centre; skipped: none of the steps were optional in this workout plan.";
    expect(detectInternalEchoMarker(answer)).toBe("");
    expect(isEchoedContextResponse(answer)).toBe(false);
  });
});

describe("isEchoedContextResponse / echoedContextFromBody", () => {
  it("detects the exact user-reported workspace + range + summary + system-reminder echo", () => {
    expect(isEchoedContextResponse(USER_ECHO_SAMPLE)).toBe(true);
    const body = { choices: [{ message: { role: "assistant", content: USER_ECHO_SAMPLE } }] };
    expect(echoedContextFromBody(body)).toBe(USER_ECHO_SAMPLE);
  });

  it("detects bare workspace/range echo without system-reminder and normalized one-liner", () => {
    const bare = `/workspace: /Users/thanhtu1/persona/9router1\n range: m00086–m01490\n summary: done.`;
    expect(isEchoedContextResponse(bare)).toBe(true);
    expect(isEchoedContextResponse("workspace: /Users/thanhtu1/persona/9router1 · range: m00001-00062")).toBe(true);
  });

  it("detects a reply that consists only of system-reminder blocks", () => {
    const onlyRem = `<system-reminder source="graphify">\nhint\n</system-reminder>`;
    expect(isEchoedContextResponse(onlyRem)).toBe(true);
  });

  it("does not flag a real answer that also had a leaked system-reminder or quotes workspace in prose", () => {
    const realWithLeak = `Use \`npm test\` to verify.\n\n<system-reminder source="graphify">hint</system-reminder>`;
    expect(isEchoedContextResponse(realWithLeak)).toBe(false);

    const prose = `In this repo, the workspace path is /Users/thanhtu1/persona/9router1 and the range of commits is m00086 to m01490.`;
    expect(isEchoedContextResponse(prose)).toBe(false);

    const fencedQuote = "Here is the format:\n```\n/workspace: /tmp/app\n range: m00001-m00010\n```";
    expect(isEchoedContextResponse(fencedQuote)).toBe(false);
  });
});
