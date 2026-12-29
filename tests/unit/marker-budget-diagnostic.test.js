import { describe, it, expect, vi } from "vitest";
import { applyPromptCachePolicy } from "../../open-sse/translator/concerns/cacheAnchor.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

describe("marker budget diagnostic (US4)", () => {
  it("leaves payload untouched and emits marker_budget_exhausted when overflow", () => {
    const body = {
      messages: [
        { role: "user", content: [{ type: "text", text: "a", cache_control: { type: "ephemeral" } }] },
        { role: "user", content: [{ type: "text", text: "b", cache_control: { type: "ephemeral" } }] },
        { role: "user", content: [{ type: "text", text: "c", cache_control: { type: "ephemeral" } }] },
        { role: "user", content: [{ type: "text", text: "d", cache_control: { type: "ephemeral" } }] },
      ],
    };
    const before = JSON.stringify(body);
    const onDiag = vi.fn();
    applyPromptCachePolicy(body, {
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      format: FORMATS.CLAUDE,
      policy: { enabled: true, capability: { support: "yes", mode: "auto", marker: "anthropic-ephemeral", markerLimit: 4 } },
      onDiagnostic: onDiag,
    });
    expect(JSON.stringify(body)).toBe(before);
    expect(onDiag).toHaveBeenCalledWith(expect.objectContaining({
      event: "marker_budget_exhausted",
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      clientMarkerCount: 4,
      limit: 4,
    }));
  });

  it("does not emit diagnostic under budget", () => {
    const body = {
      system: [{ type: "text", text: "s" }],
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    };
    const onDiag = vi.fn();
    applyPromptCachePolicy(body, {
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      format: FORMATS.CLAUDE,
      policy: { enabled: true, capability: { support: "yes", mode: "auto", marker: "anthropic-ephemeral", markerLimit: 4 } },
      onDiagnostic: onDiag,
    });
    expect(onDiag).not.toHaveBeenCalled();
  });

  it("never throws when diagnostic sink throws", () => {
    const body = {
      messages: [
        { role: "user", content: [{ type: "text", text: "a", cache_control: { type: "ephemeral" } }] },
        { role: "user", content: [{ type: "text", text: "b", cache_control: { type: "ephemeral" } }] },
        { role: "user", content: [{ type: "text", text: "c", cache_control: { type: "ephemeral" } }] },
        { role: "user", content: [{ type: "text", text: "d", cache_control: { type: "ephemeral" } }] },
      ],
    };
    expect(() => applyPromptCachePolicy(body, {
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      format: FORMATS.CLAUDE,
      policy: { enabled: true, capability: { support: "yes", mode: "auto", marker: "anthropic-ephemeral", markerLimit: 4 } },
      onDiagnostic: () => { throw new Error("boom"); },
    })).not.toThrow();
  });
});
