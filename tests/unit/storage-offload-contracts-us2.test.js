import { describe, it, expect } from "vitest";
import fs from "node:fs";
const sql = fs.readFileSync(new URL("../../scripts/supabase/049-heavy-storage.sql", import.meta.url), "utf8");
describe("US2 schema/RPC contract", () => {
  it("has usage tables and atomic RPCs", () => {
    for (const t of ["usage_history", "usage_daily", "app_meta", "token_saver_hourly", "prompt_instruction_hourly", "skill_pick_hourly", "mcp_call_hourly", "jev_hourly"]) expect(sql).toContain(`public.${t}`);
    for (const fn of ["record_usage", "mcp_call_hourly_inc", "token_saver_hourly_inc", "prompt_instruction_hourly_inc", "skill_pick_hourly_inc", "jev_hourly_inc"]) expect(sql).toContain(fn);
    expect(sql).toContain("p_daily_delta");
  });
});
