import { describe, it, expect } from "vitest";
import { normalizeStartedAt, rowToTrace } from "../../src/lib/db/repos/comboTracesRepo.js";
import { RETENTION, ENTITIES } from "../../src/lib/db/storage/entities.js";

describe("US1 observability offload helpers", () => {
  it("normalizes mixed combo trace timestamps", () => {
    expect(normalizeStartedAt("1796872047968.0")).toBe(1796872047968);
    expect(normalizeStartedAt("2026-11-16T07:39:59.629Z")).toBe(Date.parse("2026-11-16T07:39:59.629Z"));
    const row = rowToTrace({ id: "t1", combo: "auto", strategy: "fallback", status: "ok", cost: "0", attempts: "[{\"model\":\"m\"}]", startedAt: "1796872047968.0", endedAt: null, level: "L1", levelSource: "router" });
    expect(row.startedAt).toBe(1796872047968);
    expect(row.attempts[0].model).toBe("m");
  });
  it("retention defaults cover request/model/combo", () => {
    expect(RETENTION.comboTraces.maxRows).toBe(100);
    expect(RETENTION.modelAgentRuns.completedDays).toBe(30);
    expect(RETENTION.requestDetailsFallbackMax).toBe(200);
    expect(ENTITIES.comboTraces.supabase).toBe("combo_traces");
  });
});
