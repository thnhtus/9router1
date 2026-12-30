import { describe, it, expect } from "vitest";
import fs from "node:fs";
const sql = fs.readFileSync(new URL("../../scripts/supabase/049-heavy-storage.sql", import.meta.url), "utf8");
describe("US3 schema contract", () => {
  it("has history + raw log tables and retention columns", () => {
    for (const t of ["agent_workflow_trigger_events", "agent_workflow_runs", "agent_runs", "agent_run_interventions", "delegation_alerts", "jev_logs"]) expect(sql).toContain(`public.${t}`);
    expect(sql).toContain("started_at timestamptz");
    expect(sql).toContain("until text");
  });
});
