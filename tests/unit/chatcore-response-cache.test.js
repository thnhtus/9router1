import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { executeMock } = vi.hoisted(() => ({
  executeMock: vi.fn(),
}));

vi.mock("../../open-sse/executors/index.js", () => ({
  getExecutor: vi.fn(() => ({
    execute: executeMock,
    refreshCredentials: vi.fn().mockResolvedValue(null),
  })),
}));

vi.mock("../../open-sse/utils/requestLogger.js", () => ({
  createRequestLogger: vi.fn(async () => ({
    logClientRawRequest: vi.fn(),
    logRawRequest: vi.fn(),
    logTargetRequest: vi.fn(),
    logTargetResponse: vi.fn(),
    logProviderResponse: vi.fn(),
    logTranslatedResponse: vi.fn(),
    logConvertedResponse: vi.fn(),
    logError: vi.fn(),
  })),
}));

vi.mock("../../open-sse/utils/clientDetector.js", () => ({
  detectClientTool: vi.fn(() => null),
  isNativePassthrough: vi.fn(() => false),
}));

vi.mock("../../open-sse/utils/bypassHandler.js", () => ({
  handleBypassRequest: vi.fn(() => null),
}));

vi.mock("../../open-sse/utils/streamHandler.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    createStreamController: vi.fn(() => ({
      signal: undefined,
      isConnected: vi.fn(() => true),
      handleComplete: vi.fn(),
      handleError: vi.fn(),
    })),
  };
});

vi.mock("../../open-sse/services/tokenRefresh.js", () => ({
  refreshWithRetry: vi.fn(),
}));

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  default: vi.fn(),
  proxyAwareFetch: vi.fn(),
}));

vi.mock("../../open-sse/translator/formats/claude.js", () => ({
  normalizeClaudePassthrough: vi.fn(),
  anchorClaudeCache: vi.fn(),
}));

vi.mock("../../open-sse/utils/toolDeduper.js", () => ({
  dedupeTools: vi.fn((tools) => ({ tools, stripped: [] })),
}));

vi.mock("../../open-sse/rtk/caveman.js", () => ({
  injectCaveman: vi.fn(),
}));

vi.mock("../../open-sse/rtk/ponytail.js", () => ({
  injectPonytail: vi.fn(),
}));

vi.mock("../../open-sse/rtk/index.js", () => ({
  compressMessages: vi.fn(() => null),
  formatRtkLog: vi.fn(() => ""),
}));

vi.mock("../../open-sse/rtk/headroom.js", () => ({
  compressWithHeadroom: vi.fn(async () => null),
  formatHeadroomLog: vi.fn(() => ""),
  formatHeadroomSizeLog: vi.fn(() => ""),
  isHeadroomPhantomSavings: vi.fn(() => false),
}));

vi.mock("../../open-sse/providers/capabilities.js", () => ({
  getCapabilitiesForModel: vi.fn(() => ({})),
}));

vi.mock("../../open-sse/translator/concerns/modality.js", () => ({
  stripUnsupportedModalities: vi.fn(() => false),
}));

vi.mock("../../open-sse/translator/concerns/prefetch.js", () => ({
  prefetchRemoteImages: vi.fn(async () => 0),
}));

vi.mock("../../open-sse/handlers/chatCore/requestDetail.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    buildRequestDetail: vi.fn((detail) => detail),
    extractRequestConfig: vi.fn((body, stream) => ({ body, stream })),
  };
});

vi.mock("../../open-sse/utils/error.js", () => ({
  createErrorResult: vi.fn((status, message) => ({ success: false, status, error: message })),
  formatProviderError: vi.fn((error) => error.message),
  parseUpstreamError: vi.fn(),
}));

vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(),
  appendRequestLog: vi.fn(() => Promise.resolve()),
  saveRequestDetail: vi.fn(() => Promise.resolve()),
  saveRequestUsage: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/lib/db/repos/tokenSaverRepo.js", () => ({
  bumpTokenSaverHourly: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/lib/db/repos/promptInstructionRepo.js", () => ({
  bumpPromptInstructions: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/lib/db/repos/mcpCallRepo.js", () => ({
  bumpMcpCalls: vi.fn(() => Promise.resolve()),
}));

