// Spec 044 / US3 + T017: failed/aborted/retried turns persist accurate failure evidence.
// The streaming handler (streamingHandler.buildOnStreamComplete) derives a terminal
// response and calls buildRequestDetail(... status) then saveRequestDetail(id upsert).
// Handler-level SSE/Response wiring is verified by lint + live fault-injection (see
// us2-terminal-error-044.test.js); here we lock the persisted record CONTRACT with the
// exact terminal payload shape the WIP handler builds, using the pure buildRequestDetail
// and mocking only the DB / request-trace side-effect modules.
import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("@/lib/usageDb.js", () => ({
  saveRequestUsage: vi.fn(),
  appendRequestLog: vi.fn(),
  saveRequestDetail: vi.fn(),
}));
vi.mock("@/lib/modelAgent/requestTrace.js", () => ({
  finishModelAgentRequest: vi.fn(),
}));

import { buildRequestDetail } from "../../open-sse/handlers/chatCore/requestDetail.js";

const baseInput = (overrides = {}) => ({
  provider: "groq",
  model: "groq/openai/gpt-oss-120b",
  connectionId: "acct-1",
  sessionId: "sess-1",
  latency: { ttft: 12, total: 300 },
  tokens: { prompt_tokens: 10, completion_tokens: 0 },
  request: { model: "free-fast", stream: true },
  providerRequest: { model: "openai/gpt-oss-120b" },
  pxpipe: undefined,
  tokenSavers: undefined,
  ...overrides,
});

// Mirrors terminalResponse in streamingHandler.buildOnStreamComplete (spec 044 FR-009/FR-011).
function terminalResponse({ finishReason = null, aborted = false, hasToolCalls = false, content = "partial", thinking = null } = {}) {
  const abnormal = aborted || (finishReason && !["stop", "tool_calls", "length"].includes(finishReason) && !["content_filter"].includes(finishReason));
  const resp = { content, thinking, type: "streaming", finishReason, aborted, hasToolCalls };
  if (aborted) {
    resp.error = "stream aborted before completion";
    resp.status = 502;
  } else if (abnormal) {
    resp.error = `upstream ended with abnormal terminal: ${finishReason || "unknown"}`;
    resp.status = 502;
  }
  return { resp, abnormalTerminal: Boolean(resp.error) };
}

describe("US3 request-detail failure evidence (044 T015/T017)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("persists an abnormal/unknown-finish terminal as status=error with reason and stream state", () => {
    const { resp } = terminalResponse({ finishReason: "other", content: "" });
    const detail = buildRequestDetail(
      baseInput({ providerResponse: "", response: resp, status: "error" }),
      { id: "detail-abnormal" },
    );

    expect(detail.id).toBe("detail-abnormal");
    expect(detail.status).toBe("error");
    expect(detail.provider).toBe("groq");
    expect(detail.model).toBe("groq/openai/gpt-oss-120b");
    expect(detail.connectionId).toBe("acct-1");
    expect(detail.response.finishReason).toBe("other");
    expect(detail.response.aborted).toBe(false);
    expect(detail.response.hasToolCalls).toBe(false);
    expect(detail.response.error).toContain("abnormal terminal");
    expect(detail.response.status).toBe(502);
  });

  it("persists an aborted stream with the aborted flag and abort message", () => {
    const { resp } = terminalResponse({ aborted: true, finishReason: null });
    const detail = buildRequestDetail(
      baseInput({ response: resp, status: "error" }),
      { id: "detail-abort" },
    );
    expect(detail.status).toBe("error");
    expect(detail.response.aborted).toBe(true);
    expect(detail.response.error).toBe("stream aborted before completion");
    expect(detail.response.status).toBe(502);
  });

  it("records a healthy completion as success with no manufactured error (FR-012 final delivered row)", () => {
    // A turn that failed over pre-commit and then answered normally reaches onStreamComplete
    // with the FINAL clean contentObj (aborted=false, finishReason=stop); the upserted final
    // record is the delivered success, not the earlier failed attempt (attempts live in comboTrace).
    const { resp, abnormalTerminal } = terminalResponse({
      finishReason: "stop",
      content: "final answer",
      hasToolCalls: false,
    });
    expect(abnormalTerminal).toBe(false);
    const detail = buildRequestDetail(
      baseInput({
        providerResponse: "final answer",
        tokens: { prompt_tokens: 12, completion_tokens: 8 },
        response: resp,
        status: "success",
      }),
      { id: "detail-recovered" },
    );

    expect(detail.status).toBe("success");
    expect(detail.response.finishReason).toBe("stop");
    expect(detail.response.aborted).toBe(false);
    expect(detail.response.content).toBe("final answer");
    expect(detail.response.error).toBeUndefined();
    expect(detail.response.status).toBeUndefined();
    expect(detail.providerResponse).toBe("final answer");
    expect(detail.tokens.completion_tokens).toBe(8);
  });

  it("does not drop the new terminal fields and survives the JSON data-column round-trip (T016)", () => {
    const { resp } = terminalResponse({ finishReason: "insufficient_system_resource", content: "" });
    const detail = buildRequestDetail(
      baseInput({ response: resp, status: "error" }),
      { id: "detail-json" },
    );

    // requestDetailsRepo persists `data` as JSON.stringify(record) and reads it back via
    // parseJson; the new evidence fields must survive with no schema migration / whitelist drop.
    const roundTrip = JSON.parse(JSON.stringify(detail));
    expect(roundTrip.response.finishReason).toBe("insufficient_system_resource");
    expect(roundTrip.response.aborted).toBe(false);
    expect(roundTrip.response.hasToolCalls).toBe(false);
    expect(roundTrip.response.error).toContain("insufficient_system_resource");
    expect(roundTrip.response.status).toBe(502);
    expect(roundTrip.latency.total).toBe(300);
    expect(roundTrip.request.model).toBe("free-fast");
  });

  it("maps identity, latency, tokens and request config onto the persisted record", () => {
    const { resp } = terminalResponse({ finishReason: "other" });
    const detail = buildRequestDetail(
      baseInput({
        sessionId: "sess-xyz",
        latency: { ttft: 5, total: 900 },
        tokens: { prompt_tokens: 100, completion_tokens: 0 },
        response: resp,
        status: "error",
      }),
      { id: "detail-map" },
    );
    expect(detail.sessionId).toBe("sess-xyz");
    expect(detail.latency).toEqual({ ttft: 5, total: 900 });
    expect(detail.tokens).toEqual({ prompt_tokens: 100, completion_tokens: 0 });
    expect(detail.request.stream).toBe(true);
    expect(detail.timestamp).toBeTruthy();
  });
});
