import { describe, it, expect } from "vitest";
import { normalizeEpoch, computeUsageDedupeKey, normalizeComboRows, parseArgs, MIGRATION_ENTITIES } from "../../scripts/migrate-heavy-storage.mjs";

describe("heavy storage migration helpers", () => {
  it("parses CLI safety flags", () => {
    const a = parseArgs(["--dry-run", "--verify", "--json", "--entity", "comboTraces"]);
    expect(a).toMatchObject({ dryRun: true, verify: true, json: true, entity: ["comboTraces"] });
  });
  it("normalizes epoch/ISO timestamps", () => {
    expect(normalizeEpoch("1796872047968.0")).toBe(1796872047968);
    expect(normalizeEpoch("2026-11-16T07:39:59.629Z")).toBe(Date.parse("2026-11-16T07:39:59.629Z"));
  });
  it("builds deterministic usage dedupe key", () => {
    const r = { timestamp: "t", provider: "p", model: "m", connectionId: "c", apiKey: "k", promptTokens: 1, completionTokens: 2 };
    expect(computeUsageDedupeKey(r)).toBe(computeUsageDedupeKey(r));
  });
  it("normalizes combo traces to latest 100 deterministic ids", () => {
    const rows = Array.from({ length: 130 }, (_, i) => ({ rowid: i + 1, id: i ? `id-${i}` : null, combo: "auto", strategy: "fallback", status: "ok", cost: 0, attempts: "[]", startedAt: String(1700000000000 + i), endedAt: null, level: null, levelSource: null }));
    const out = normalizeComboRows(rows);
    expect(out.length).toBe(100);
    expect(out[0].started_at).toBe(1700000000129);
    expect(out.some((r) => r.id === "id-1")).toBe(false);
    expect(normalizeComboRows(rows)[0].id).toBe(out[0].id);
  });
  it("lists all migration entities from contract", () => {
    for (const name of ["requestDetails", "modelAgentRuns", "comboTraces", "usageHistory", "usageDaily", "tokenSaverHourly", "promptInstructionHourly", "skillPickHourly", "mcpCallHourly", "agentWorkflowTriggerEvents", "agentWorkflowRuns", "agentRuns", "agentRunInterventions", "delegationAlerts", "jevLogs", "jevHourly", "jevBreakerEvents"]) expect(MIGRATION_ENTITIES).toContain(name);
  });
});
