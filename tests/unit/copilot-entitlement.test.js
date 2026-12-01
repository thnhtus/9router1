import { describe, expect, it, beforeEach, vi } from "vitest";

// The catalog fetch and the entitlement probes both go through proxyAwareFetch.
const mocks = vi.hoisted(() => ({ proxyAwareFetch: vi.fn() }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: mocks.proxyAwareFetch,
}));

import {
  expandCatalog,
  clearCopilotModelCache,
  resolveCopilotModels,
} from "../../open-sse/services/copilotModels.js";
import {
  probeCopilotModel,
  probeCopilotModels,
  probeEndpointFor,
} from "../../open-sse/services/copilotProbe.js";

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("Copilot catalog shape", () => {
  it("keeps chat models whose policy is null and drops embedding/policy-disabled rows", () => {
    const models = expandCatalog([
      // Legacy gpt-4o has no policy block at all and is the only working family
      // on a free plan, so an `policy && state !== enabled` filter must not eat it.
      { id: "gpt-4o", name: "GPT-4o", policy: null, capabilities: { type: "chat" }, supported_endpoints: null },
      { id: "text-embedding-3-small", capabilities: { type: "embedding" } },
      { id: "claude-sonnet-5", capabilities: { type: "chat" }, policy: { state: "disabled" } },
      {
        id: "gpt-5.4-nano",
        name: "GPT-5.4 nano",
        version: "gpt-5.4-nano-1",
        capabilities: { type: "chat", limits: { max_prompt_tokens: 400000 } },
        supported_endpoints: ["/responses", "ws:/responses"],
      },
    ]);

    expect(models.map((m) => m.id)).toEqual(["gpt-4o", "gpt-5.4-nano"]);
    expect(models[0].supportedEndpoints).toBeNull();
    expect(models[1]).toMatchObject({
      version: "gpt-5.4-nano-1",
      supportedEndpoints: ["/responses", "ws:/responses"],
      capabilities: { type: "chat", limits: { max_prompt_tokens: 400000 } },
    });
  });

  it("de-duplicates repeated ids", () => {
    const models = expandCatalog([
      { id: "gpt-4.1", capabilities: { type: "chat" } },
      { id: "gpt-4.1", capabilities: { type: "chat" } },
    ]);
    expect(models).toHaveLength(1);
  });
});

describe("probeEndpointFor", () => {
  it("routes claude models to the Anthropic shim like the executor does", () => {
    expect(probeEndpointFor({ id: "claude-haiku-4.5", supported_endpoints: ["/chat/completions", "/v1/messages"] }))
      .toBe("/v1/messages");
  });

  it("prefers /chat/completions and falls back to /responses for responses-only models", () => {
    expect(probeEndpointFor({ id: "gpt-4o", supported_endpoints: ["/chat/completions", "/responses"] }))
      .toBe("/chat/completions");
    expect(probeEndpointFor({ id: "gpt-5.4-nano", supported_endpoints: ["/responses", "ws:/responses"] }))
      .toBe("/responses");
  });

  it("defaults to /chat/completions when the catalog omits endpoints", () => {
    expect(probeEndpointFor({ id: "gpt-4o", supported_endpoints: null })).toBe("/chat/completions");
    expect(probeEndpointFor({ id: "gpt-4o" })).toBe("/chat/completions");
  });
});

