// US3: session affinity map — pin, fallback-retains-key, TTL eviction, no session unchanged.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  getSessionAffinity,
  setSessionAffinity,
  clearSessionAffinity,
  clearSessionStore,
} from "../../open-sse/utils/sessionManager.js";

beforeEach(() => clearSessionStore());
afterEach(() => { vi.useRealTimers(); clearSessionStore(); });

describe("session affinity", () => {
  it("returns null when no session id or no entry", () => {
    expect(getSessionAffinity("anthropic", null)).toBeNull();
    expect(getSessionAffinity("anthropic", "missing")).toBeNull();
    setSessionAffinity("anthropic", null, "conn-1", "claude");
    expect(getSessionAffinity("anthropic", null)).toBeNull();
  });

  it("pins provider+session to connection/model", () => {
    setSessionAffinity("anthropic", "sess-1", "conn-1", "claude-sonnet-4-6");
    expect(getSessionAffinity("anthropic", "sess-1")).toEqual({
      connectionId: "conn-1",
      model: "claude-sonnet-4-6",
    });
    // provider isolation
    expect(getSessionAffinity("openai", "sess-1")).toBeNull();
  });

  it("retains key when affinity read after fallback (no delete)", () => {
    setSessionAffinity("anthropic", "sess-2", "conn-a", "claude");
    expect(getSessionAffinity("anthropic", "sess-2")?.connectionId).toBe("conn-a");
    // Read again (simulating a fallback turn) — key still present.
    expect(getSessionAffinity("anthropic", "sess-2")?.connectionId).toBe("conn-a");
    clearSessionAffinity("anthropic", "sess-2");
    expect(getSessionAffinity("anthropic", "sess-2")).toBeNull();
  });

  it("evicts entries after TTL", () => {
    vi.useFakeTimers();
    const start = Date.now();
    vi.setSystemTime(start);
    setSessionAffinity("anthropic", "sess-ttl", "conn-t", "claude");
    expect(getSessionAffinity("anthropic", "sess-ttl")?.connectionId).toBe("conn-t");
    vi.setSystemTime(start + 31 * 60_000);
    expect(getSessionAffinity("anthropic", "sess-ttl")).toBeNull();
  });
});
