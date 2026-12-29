// Spec 044 / US1: pre-commit abnormal terminal classification + empty-stream peek.
// Pure SSE/peek coverage (no DB, no combo handleComboChat mock); the existing
// combo-empty-failover + account-fallback suites cover orchestration/rotation.
import { describe, expect, it } from "vitest";
import {
  inspectSSELine,
  isNoRetryFinish,
  peekStreamForContent,
} from "../../open-sse/services/emptyFailover.js";
import { isRetryableAbnormalFinish } from "../../open-sse/translator/schema/finishReasons.js";

const sseData = (obj) => `data: ${JSON.stringify(obj)}`;
const enc = new TextEncoder();
const streamOf = (chunks) =>
  new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(enc.encode(chunk));
      controller.close();
    },
  });
const cancelPeek = (p) => {
  try {
    p?.reader?.cancel?.().catch(() => {});
  } catch {
    /* noop */
  }
};

describe("US1 pre-commit abnormal terminal (044)", () => {
  it("inspectSSELine: empty delta + insufficient_system_resource finish has no content", () => {
    const info = inspectSSELine(
      sseData({ choices: [{ delta: {}, finish_reason: "insufficient_system_resource" }] }),
    );
    expect(info.content).toBe(false);
    expect(info.finishReason).toBe("insufficient_system_resource");
  });

  it("inspectSSELine: reasoning-only delta is not usable client content", () => {
    const info = inspectSSELine(
      sseData({ choices: [{ delta: { reasoning_content: "thinking only" }, finish_reason: null }] }),
    );
    expect(info.content).toBe(false);
    expect(info.finishReason).toBeNull();
  });

  it("safety content_filter is no-retry; capacity/other abnormal finishes are not", () => {
    expect(isNoRetryFinish("content_filter")).toBe(true);
    expect(isNoRetryFinish("insufficient_system_resource")).toBe(false);
    expect(isNoRetryFinish("other")).toBe(false);
    expect(isRetryableAbnormalFinish("insufficient_system_resource")).toBe(true);
    expect(isRetryableAbnormalFinish("other")).toBe(true);
    expect(isRetryableAbnormalFinish("content_filter")).toBe(false);
    expect(isRetryableAbnormalFinish("stop")).toBe(false);
  });

  it("peekStreamForContent: empty capacity terminal -> outcome empty with finishReason", async () => {
    const body = streamOf([
      sseData({ choices: [{ delta: {}, finish_reason: "insufficient_system_resource" }] }) + "\n\n",
      "data: [DONE]\n\n",
    ]);
    const peeked = await peekStreamForContent(body, { deadlineMs: 1000, noticeGraceMs: 0 });
    try {
      expect(peeked.outcome).toBe("empty");
      expect(peeked.finishReason).toBe("insufficient_system_resource");
    } finally {
      cancelPeek(peeked);
    }
  });

  it("peekStreamForContent: a normal answer -> outcome content (fail-open, no false empty)", async () => {
    const body = streamOf([
      sseData({ choices: [{ delta: { content: "hello" } }] }) + "\n\n",
      sseData({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\n\n",
      "data: [DONE]\n\n",
    ]);
    const peeked = await peekStreamForContent(body, { deadlineMs: 1000, noticeGraceMs: 0 });
    try {
      expect(peeked.outcome).toBe("content");
    } finally {
      cancelPeek(peeked);
    }
  });
});
