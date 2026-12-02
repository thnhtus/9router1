// Built-in in-process MCP adapters exposed directly through MCP Hub without network/stdio overhead.

import { listMemories, getMemoryById, memoryStatus } from "@/lib/db/repos/agentMemoriesRepo.js";

const ownerScope = (extra = {}) => ({
  ownerType: "agent",
  ...(process.env.MEMORY_OWNER_ID ? { ownerId: process.env.MEMORY_OWNER_ID } : {}),
  ...extra,
});

const ok = (data) => ({ content: [{ type: "text", text: JSON.stringify(data) }] });
const fail = (msg) => ({ content: [{ type: "text", text: JSON.stringify({ error: msg }) }], isError: true });

const MEMORY_TOOLS = [
  {
    name: "search_memory",
    description: "Keyword search over approved agent memories.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        type: { type: "string" },
        limit: { type: "number" },
      },
      required: ["query"],
    },
  },
  {
    name: "get_memory",
    description: "Fetch one approved memory by id.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "get_memory_context",
    description: "Compact context block built from approved memories matching the query.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        topK: { type: "number" },
      },
      required: ["query"],
    },
  },
  {
    name: "list_candidates",
    description: "Memory candidates awaiting human review (review gate).",
    inputSchema: { type: "object", properties: {} },
  },
];

async function callMemoryTool(name, a = {}) {
  if (name === "search_memory") {
    const q = String(a.query || "").toLowerCase();
    const list = await listMemories(ownerScope({ type: a.type, limit: a.limit || 10, status: "approved" }));
    return ok(
      list
        .filter((m) => String(m.content || "").toLowerCase().includes(q))
        .map(({ id, type, content, metadata }) => ({ id, type, content, metadata }))
    );
  }
  if (name === "get_memory") {
    const m = await getMemoryById(a.id);
    if (!m || memoryStatus(m) !== "approved") return fail("not found");
    return ok(m);
  }
  if (name === "get_memory_context") {
    const q = String(a.query || "").toLowerCase();
    const n = a.topK || 4;
    const list = await listMemories(ownerScope({ limit: 200, status: "approved" }));
    return ok({
      context: list
        .filter((m) => String(m.content || "").toLowerCase().includes(q))
        .slice(0, n)
        .map(({ id, type, content }) => ({ id, type, content })),
    });
  }
  if (name === "list_candidates") {
    return ok(await listMemories(ownerScope({ status: "candidate", limit: 50 })));
  }
  return fail(`unknown tool: ${name}`);
}

const ADAPTERS = {
  "9router-memory": {
    id: "9router-memory",
    name: "9Router Memory",
    async listTools() {
      return MEMORY_TOOLS;
    },
    async callTool(name, args) {
      return callMemoryTool(name, args);
    },
  },
};

export function getBuiltinAdapter(builtinId) {
  return ADAPTERS[builtinId] || null;
}

export function listBuiltinAdapters() {
  return Object.values(ADAPTERS).map(({ id, name }) => ({ id, name }));
}
