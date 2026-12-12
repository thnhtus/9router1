import { describe, it, expect } from "vitest";

// storageBackend reads env at module load; set before import via dynamic import
describe("storageBackend", () => {
  it("classifies heavy vs transactional tables", async () => {
    const m = await import("../../src/lib/db/storageBackend.js");
    expect(m.isHeavyTable("mcpCalls")).toBe(true);
    expect(m.isHeavyTable("settings")).toBe(false);
    expect(m.isTransactionalTable("settings")).toBe(true);
    expect(m.isTransactionalTable("mcpCalls")).toBe(false);
  });

  it("keeps transactional tables on sqlite regardless of env", async () => {
    const m = await import("../../src/lib/db/storageBackend.js");
    expect(m.backendFor("settings")).toBe("sqlite");
    expect(m.backendFor("providers")).toBe("sqlite");
    expect(m.backendFor("keys")).toBe("sqlite");
  });

  it("health() returns structure", async () => {
    const m = await import("../../src/lib/db/storageBackend.js");
    const h = await m.health();
    expect(h).toHaveProperty("postgres");
    expect(h).toHaveProperty("supabase");
    expect(h).toHaveProperty("sqlite");
    expect(h).toHaveProperty("heavyTables");
  });
});
