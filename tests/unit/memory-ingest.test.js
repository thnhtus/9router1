import { describe, it, expect, vi, beforeEach } from "vitest";

const saved = [];
const scheduled = [];
const memories = [];
const settings = { memoryHarnessIngest: true };
let createError = null;

vi.mock("@/lib/db/repos/requestDetailsRepo.js", () => ({
  saveRequestDetail: async (d) => { saved.push(d); },
}));
vi.mock("@/lib/memory/evaluate.js", async (importOriginal) => ({
  ...(await importOriginal()),
  scheduleSessionEval: (sessionId, opts) => { scheduled.push({ sessionId, ...opts }); },
}));
vi.mock("@/lib/db/repos/agentMemoriesRepo.js", () => ({
  createMemory: async (d) => {
    if (createError) throw createError;
    const mem = { id: `mem-${memories.length + 1}`, ...d };
    memories.push(mem);
    return mem;
  },
}));
vi.mock("@/lib/db/repos/settingsRepo.js", () => ({
  getSettings: async () => ({ ...settings }),
}));

const { POST, buildTurnDetail } = await import("@/app/api/v1/memory/ingest/route.js");
const post = (body) => new Request("http://localhost/api/v1/memory/ingest", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

beforeEach(() => {
  saved.length = 0;
  scheduled.length = 0;
  memories.length = 0;
  settings.memoryHarnessIngest = true;
  createError = null;
});

describe("harness turn ingest", () => {
  it("rejects a missing sessionId", async () => {
    const res = await POST(post({ prompt: "hi" }));
    expect(res.status).toBe(400);
  });

  it("rejects an empty turn", async () => {
    const res = await POST(post({ sessionId: "s1" }));
    expect(res.status).toBe(400);
  });

  it("stores a turn in the shape evaluateSession reads", async () => {
    const res = await POST(post({
      sessionId: "s2",
      harness: "pi",
      prompt: "fix the migration",
      response: "done",
      tools: [{ name: "bash", input: "npm run migrate", output: "ok" }],
    }));
    expect(res.status).toBe(200);
    const d = saved.at(-1);
    expect(d.sessionId).toBe("s2");
    expect(d.provider).toBe("harness:pi");
    expect(d.request.messages[0]).toEqual({ role: "user", content: "fix the migration" });
    expect(d.response.content).toContain("npm run migrate");
    expect(scheduled.at(-1)).toEqual({ sessionId: "s2", ownerType: "agent", ownerId: "harness:pi" });
  });

  it("redacts secrets and caps tool count", () => {
    const d = buildTurnDetail({
      sessionId: "s3",
      prompt: "Authorization: Bearer abc.def",
      response: "ok",
      tools: Array.from({ length: 80 }, (_, i) => ({ name: `t${i}`, input: "x", output: "y" })),
    });
    expect(d.request.messages[0].content).not.toContain("abc.def");
    expect(d.response.content.split("\n- ").length - 1).toBe(50);
  });
});

describe("harness memory entries", () => {
  it("stores a long-term write as an approved semantic memory", async () => {
    const res = await POST(post({
      sessionId: "m1",
      harness: "pi",
      entries: [{ kind: "memory_write", target: "long_term", mode: "append", content: "#decision use Postgres" }],
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, accepted: 1, skipped: 0 });
    expect(body.memories[0]).toMatchObject({ id: "mem-1", type: "semantic", status: "approved" });
    expect(memories[0]).toMatchObject({
      ownerType: "agent",
      ownerId: "harness:pi",
      type: "semantic",
      metadata: { source: "harness", kind: "memory_write", target: "long_term", status: "approved" },
    });
    // Entries are already-kept memories; no Jev evaluation is scheduled for them.
    expect(scheduled).toHaveLength(0);
    expect(saved).toHaveLength(0);
  });

  it("mixes daily and scratchpad entries with their own types", async () => {
    const res = await POST(post({
      sessionId: "m2",
      harness: "pi",
      entries: [
        { kind: "memory_write", target: "daily", date: "2026-12-13", content: "daily note" },
        { kind: "scratchpad", action: "done", content: "BUG-002", text: "BUG-002" },
      ],
    }));
    const body = await res.json();
    expect(body.accepted).toBe(2);
    expect(memories.map((m) => m.type)).toEqual(["episodic", "working"]);
  });

  it("dedupes entries that share a tool call id (retry of the same write)", async () => {
    const entry = { kind: "memory_write", target: "long_term", content: "same", toolCallId: "call-1" };
    const res = await POST(post({ sessionId: "m3", harness: "pi", entries: [entry, entry] }));
    const body = await res.json();
    expect(body.accepted).toBe(1);
    expect(body.skipped).toBe(1);
    expect(memories).toHaveLength(1);
  });

  it("keeps distinct entries without a tool call id", async () => {
    const entry = { kind: "memory_write", target: "long_term", content: "same" };
    const res = await POST(post({ sessionId: "m3b", harness: "pi", entries: [entry, entry] }));
    const body = await res.json();
    expect(body.accepted).toBe(2);
    expect(memories).toHaveLength(2);
  });

  it("treats a unique violation as a skipped duplicate, and keeps going", async () => {
    createError = Object.assign(new Error("UNIQUE constraint failed"), { code: 23505 });
    const res = await POST(post({
      sessionId: "m4",
      harness: "pi",
      entries: [{ kind: "memory_write", target: "long_term", content: "retry" }],
    }));
    const body = await res.json();
    expect(body).toMatchObject({ accepted: 0, skipped: 1 });
    createError = null;
    const again = await POST(post({ sessionId: "m4", harness: "pi", entries: [{ kind: "memory_write", target: "long_term", content: "new" }] }));
    expect((await again.json()).accepted).toBe(1);
  });

  it("skips invalid entries without failing the batch", async () => {
    const res = await POST(post({
      sessionId: "m5",
      harness: "pi",
      entries: [
        { kind: "memory_write", target: "nowhere", content: "bad target" },
        { kind: "memory_write", target: "long_term", content: "good" },
      ],
    }));
    const body = await res.json();
    expect(body).toMatchObject({ accepted: 1, skipped: 1 });
  });

  it("caps the batch at 50 entries", async () => {
    const entries = Array.from({ length: 60 }, (_, i) => ({ kind: "memory_write", target: "long_term", content: `e${i}` }));
    const res = await POST(post({ sessionId: "m6", harness: "pi", entries }));
    const body = await res.json();
    expect(body.accepted).toBe(50);
  });

  it("does nothing when memoryHarnessIngest is off", async () => {
    settings.memoryHarnessIngest = false;
    const res = await POST(post({
      sessionId: "m7",
      harness: "pi",
      entries: [{ kind: "memory_write", target: "long_term", content: "x" }],
    }));
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, accepted: 0, skipped: 1 });
    expect(memories).toHaveLength(0);
  });

  it("keeps turn ingest working alongside entries", async () => {
    const res = await POST(post({
      sessionId: "m8",
      harness: "pi",
      prompt: "hello",
      response: "world",
      entries: [{ kind: "memory_write", target: "long_term", content: "mirrored" }],
    }));
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, sessionId: "m8", accepted: 1 });
    expect(saved).toHaveLength(1);
    expect(scheduled).toHaveLength(1);
  });
});