function makeCompletionResponse(payload) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function makeOptions({ stream = false, extraBody = {}, credentials = { apiKey: "sk-test", connectionId: "conn-1" } } = {}) {
  const body = {
    model: "deepseek-chat",
    stream,
    messages: [{ role: "user", content: "hello cache" }],
    ...extraBody,
  };
  return {
    body,
    modelInfo: { provider: "deepseek", model: "deepseek-chat" },
    credentials,
    clientRawRequest: {
      endpoint: "/v1/chat/completions",
      body,
      headers: { accept: "application/json" },
    },
    connectionId: credentials.connectionId || "conn-1",
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), line: vi.fn() },
  };
}

describe("handleChatCore response cache integration", { timeout: 20_000 }, () => {
  let savedEnabled;

  beforeEach(async () => {
    savedEnabled = process.env.RESPONSE_CACHE_ENABLED;
    process.env.RESPONSE_CACHE_ENABLED = "true";
    executeMock.mockReset();
    const { clearResponseCache } = await import("../../open-sse/services/responseCache.js");
    clearResponseCache();
  });

  afterEach(async () => {
    if (savedEnabled === undefined) delete process.env.RESPONSE_CACHE_ENABLED;
    else process.env.RESPONSE_CACHE_ENABLED = savedEnabled;
    const { clearResponseCache } = await import("../../open-sse/services/responseCache.js");
    clearResponseCache();
  });

  it("calls provider once on miss and serves cached JSON with x-9router-cache: hit on repeat", async () => {
    const reply = { id: "chatcmpl-1", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "cached!" }, finish_reason: "stop" }] };
    executeMock.mockResolvedValue({ response: makeCompletionResponse(reply), url: "https://api.deepseek.com/chat/completions" });

    const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
    const r1 = await handleChatCore(makeOptions());
    expect(r1.success).toBe(true);
    expect(r1.response.headers.get("x-9router-cache")).toBe("miss");
    const b1 = await r1.response.json();
    expect(b1.choices[0].message.content).toBe("cached!");
    expect(executeMock).toHaveBeenCalledTimes(1);

    const r2 = await handleChatCore(makeOptions());
    expect(r2.success).toBe(true);
    expect(r2.response.headers.get("x-9router-cache")).toBe("hit");
    const b2 = await r2.response.json();
    expect(b2).toEqual(b1);
    expect(executeMock).toHaveBeenCalledTimes(1);
  });

  it("bypasses tool requests and tool-call responses without caching", async () => {
    const toolReply = {
      id: "chatcmpl-tool",
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [{ id: "tc_1", type: "function", function: { name: "ping", arguments: "{}" } }] }, finish_reason: "tool_calls" }],
    };
    executeMock.mockImplementation(async () => ({ response: makeCompletionResponse(toolReply), url: "https://api.deepseek.com/chat/completions" }));

    const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
    const r1 = await handleChatCore(makeOptions());
    expect(r1.response.headers.get("x-9router-cache")).toBe("bypass");
    const r2 = await handleChatCore(makeOptions());
    expect(r2.response.headers.get("x-9router-cache")).toBe("bypass");
    expect(executeMock).toHaveBeenCalledTimes(2);

    const rToolReq = await handleChatCore(makeOptions({ extraBody: { tools: [{ type: "function", function: { name: "ping", parameters: {} } }] } }));
    expect(rToolReq.response.headers.get("x-9router-cache")).toBe("bypass");
    expect(executeMock).toHaveBeenCalledTimes(3);
  });

  it("emits no x-9router-cache header and calls provider every time when disabled", async () => {
    process.env.RESPONSE_CACHE_ENABLED = "false";
    const reply = { id: "chatcmpl-off", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "live" }, finish_reason: "stop" }] };
    executeMock.mockImplementation(async () => ({ response: makeCompletionResponse(reply), url: "https://api.deepseek.com/chat/completions" }));

    const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
    const r1 = await handleChatCore(makeOptions());
    const r2 = await handleChatCore(makeOptions());
    expect(r1.response.headers.get("x-9router-cache")).toBeNull();
    expect(r2.response.headers.get("x-9router-cache")).toBeNull();
    expect(executeMock).toHaveBeenCalledTimes(2);
  });

  it("bypasses streaming requests when RESPONSE_CACHE_STREAM_ENABLED is false", async () => {
    process.env.RESPONSE_CACHE_STREAM_ENABLED = "false";
    const sse = () => new Response("data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\ndata: [DONE]\n\n", {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
    executeMock.mockImplementation(async () => ({ response: sse(), url: "https://api.deepseek.com/chat/completions" }));

    const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
    const r1 = await handleChatCore(makeOptions({ stream: true }));
    const r2 = await handleChatCore(makeOptions({ stream: true }));
    expect(r1.success).toBe(true);
    expect(r2.success).toBe(true);
    expect(executeMock).toHaveBeenCalledTimes(2);
    delete process.env.RESPONSE_CACHE_STREAM_ENABLED;
  });

  it("caches and replays non-tool streaming requests as SSE when streamEnabled is true", async () => {
    process.env.RESPONSE_CACHE_STREAM_ENABLED = "true";
    const sse = () => new Response(
      'data: {"id":"cmpl-s1","object":"chat.completion.chunk","created":1700000000,"model":"deepseek-chat","choices":[{"index":0,"delta":{"role":"assistant","content":"hello stream"},"finish_reason":null}]}\n\n' +
      'data: {"id":"cmpl-s1","object":"chat.completion.chunk","created":1700000000,"model":"deepseek-chat","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":4,"total_tokens":24}}\n\n' +
      "data: [DONE]\n\n",
      { status: 200, headers: { "content-type": "text/event-stream" } }
    );
    executeMock.mockImplementation(async () => ({ response: sse(), url: "https://api.deepseek.com/chat/completions" }));

    const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
    const r1 = await handleChatCore(makeOptions({ stream: true }));
    expect(r1.success).toBe(true);
    expect(r1.response.headers.get("x-9router-cache")).toBe("miss");
    const text1 = await r1.response.text();
    expect(text1).toContain("hello stream");
    expect(executeMock).toHaveBeenCalledTimes(1);

    const r2 = await handleChatCore(makeOptions({ stream: true }));
    expect(r2.success).toBe(true);
    expect(r2.response.headers.get("x-9router-cache")).toBe("hit");
    expect(r2.response.headers.get("x-9router-cache-layer")).toBe("l1");
    const text2 = await r2.response.text();
    expect(text2).toContain("hello stream");
    expect(text2).toContain("data: [DONE]");
    expect(executeMock).toHaveBeenCalledTimes(1);
    delete process.env.RESPONSE_CACHE_STREAM_ENABLED;
  });

  it("bypasses lookup when Cache-Control: no-cache header is present", async () => {
    const reply = { id: "chatcmpl-nc", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "fresh" }, finish_reason: "stop" }] };
    executeMock.mockImplementation(async () => ({ response: makeCompletionResponse(reply), url: "https://api.deepseek.com/chat/completions" }));

    const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
    const r1 = await handleChatCore(makeOptions());
    expect(r1.response.headers.get("x-9router-cache")).toBe("miss");

    const rBypass = await handleChatCore({
      ...makeOptions(),
      clientRawRequest: { endpoint: "/v1/chat/completions", headers: { "cache-control": "no-cache" } },
    });
    expect(rBypass.response.headers.get("x-9router-cache")).toBe("bypass");
    expect(executeMock).toHaveBeenCalledTimes(2);
  });

  it("caches non-streaming client requests for forceStream providers (handleForcedSSEToJson)", async () => {
    const sse = () => new Response(
      'data: {"id":"cmpl-oc","object":"chat.completion.chunk","created":1700000000,"model":"big-pickle","choices":[{"index":0,"delta":{"role":"assistant","content":"pong"},"finish_reason":null}]}\n\n' +
      'data: {"id":"cmpl-oc","object":"chat.completion.chunk","created":1700000000,"model":"big-pickle","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n' +
      "data: [DONE]\n\n",
      { status: 200, headers: { "content-type": "text/event-stream" } }
    );
    executeMock.mockImplementation(async () => ({ response: sse(), url: "https://opencode.ai/inference/v1/chat/completions" }));

    const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
    const opts = () => ({
      ...makeOptions({ stream: false }),
      modelInfo: { provider: "opencode", model: "big-pickle" },
      body: { model: "big-pickle", stream: false, messages: [{ role: "user", content: "ping" }] },
    });

    const r1 = await handleChatCore(opts());
    expect(r1.success).toBe(true);
    expect(r1.response.headers.get("x-9router-cache")).toBe("miss");
    const b1 = await r1.response.json();
    expect(b1.choices[0].message.content).toBe("pong");
    expect(executeMock).toHaveBeenCalledTimes(1);

    const r2 = await handleChatCore(opts());
    expect(r2.success).toBe(true);
    expect(r2.response.headers.get("x-9router-cache")).toBe("hit");
    expect(await r2.response.json()).toEqual(b1);
    expect(executeMock).toHaveBeenCalledTimes(1);
  });
});
