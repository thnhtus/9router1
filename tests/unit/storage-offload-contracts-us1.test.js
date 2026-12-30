import { describe, it, expect } from "vitest";
import fs from "node:fs";
const sql = fs.readFileSync(new URL("../../scripts/supabase/049-heavy-storage.sql", import.meta.url), "utf8");
describe("US1 schema contract", () => {
  it("has canonical tables and indexes", () => {
    for (const t of ["request_details", "model_agent_runs", "combo_traces"]) expect(sql).toContain(`public.${t}`);
    expect(sql).toContain("started_at bigint not null");
    expect(sql).toContain("enable row level security");
  });
});
