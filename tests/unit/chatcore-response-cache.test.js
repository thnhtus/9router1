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
  // Mirrors the real registry: openai is a cache-key provider, everything else unknown.
  getCacheCapability: vi.fn((provider) => provider === "openai"
    ? {
        support: "yes", mode: "auto", marker: "cache-key",
        markerLimit: null, markerTargets: [], ttl: null,
        usage: { cached: ["cached_tokens"], creation: [], inputInclusive: true },
      }
    : {
        support: "unknown", mode: "passthrough", marker: "none",
        markerLimit: null, markerTargets: [], ttl: null, usage: null,
      }),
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
  SOURCE_HUB: "hub",
  SOURCE_PROXY: "proxy",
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

  it("isolates cache entries between sessions but still hits within one session", async () => {
    const reply = { id: "chatcmpl-s", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "session answer" }, finish_reason: "stop" }] };
    executeMock.mockImplementation(async () => ({ response: makeCompletionResponse(reply), url: "https://api.deepseek.com/chat/completions" }));

    const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
    const withSession = (sid) => {
      const opts = makeOptions();
      opts.clientRawRequest = { ...opts.clientRawRequest, headers: { accept: "application/json", "x-session-id": sid } };
      return opts;
    };

    const a1 = await handleChatCore(withSession("session-A"));
    expect(a1.response.headers.get("x-9router-cache")).toBe("miss");
    const b1 = await handleChatCore(withSession("session-B"));
    expect(b1.response.headers.get("x-9router-cache")).toBe("miss");
    expect(executeMock).toHaveBeenCalledTimes(2);

    const a2 = await handleChatCore(withSession("session-A"));
    expect(a2.response.headers.get("x-9router-cache")).toBe("hit");
    expect(executeMock).toHaveBeenCalledTimes(2);
  });

  it("keeps sharing identical requests when no session header is sent (no per-connection fallback in the key)", async () => {
    const reply = { id: "chatcmpl-ns", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "shared answer" }, finish_reason: "stop" }] };
    executeMock.mockResolvedValue({ response: makeCompletionResponse(reply), url: "https://api.deepseek.com/chat/completions" });

    const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
    const r1 = await handleChatCore(makeOptions());
    expect(r1.response.headers.get("x-9router-cache")).toBe("miss");
    const r2 = await handleChatCore(makeOptions());
    expect(r2.response.headers.get("x-9router-cache")).toBe("hit");
    expect(executeMock).toHaveBeenCalledTimes(1);
  });

  it("exposes the origin model and provider on cache hits", async () => {
    const reply = { id: "chatcmpl-h", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "origin" }, finish_reason: "stop" }] };
    executeMock.mockResolvedValue({ response: makeCompletionResponse(reply), url: "https://api.deepseek.com/chat/completions" });

    const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
    const r1 = await handleChatCore(makeOptions());
    expect(r1.response.headers.get("x-9router-cache")).toBe("miss");
    const r2 = await handleChatCore(makeOptions());
    expect(r2.response.headers.get("x-9router-cache")).toBe("hit");
    expect(r2.response.headers.get("x-9router-cache-model")).toBe("deepseek-chat");
    expect(r2.response.headers.get("x-9router-cache-provider")).toBe("deepseek");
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

  it("never stores a response produced by a bypass request", async () => {
    const reply = { id: "chatcmpl-bw", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "bypassed" }, finish_reason: "stop" }] };
    executeMock.mockImplementation(async () => ({ response: makeCompletionResponse(reply), url: "https://api.deepseek.com/chat/completions" }));

    const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
    const prompt = { messages: [{ role: "user", content: "bypass write probe" }] };
    const rBypass = await handleChatCore({
      ...makeOptions({ extraBody: prompt }),
      clientRawRequest: { endpoint: "/v1/chat/completions", headers: { "x-9router-cache-bypass": "1" } },
    });
    expect(rBypass.response.headers.get("x-9router-cache")).toBe("bypass");

    const rFresh = await handleChatCore(makeOptions({ extraBody: prompt }));
    expect(rFresh.response.headers.get("x-9router-cache")).toBe("miss");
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

  it("Scenario 1 (Hit increases): shares cache across accounts/providers in cross-provider and across models in global", async () => {
    const reply = { id: "chatcmpl-shared", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "shared answer" }, finish_reason: "stop" }] };
    executeMock.mockImplementation(async () => ({ response: makeCompletionResponse(reply), url: "https://api.openai.com/v1/chat/completions" }));

    const { setResponseCacheOverride, clearResponseCacheOverride } = await import("../../open-sse/config/responseCacheConfig.js");
    const { clearResponseCache } = await import("../../open-sse/services/responseCache.js");
    const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

    try {
      // 1a. Under per-identity: 2 different accounts miss each other (2 upstream calls)
      setResponseCacheOverride({ enabled: true, cacheScope: "per-identity" });
      const reqA = makeOptions({ credentials: { connectionId: "acc-1", apiKey: "sk-key-1" } });
      const reqB = makeOptions({ credentials: { connectionId: "acc-2", apiKey: "sk-key-2" } });
      expect((await handleChatCore(reqA)).response.headers.get("x-9router-cache")).toBe("miss");
      expect((await handleChatCore(reqB)).response.headers.get("x-9router-cache")).toBe("miss");
      expect(executeMock).toHaveBeenCalledTimes(2);

      // 1b. Under cross-provider: different accounts & different providers for same model HIT (only 1 upstream call)
      clearResponseCache();
      executeMock.mockClear();
      setResponseCacheOverride({ enabled: true, cacheScope: "cross-provider" });
      const cp1 = await handleChatCore({
        ...makeOptions({ credentials: { connectionId: "acc-1", apiKey: "sk-1" } }),
        modelInfo: { provider: "deepseek", model: "gpt-4o" },
        body: { model: "gpt-4o", stream: false, messages: [{ role: "user", content: "repeat prompt" }] },
      });
      const cp2 = await handleChatCore({
        ...makeOptions({ credentials: { connectionId: "acc-2", apiKey: "sk-2" } }),
        modelInfo: { provider: "openrouter", model: "gpt-4o" },
        body: { model: "gpt-4o", stream: false, messages: [{ role: "user", content: "repeat prompt" }] },
      });
      expect(cp1.response.headers.get("x-9router-cache")).toBe("miss");
      expect(cp2.response.headers.get("x-9router-cache")).toBe("hit");
      expect(executeMock).toHaveBeenCalledTimes(1);

      // 1c. Under global: different provider AND different model HIT when prompt & sourceFormat match (only 1 upstream call)
      clearResponseCache();
      executeMock.mockClear();
      setResponseCacheOverride({ enabled: true, cacheScope: "global" });
      const g1 = await handleChatCore({
        ...makeOptions({ credentials: { connectionId: "acc-1", apiKey: "sk-1" } }),
        modelInfo: { provider: "openrouter", model: "gpt-4o" },
        body: { model: "gpt-4o", stream: false, messages: [{ role: "user", content: "global prompt" }] },
      });
      const g2 = await handleChatCore({
        ...makeOptions({ credentials: { connectionId: "acc-2", apiKey: "sk-2" } }),
        modelInfo: { provider: "deepseek", model: "deepseek-chat" },
        body: { model: "deepseek-chat", stream: false, messages: [{ role: "user", content: "global prompt" }] },
      });
      expect(g1.response.headers.get("x-9router-cache")).toBe("miss");
      expect(g2.response.headers.get("x-9router-cache")).toBe("hit");
      expect(executeMock).toHaveBeenCalledTimes(1);
    } finally {
      clearResponseCacheOverride();
    }
  });

  it("Scenario 2 (Bypass/Miss): bypasses agentic tool requests and misses changing multi-turn prompts even in global scope", async () => {
    const reply = { id: "chatcmpl-turn", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] };
    executeMock.mockImplementation(async () => ({ response: makeCompletionResponse(reply), url: "https://api.deepseek.com/chat/completions" }));

    const { setResponseCacheOverride, clearResponseCacheOverride } = await import("../../open-sse/config/responseCacheConfig.js");
    const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

    try {
      setResponseCacheOverride({ enabled: true, cacheScope: "global" });

      // 2a. Agentic request with tools (like Claude Code / Cursor) -> always bypasses
      const toolReq = makeOptions({
        extraBody: {
          tools: [{ type: "function", function: { name: "read_file", parameters: { type: "object", properties: {} } } }],
        },
      });
      const t1 = await handleChatCore(toolReq);
      const t2 = await handleChatCore(toolReq);
      expect(t1.response.headers.get("x-9router-cache")).toBe("bypass");
      expect(t2.response.headers.get("x-9router-cache")).toBe("bypass");
      expect(executeMock).toHaveBeenCalledTimes(2);

      // 2b. Multi-turn conversation with new prompt each turn -> misses every turn
      executeMock.mockClear();
      const m1 = await handleChatCore(makeOptions({ extraBody: { messages: [{ role: "user", content: "turn 1" }] } }));
      const m2 = await handleChatCore(makeOptions({
        extraBody: {
          messages: [
            { role: "user", content: "turn 1" },
            { role: "assistant", content: "ok" },
            { role: "user", content: "turn 2" },
          ],
        },
      }));
      expect(m1.response.headers.get("x-9router-cache")).toBe("miss");
      expect(m2.response.headers.get("x-9router-cache")).toBe("miss");
      expect(executeMock).toHaveBeenCalledTimes(2);
    } finally {
      clearResponseCacheOverride();
    }
  });

  it("caches text-only replies on static tool-schema requests when allowToolRequests is true, but never caches tool_calls or tool_result turns", async () => {
    const textReply = { id: "chatcmpl-t1", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "plain answer" }, finish_reason: "stop" }] };
    const toolCallReply = {
      id: "chatcmpl-t2",
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [{ id: "tc_1", type: "function", function: { name: "read_file", arguments: "{}" } }] }, finish_reason: "tool_calls" }],
    };

    const { setResponseCacheOverride, clearResponseCacheOverride } = await import("../../open-sse/config/responseCacheConfig.js");
    const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

    try {
      setResponseCacheOverride({ enabled: true, allowToolRequests: true, cacheScope: "global" });

      // 1. Static tool schema + plain text reply -> cached and hit on repeat
      executeMock.mockImplementation(async () => ({ response: makeCompletionResponse(textReply), url: "https://api.deepseek.com/chat/completions" }));
      const staticToolReq = makeOptions({
        extraBody: {
          tools: [{ type: "function", function: { name: "read_file", parameters: { type: "object", properties: {} } } }],
          messages: [{ role: "user", content: "explain this" }],
        },
      });
      const r1 = await handleChatCore(staticToolReq);
      const r2 = await handleChatCore(staticToolReq);
      expect(r1.response.headers.get("x-9router-cache")).toBe("miss");
      expect(r2.response.headers.get("x-9router-cache")).toBe("hit");
      expect(executeMock).toHaveBeenCalledTimes(1);

      // 2. Response containing tool_calls -> never cached
      executeMock.mockClear();
      executeMock.mockImplementation(async () => ({ response: makeCompletionResponse(toolCallReply), url: "https://api.deepseek.com/chat/completions" }));
      const toolCallReq = makeOptions({
        extraBody: {
          tools: [{ type: "function", function: { name: "read_file", parameters: { type: "object", properties: {} } } }],
          messages: [{ role: "user", content: "read a.txt" }],
        },
      });
      await handleChatCore(toolCallReq);
      await handleChatCore(toolCallReq);
      expect(executeMock).toHaveBeenCalledTimes(2);

      // 3. Forced tool_choice or tool history -> always bypassed
      executeMock.mockClear();
      const forced = await handleChatCore(makeOptions({
        extraBody: {
          tools: [{ type: "function", function: { name: "read_file", parameters: { type: "object", properties: {} } } }],
          tool_choice: "required",
        },
      }));
      const withToolMsg = await handleChatCore(makeOptions({
        extraBody: {
          messages: [{ role: "tool", tool_call_id: "tc_1", content: "file content" }],
        },
      }));
      expect(forced.response.headers.get("x-9router-cache")).toBe("bypass");
      expect(withToolMsg.response.headers.get("x-9router-cache")).toBe("bypass");
    } finally {
      clearResponseCacheOverride();
    }
  });

  it("gates prompt_cache_key auto-injection on autoPromptCache", async () => {
    const reply = { id: "chatcmpl-pc", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] };
    executeMock.mockImplementation(async ({ body }) => ({
      response: makeCompletionResponse({ ...reply, seenPromptCacheKey: Boolean(body?.prompt_cache_key) }),
      url: "https://api.openai.com/v1/chat/completions",
    }));

    const { setResponseCacheOverride, clearResponseCacheOverride } = await import("../../open-sse/config/responseCacheConfig.js");
    const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

    try {
      setResponseCacheOverride({ enabled: false, autoPromptCache: false });
      await handleChatCore({
        ...makeOptions(),
        modelInfo: { provider: "openai", model: "gpt-4o" },
        body: { model: "gpt-4o", stream: false, messages: [{ role: "user", content: "hi" }] },
      });
      const callDisabled = executeMock.mock.calls[0]?.[0]?.body;
      expect(callDisabled?.prompt_cache_key).toBeUndefined();

      executeMock.mockClear();
      setResponseCacheOverride({ enabled: false, autoPromptCache: true });
      await handleChatCore({
        ...makeOptions(),
        modelInfo: { provider: "openai", model: "gpt-4o" },
        body: { model: "gpt-4o", stream: false, messages: [{ role: "user", content: "hi" }] },
      });
      const callEnabled = executeMock.mock.calls[0]?.[0]?.body;
      expect(typeof callEnabled?.prompt_cache_key).toBe("string");
    } finally {
      clearResponseCacheOverride();
    }
  });
});
