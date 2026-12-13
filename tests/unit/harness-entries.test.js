import { describe, it, expect } from "vitest";
import {
  ENTRY_TYPE_MAP,
  HARNESS_CONTENT_MAX,
  entryKeyOf,
  entryType,
  groupEntriesByKey,
  isUniqueViolation,
  normalizeEntry,
} from "@/lib/memory/harnessEntries.js";

const ctx = { sessionId: "s1", harness: "pi", index: 0 };

describe("harness entries", () => {
  it("maps each kind to its AgentMemory type", () => {
    expect(entryType("memory_write", "long_term")).toBe("semantic");
    expect(entryType("memory_write", "daily")).toBe("episodic");
    expect(entryType("scratchpad")).toBe("working");
    expect(ENTRY_TYPE_MAP["memory_write:long_term"]).toBe("semantic");
  });

  it("keys are stable per tool call and differ across kind or missing id", () => {
    const a = entryKeyOf({ sessionId: "s", toolCallId: "t1", index: 0, kind: "memory_write" });
    const b = entryKeyOf({ sessionId: "s", toolCallId: "t1", index: 0, kind: "memory_write" });
    const d = entryKeyOf({ sessionId: "s", toolCallId: "t1", index: 0, kind: "scratchpad" });
    const noId0 = entryKeyOf({ sessionId: "s", index: 0, kind: "memory_write" });
    const noId1 = entryKeyOf({ sessionId: "s", index: 1, kind: "memory_write" });
    expect(a).toBe(b);
    expect(a).not.toBe(d);
    expect(noId0).not.toBe(noId1);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
  });

  it("normalizes a long-term write into an approved semantic entry", () => {
    const e = normalizeEntry({ kind: "memory_write", target: "long_term", mode: "append", content: "#decision use Postgres" }, ctx);
    expect(e.type).toBe("semantic");
    expect(e.content).toBe("#decision use Postgres");
    expect(e.metadata).toMatchObject({
      source: "harness",
      kind: "memory_write",
      target: "long_term",
      mode: "append",
      sessionId: "s1",
      harness: "pi",
      status: "approved",
    });
    expect(e.metadata.entryKey).toBe(e.entryKey);
  });

  it("keeps the daily date and drops invalid dates", () => {
    const ok = normalizeEntry({ kind: "memory_write", target: "daily", date: "2026-12-13", content: "log" }, ctx);
    expect(ok.type).toBe("episodic");
    expect(ok.metadata.date).toBe("2026-12-13");
    const bad = normalizeEntry({ kind: "memory_write", target: "daily", date: "yesterday", content: "log" }, ctx);
    expect(bad.metadata.date).toBeUndefined();
  });

  it("normalizes scratchpad actions as working memory", () => {
    const e = normalizeEntry({ kind: "scratchpad", action: "done", content: "BUG-002", text: "BUG-002" }, ctx);
    expect(e.type).toBe("working");
    expect(e.metadata.action).toBe("done");
    expect(e.metadata.text).toBe("BUG-002");
  });

  it("rejects unknown kinds, targets and actions", () => {
    expect(normalizeEntry({ kind: "memory_forget", content: "x" }, ctx)).toBeNull();
    expect(normalizeEntry({ kind: "memory_write", target: "somewhere", content: "x" }, ctx)).toBeNull();
    expect(normalizeEntry({ kind: "scratchpad", action: "explode", content: "x" }, ctx)).toBeNull();
    expect(normalizeEntry({ kind: "memory_write", target: "long_term", content: "   " }, ctx)).toBeNull();
    expect(normalizeEntry(null, ctx)).toBeNull();
  });

  it("redacts secrets and truncates long content", () => {
    const e = normalizeEntry(
      { kind: "memory_write", target: "long_term", content: "Authorization: Bearer abc.def.ghi " + "x".repeat(HARNESS_CONTENT_MAX) },
      ctx,
    );
    expect(e.content).not.toContain("abc.def.ghi");
    expect(e.content.length).toBe(HARNESS_CONTENT_MAX);
    expect(e.metadata.truncated).toBe(true);
  });

  it("groups duplicate keys inside one batch, keeping the first", () => {
    const a = { entryKey: "k1", content: "first" };
    const b = { entryKey: "k1", content: "second" };
    const c = { entryKey: "k2", content: "other" };
    expect(groupEntriesByKey([a, b, c])).toEqual([a, c]);
  });

  it("recognizes unique violations from sqlite, postgres and supabase", () => {
    expect(isUniqueViolation({ code: "23505" })).toBe(true);
    expect(isUniqueViolation({ message: "UNIQUE constraint failed: agentMemories" })).toBe(true);
    expect(isUniqueViolation({ code: "23505", message: 'duplicate key value violates unique constraint "idx_pg_am_entry_key"' })).toBe(true);
    expect(isUniqueViolation(new Error("network down"))).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
  });
});
