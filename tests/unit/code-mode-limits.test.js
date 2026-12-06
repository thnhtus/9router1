import { describe, it, expect } from "vitest";
import { normalizeCodeModeConfig, CODE_MODE_DEFAULTS, clampInt } from "@/lib/mcp/codeMode/limits.js";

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
});