describe("probeCopilotModel", () => {
  const model = { id: "gpt-4o", supported_endpoints: null };

  it("marks a model not entitled when Copilot answers model_not_supported", async () => {
    const result = await probeCopilotModel(model, "tok", {
      fetchImpl: async () => jsonResponse({ error: { message: "The requested model is not supported.", code: "model_not_supported" } }, 400),
    });
    expect(result).toMatchObject({ id: "gpt-4o", entitled: false, code: "model_not_supported", endpoint: "/chat/completions" });
  });

  it("treats an accepted-but-empty request as entitled", async () => {
    const result = await probeCopilotModel(model, "tok", {
      fetchImpl: async () => jsonResponse({ error: { message: "messages must be non-empty", code: "" } }, 400),
    });
    expect(result.entitled).toBe(true);
  });

  it("treats a /responses-only model's invalid_request_body as entitled", async () => {
    const result = await probeCopilotModel(
      { id: "gpt-5.4-nano", supported_endpoints: ["/responses"] },
      "tok",
      { fetchImpl: async () => jsonResponse({ error: { message: "Invalid type for 'input'", code: "invalid_request_body" } }, 400) },
    );
    expect(result).toMatchObject({ entitled: true, endpoint: "/responses" });
  });

  it("detects the no-available-endpoints answer even without a code field", async () => {
    const result = await probeCopilotModel(model, "tok", {
      fetchImpl: async () => jsonResponse({ message: "no model endpoints available given user constraints" }, 400),
    });
    expect(result.entitled).toBe(false);
  });

  it("keeps a model when the probe itself fails, so a flaky network cannot hide it", async () => {
    const result = await probeCopilotModel(model, "tok", {
      fetchImpl: async () => { throw new Error("ECONNRESET"); },
    });
    expect(result).toMatchObject({ entitled: true, error: "ECONNRESET" });
  });
});

describe("probeCopilotModels", () => {
  it("probes every model under a bounded worker pool and returns them all", async () => {
    let inFlight = 0;
    let peak = 0;
    const models = Array.from({ length: 20 }, (_, i) => ({ id: `m${i}` }));
    const results = await probeCopilotModels(models, "tok", {
      concurrency: 4,
      fetchImpl: async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight -= 1;
        return jsonResponse({ error: { message: "messages must be non-empty" } }, 400);
      },
    });
    expect(results.size).toBe(20);
    expect(peak).toBeLessThanOrEqual(4);
    for (let i = 0; i < 20; i += 1) expect(results.get(`m${i}`).entitled).toBe(true);
  });

  it("returns an empty map for an empty catalog", async () => {
    expect((await probeCopilotModels([], "tok")).size).toBe(0);
  });
});

describe("resolveCopilotModels entitlement filtering", () => {
  const credentials = { accessToken: "gho_test", providerSpecificData: { copilotToken: "copilot_test" } };

  beforeEach(() => {
    clearCopilotModelCache();
    mocks.proxyAwareFetch.mockReset();
  });

  it("drops models the account cannot invoke and keeps the rest", async () => {
    mocks.proxyAwareFetch.mockImplementation(async (url, init = {}) => {
      if (String(url).endsWith("/models")) {
        return jsonResponse({
          data: [
            { id: "gpt-4o", capabilities: { type: "chat" }, supported_endpoints: null },
            { id: "kimi-k3-copilot", capabilities: { type: "chat" }, policy: { state: "enabled" }, supported_endpoints: ["/chat/completions"] },
            { id: "claude-sonnet-5", capabilities: { type: "chat" }, policy: { state: "disabled" } },
          ],
        });
      }
      const body = JSON.parse(init.body || "{}");
      if (body.model === "kimi-k3-copilot") {
        return jsonResponse({ error: { message: "The requested model is not supported.", code: "model_not_supported" } }, 400);
      }
      return jsonResponse({ error: { message: "messages must be non-empty" } }, 400);
    });

    const result = await resolveCopilotModels(credentials, { forceRefresh: true });

    expect(result.models.map((m) => m.id)).toEqual(["gpt-4o"]);
    // 1 catalog fetch + 2 probes; the policy-disabled model never gets probed.
    expect(mocks.proxyAwareFetch).toHaveBeenCalledTimes(3);
  });

  it("caches the result per credential and re-probes only on forceRefresh", async () => {
    mocks.proxyAwareFetch.mockResolvedValue(jsonResponse({
      data: [{ id: "gpt-4o", capabilities: { type: "chat" } }],
    }));

    await resolveCopilotModels(credentials, { forceRefresh: true });
    const callsAfterFirst = mocks.proxyAwareFetch.mock.calls.length;
    const cached = await resolveCopilotModels(credentials);

    expect(cached.models.map((m) => m.id)).toEqual(["gpt-4o"]);
    expect(mocks.proxyAwareFetch).toHaveBeenCalledTimes(callsAfterFirst);
  });

  it("returns the unfiltered catalog when every probe is rejected, so /v1/models never goes empty", async () => {
    mocks.proxyAwareFetch.mockImplementation(async (url) => {
      if (String(url).endsWith("/models")) {
        return jsonResponse({ data: [{ id: "kimi-k3-copilot", capabilities: { type: "chat" } }] });
      }
      return jsonResponse({ error: { code: "model_not_supported" } }, 400);
    });

    const result = await resolveCopilotModels(credentials, { forceRefresh: true });
    expect(result.models.map((m) => m.id)).toEqual(["kimi-k3-copilot"]);
  });
});

