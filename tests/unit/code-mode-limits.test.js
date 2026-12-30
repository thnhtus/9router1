import { describe, it, expect, vi, afterEach } from "vitest";
import { normalizeCodeModeConfig, CODE_MODE_DEFAULTS, CODE_MODE_BOUNDS, clampInt } from "@/lib/mcp/codeMode/limits.js";

afterEach(() => {
  vi.resetModules();
  delete process.env.MCP_CODE_MODE_TRUST_LOCAL;
});

describe("code-mode limits", () => {
  it("defaults expose=both and sandbox=quickjs", () => {
    const c = normalizeCodeModeConfig(undefined);
    expect(c.enabled).toBe(false);
    expect(c.expose).toBe("both");
    expect(c.sandbox).toBe("quickjs");
    expect(c.timeoutMs).toBe(30000);
    expect(c.maxCallsPerRun).toBe(64);
  });

  it("keeps valid values and clamps out-of-range", () => {
    const c = normalizeCodeModeConfig({ enabled: true, expose: "code_only", sandbox: "docker", timeoutMs: 999999, maxOutputChars: 1, maxCallsPerRun: 0 });
    expect(c.enabled).toBe(true);
    expect(c.expose).toBe("code_only");
    expect(c.sandbox).toBe("docker");
    expect(c.timeoutMs).toBe(300000);
    expect(c.maxOutputChars).toBe(2000);
    expect(c.maxCallsPerRun).toBe(1);
  });

  it("accepts all supported sandbox backends", () => {
    for (const s of ["quickjs", "isolated-vm", "vm", "docker"]) {
      expect(normalizeCodeModeConfig({ sandbox: s }).sandbox).toBe(s);
    }
  });

  it("drops unknown keys and bad types", () => {
    const c = normalizeCodeModeConfig({ expose: "weird", sandbox: "js", timeoutMs: "abc", extra: 1 });
    expect(c.expose).toBe("both");
    expect(c.sandbox).toBe("quickjs");
    expect(c.timeoutMs).toBe(CODE_MODE_DEFAULTS.timeoutMs);
    expect(c.extra).toBeUndefined();
  });

  it("never throws on junk", () => {
    expect(() => normalizeCodeModeConfig(null)).not.toThrow();
    expect(() => normalizeCodeModeConfig("x")).not.toThrow();
    expect(() => normalizeCodeModeConfig([1, 2])).not.toThrow();
  });

  it("clampInt works", () => {
    expect(clampInt("5", 1, 10, 3)).toBe(5);
    expect(clampInt("x", 1, 10, 3)).toBe(3);
    expect(clampInt(99, 1, 10, 3)).toBe(10);
  });

  it("CODE_MODE_BOUNDS values are unchanged (FR-007 regression)", () => {
    expect(CODE_MODE_BOUNDS).toEqual({
      timeoutMs: [1000, 300000],
      maxOutputChars: [2000, 500000],
      maxCallsPerRun: [1, 500],
    });
  });

  it("TRUST_LOCAL is fail-closed and only true when env is exactly '1'", async () => {
    for (const val of [undefined, "", "0", "true", "yes"]) {
      vi.resetModules();
      if (val === undefined) delete process.env.MCP_CODE_MODE_TRUST_LOCAL;
      else process.env.MCP_CODE_MODE_TRUST_LOCAL = val;
      const mod = await import("@/lib/mcp/codeMode/limits.js");
      expect(mod.TRUST_LOCAL).toBe(false);
    }

    vi.resetModules();
    process.env.MCP_CODE_MODE_TRUST_LOCAL = "1";
    const enabled = await import("@/lib/mcp/codeMode/limits.js");
    expect(enabled.TRUST_LOCAL).toBe(true);
  });
});
