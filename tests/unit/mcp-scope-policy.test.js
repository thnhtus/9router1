import { describe, it, expect } from "vitest";
import { normalizeScopePolicy, evaluateToolScopePolicy } from "../../src/lib/mcp/scopePolicy.js";
import { mergePresetsWithInstructions } from "../../src/lib/delegationPresets.js";

describe("MCP Tool Scope Policy & Delegation Presets (US5)", () => {
  it("passes unrestricted or disabled profiles untouched", () => {
    const disabled = normalizeScopePolicy({ enabled: false, mode: "read-only" });
    expect(evaluateToolScopePolicy(disabled, "write_file", { path: "src/auth/jwt.js" })).toEqual({ allowed: true });

    const unrestricted = normalizeScopePolicy({ enabled: true, mode: "unrestricted", deniedPathPatterns: ["**/.env*"] });
    expect(evaluateToolScopePolicy(unrestricted, "write_file", { path: ".env" })).toEqual({ allowed: true });
  });

  it("rejects invalid policy modes and .. path traversal in strict mode", () => {
    expect(() => normalizeScopePolicy({ enabled: true, mode: "bad-mode" }, { strict: true })).toThrow();
    expect(() => normalizeScopePolicy({ enabled: true, mode: "bounded", deniedPathPatterns: ["../secret"] }, { strict: true })).toThrow();
  });

  it("enforces read-only mode while honoring allowedToolNames overrides", () => {
    const policy = normalizeScopePolicy({
      enabled: true,
      mode: "read-only",
      allowedToolNames: ["write_audit_note"],
    }, { strict: true });

    const denied = evaluateToolScopePolicy(policy, "write_file", { path: "README.md" });
    expect(denied.allowed).toBe(false);
    expect(denied.matchedRule).toBe("read-only");

    expect(evaluateToolScopePolicy(policy, "read_file", { path: "README.md" })).toEqual({ allowed: true });
    expect(evaluateToolScopePolicy(policy, "write_audit_note", { path: "notes.md" })).toEqual({ allowed: true });
  });

  it("denies nested argument paths and shell commands matching deniedPathPatterns", () => {
    const policy = normalizeScopePolicy({
      enabled: true,
      mode: "bounded",
      deniedPathPatterns: ["**/.env*", "src/auth/**"],
    }, { strict: true });

    const hitNested = evaluateToolScopePolicy(policy, "edit_file", {
      options: { target_file: "src/auth/jwt.js" },
    });
    expect(hitNested.allowed).toBe(false);
    expect(hitNested.matchedRule).toBe("deniedPathPatterns");
    expect(hitNested.matchedPath).toBe("src/auth/jwt.js");

    const hitCmd = evaluateToolScopePolicy(policy, "bash", {
      command: "cat config/.env.production",
    });
    expect(hitCmd.allowed).toBe(false);

    expect(evaluateToolScopePolicy(policy, "edit_file", { file_path: "src/routes/products.js" })).toEqual({ allowed: true });
  });

  it("merges built-in delegation presets with existing promptInstructions without duplicates", () => {
    const merged = mergePresetsWithInstructions([
      { id: "p1", presetId: "delegation-checkpoint-summary", enabled: true },
    ]);
    const cp = merged.find((p) => p.presetId === "delegation-checkpoint-summary");
    const amb = merged.find((p) => p.presetId === "delegation-ambiguity-strict");
    expect(cp.enabled).toBe(true);
    expect(cp.instructionId).toBe("p1");
    expect(amb.enabled).toBe(false);
  });
});