describe("resolveCopilotModels policy", () => {
  const credentials = { accessToken: "gho_test", providerSpecificData: { copilotToken: "copilot_test" } };

  beforeEach(() => {
    clearCopilotModelCache();
    mocks.proxyAwareFetch.mockReset();
  });

  const catalogWithOneRejected = async (url) => {
    if (String(url).endsWith("/models")) {
      return jsonResponse({
        data: [
          { id: "gpt-4o", capabilities: { type: "chat" } },
          { id: "kimi-k3-copilot", capabilities: { type: "chat" } },
        ],
      });
    }
    const model = JSON.parse(mocks.proxyAwareFetch.mock.calls.at(-1)[1].body).model;
    if (model === "kimi-k3-copilot") {
      return jsonResponse({ error: { message: "The requested model is not supported.", code: "model_not_supported" } }, 400);
    }
    return jsonResponse({ error: { message: "messages must be non-empty" } }, 400);
  };

  it("advertises the raw catalog without probing when the policy is catalog", async () => {
    mocks.proxyAwareFetch.mockImplementation(catalogWithOneRejected);
    const result = await resolveCopilotModels(
      { ...credentials, providerSpecificData: { ...credentials.providerSpecificData, copilotModelPolicy: "catalog" } },
      { forceRefresh: true },
    );

    expect(result.policy).toBe("catalog");
    expect(result.models.map((m) => m.id)).toEqual(["gpt-4o", "kimi-k3-copilot"]);
    expect(result.unavailable).toEqual([]);
    // Only the catalog fetch — no probes at all.
    expect(mocks.proxyAwareFetch).toHaveBeenCalledTimes(1);
  });

  it("still reports unavailable models under the manual policy", async () => {
    mocks.proxyAwareFetch.mockImplementation(catalogWithOneRejected);
    const result = await resolveCopilotModels(
      { ...credentials, providerSpecificData: { ...credentials.providerSpecificData, copilotModelPolicy: "manual" } },
      { forceRefresh: true },
    );

    expect(result.policy).toBe("manual");
    expect(result.models.map((m) => m.id)).toEqual(["gpt-4o"]);
    expect(result.unavailable.map((m) => m.id)).toEqual(["kimi-k3-copilot"]);
  });

  it("does not let a catalog-policy cache entry leak into a later entitled read", async () => {
    mocks.proxyAwareFetch.mockImplementation(catalogWithOneRejected);
    const catalogConn = { ...credentials, providerSpecificData: { ...credentials.providerSpecificData, copilotModelPolicy: "catalog" } };
    await resolveCopilotModels(catalogConn, { forceRefresh: true });

    const entitled = await resolveCopilotModels(credentials, { policy: "entitled" });
    expect(entitled.models.map((m) => m.id)).toEqual(["gpt-4o"]);
  });
});
