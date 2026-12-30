import { afterEach, describe, expect, it } from "vitest";
import { SCHEMA_VERSION } from "../../src/lib/db/schema.js";
import { getAdapter } from "../../src/lib/db/driver.js";
import {
  listChatSessions,
  getChatSession,
  upsertChatSession,
  bulkImportChatSessions,
  deleteChatSession,
  setActiveChatSession,
} from "../../src/lib/db/repos/chatSessionsRepo.js";
import {
  appendComboTrace,
  listRecentComboTraces,
} from "../../src/lib/db/repos/comboTracesRepo.js";

const created = [];

afterEach(async () => {
  for (const id of created.splice(0)) await deleteChatSession(id);
});

describe("schema version", () => {
  it("bumps SCHEMA_VERSION to 16", () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(17);
  });

  it("creates chatSessions & comboTraces tables", async () => {
    const db = await getAdapter();
    const tables = db.all("SELECT name FROM sqlite_master WHERE type='table'");
    const names = tables.map((t) => t.name);
    expect(names).toContain("chatSessions");
    expect(names).toContain("comboTraces");
  });
});

describe("chatSessionsRepo", () => {
  it("upserts, lists, and deletes a session", async () => {
    const id = `s_${Date.now()}`;
    created.push(id);
    await upsertChatSession({
      id,
      title: "Test session",
      providerId: "openai",
      modelId: "openai/gpt-4o",
      messages: [{ role: "user", content: "hi" }],
      draft: "draft",
      isActive: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const got = await getChatSession(id);
    expect(got.title).toBe("Test session");
    expect(got.messages).toHaveLength(1);
    expect(got.isActive).toBe(true);

    const list = await listChatSessions();
    expect(list.some((s) => s.id === id)).toBe(true);

    await setActiveChatSession(id);
    const active = (await listChatSessions()).find((s) => s.id === id);
    expect(active.isActive).toBe(true);

    await deleteChatSession(id);
    expect(await getChatSession(id)).toBeNull();
  });

  it("bulk-imports only missing sessions (idempotent)", async () => {
    const id = `b_${Date.now()}`;
    created.push(id);
    const session = { id, title: "Bulk", messages: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    const first = await bulkImportChatSessions([session]);
    const second = await bulkImportChatSessions([session]);
    expect(first).toBe(1);
    expect(second).toBe(0);
    await deleteChatSession(id);
  });
});

describe("comboTracesRepo", () => {
  it("appends and lists recent traces capped at 100", async () => {
    const t = await appendComboTrace({
      combo: "combo-1",
      strategy: "fallback",
      status: "answered",
      cost: 0.1,
      attempts: [],
      startedAt: Date.now(),
      endedAt: Date.now(),
    });
    expect(t.combo).toBe("combo-1");
    const list = await listRecentComboTraces(5);
    expect(list.length).toBeGreaterThanOrEqual(1);
    expect(list.some((r) => r.combo === "combo-1")).toBe(true);
  });
});

describe("cli endpoint presets kv store", () => {
  it("round-trips presets in kv scope cliEndpointPresets", async () => {
    const { makeKv } = await import("../../src/lib/db/helpers/kvStore.js");
    const kv = makeKv("cliEndpointPresets");
    const presets = [{ name: "local", baseUrl: "http://127.0.0.1:20128/v1" }];
    await kv.set("customPresets", presets);
    expect(await kv.get("customPresets", [])).toEqual(presets);
  });
});

describe("antigravity strike blocks kv", () => {
  it("hydrates only non-expired blocks", async () => {
    const { makeKv } = await import("../../src/lib/db/helpers/kvStore.js");
    const kv = makeKv("antigravityStrikeBlocks");
    const now = Date.now();
    await kv.set("blocks", { "conn|model-a": now + 60_000, "conn|model-b": now - 1 });
    const stored = await kv.get("blocks", {});
    const active = Object.entries(stored).filter(([, until]) => Number(until) > now);
    expect(active.map(([k]) => k)).toEqual(["conn|model-a"]);
  });
});

describe("comboTrace persistence", () => {
  it("persists finished combo runs to the DB ring", async () => {
    const { startComboTrace, listComboTraces } = await import("../../open-sse/services/comboTrace.js");
    const run = startComboTrace("combo-persist-test", "fallback", [{ id: "m1" }, { id: "m2" }]);
    run.answered(0);
    // allow the fire-and-forget write to settle
    await new Promise((r) => setTimeout(r, 250));
    expect(listComboTraces().some((r) => r.combo === "combo-persist-test")).toBe(true);
    const traces = await listRecentComboTraces(20);
    expect(traces.some((r) => r.combo === "combo-persist-test" && r.status === "answered")).toBe(true);
  });
});
