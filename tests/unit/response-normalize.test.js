import { describe, expect, it } from "vitest";
import {
  createFinalAnswerStripper,
  extractAssistantText,
  isNoticeOrQuotaResponse,
  noticeResetMs,
  noticeTextFromBody,
  normalizeFinalAnswer,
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
