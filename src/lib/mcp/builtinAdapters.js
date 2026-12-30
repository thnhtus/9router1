// Built-in in-process MCP adapters exposed directly through MCP Hub without network/stdio overhead.

import { listMemories, getMemoryById, memoryStatus } from "@/lib/db/repos/agentMemoriesRepo.js";
import {
  listHubSkills,
  getHubSkillBySlug,
  normalizeSkillSlug,
  validateSkillSlug,
} from "@/lib/db/repos/skillsHubRepo.js";
import { getSkillProfileBySlug, resolveProfileSkills } from "@/lib/db/repos/skillProfilesRepo.js";
import { readSkillResourceFile, writeSkillContent } from "@/lib/skillsHub/store.js";
import { pickSkillsEmbedding } from "@/lib/piSkills.js";
import { RESEARCH_TOOLS, callResearchTool } from "./research/index.js";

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

const SKILLS_TOOLS = [
  {
    name: "list_skills",
    description: "List enabled skills from 9Router Skills Hub (optionally filtered by profile or category).",
    inputSchema: {
      type: "object",
      properties: {
        profile: { type: "string", description: "Skill profile slug (default: 'default')" },
        category: { type: "string" },
        limit: { type: "number" },
      },
    },
  },
  {
    name: "search_skills",
    description: "Search skills in 9Router Skills Hub by keyword across name, slug, description, tags, and category.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        profile: { type: "string" },
        limit: { type: "number" },
      },
      required: ["query"],
    },
  },
  {
    name: "read_skill",
    description: "Read SKILL.md or a bundled resource file from 9Router Skills Hub by skill slug.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string" },
        file: { type: "string", description: "Relative file path inside the skill folder (default: SKILL.md)" },
      },
      required: ["slug"],
    },
  },
  {
    name: "create_skill",
    description: "Create a new skill in 9Router Skills Hub. Fails if the slug already exists. Skill deletion is not available.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "Lowercase slug: letters, digits, hyphen, underscore" },
        content: { type: "string", description: "Full SKILL.md markdown with YAML frontmatter (name, description)" },
        category: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["slug", "content"],
    },
  },
  {
    name: "update_skill",
    description: "Update the SKILL.md content of an existing skill in 9Router Skills Hub. Cannot create or delete skills.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string" },
        content: { type: "string", description: "Full replacement SKILL.md markdown" },
      },
      required: ["slug", "content"],
    },
  },
  {
    name: "pick_skills",
    description: "Pick the most relevant skills from 9Router Skills Hub for a task, returning a short list with scores instead of the whole catalog.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Task or question to match skills against" },
        topK: { type: "number", description: "Maximum skills to return (default 3)" },
        profile: { type: "string", description: "Skill profile slug (default: 'default')" },
      },
      required: ["query"],
    },
  },
];

async function resolveAdapterSkills(profileSlug = "default") {
  const all = await listHubSkills({ enabledOnly: true });
  const slug = String(profileSlug || "default").trim().toLowerCase() || "default";
  const profile = await getSkillProfileBySlug(slug);
  if (!profile && slug !== "default") {
    throw new Error(`Unknown skill profile: ${slug}`);
  }
  return resolveProfileSkills(profile, all);
}

function clampSkillLimit(val, def = 50) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.min(Math.round(n), 200);
}

function summarizeSkill(s) {
  return {
    slug: s.slug,
    name: s.name,
    description: s.description,
    category: s.category,
    tags: s.tags,
    resources: s.resources,
  };
}

async function callSkillsTool(name, a = {}) {
  if (name === "list_skills") {
    const resolved = await resolveAdapterSkills(a.profile);
    const cat = typeof a.category === "string" && a.category.trim() ? a.category.trim().toLowerCase() : null;
    const filtered = cat ? resolved.filter((s) => String(s.category || "").toLowerCase() === cat) : resolved;
    return ok(filtered.slice(0, clampSkillLimit(a.limit)).map(summarizeSkill));
  }
  if (name === "search_skills") {
    const q = String(a.query || "").trim().toLowerCase();
    if (!q) return fail("query is required");
    const resolved = await resolveAdapterSkills(a.profile);
    const matches = resolved.filter((s) => {
      const hay = [s.slug, s.name, s.description, s.category, ...(s.tags || [])].join(" ").toLowerCase();
      return hay.includes(q);
    });
    return ok(matches.slice(0, clampSkillLimit(a.limit)).map(summarizeSkill));
  }
  if (name === "read_skill") {
    const slug = String(a.slug || "").trim().toLowerCase();
    if (!slug) return fail("slug is required");
    const skill = await getHubSkillBySlug(slug);
    if (!skill || !skill.enabled) return fail(`skill not found or disabled: ${slug}`);
    const file = typeof a.file === "string" && a.file.trim() ? a.file.trim() : "SKILL.md";
    const res = await readSkillResourceFile(skill.slug, file, { maxBytes: 32_768 });
    return ok({
      slug: skill.slug,
      name: skill.name,
      file: res.file,
      truncated: res.truncated,
      content: res.content,
    });
  }
  if (name === "create_skill") {
    const slug = normalizeSkillSlug(a.slug);
    validateSkillSlug(slug);
    const content = typeof a.content === "string" ? a.content : "";
    if (!content.trim() || content.length > 200_000) {
      return fail("content is required (max 200,000 chars)");
    }
    const existing = await getHubSkillBySlug(slug);
    if (existing) return fail(`skill already exists: ${slug} (use update_skill)`);
    const saved = await writeSkillContent(slug, content, {
      category: a.category,
      tags: Array.isArray(a.tags) ? a.tags : undefined,
      sourceType: "ai",
    });
    return ok(summarizeSkill(saved));
  }
  if (name === "update_skill") {
    const slug = String(a.slug || "").trim().toLowerCase();
    if (!slug) return fail("slug is required");
    const content = typeof a.content === "string" ? a.content : "";
    if (!content.trim() || content.length > 200_000) {
      return fail("content is required (max 200,000 chars)");
    }
    const existing = await getHubSkillBySlug(slug);
    if (!existing) return fail(`skill not found: ${slug} (use create_skill)`);
    const saved = await writeSkillContent(slug, content);
    return ok(summarizeSkill(saved));
  }
  if (name === "pick_skills") {
    const query = String(a.query || "").trim();
    if (!query) return fail("query is required");
    const topK = Math.min(Math.max(1, Math.round(Number(a.topK) || 3)), 10);
    const res = await pickSkillsEmbedding(query, { topK, profileSlug: a.profile || "default" });
    return ok({
      query,
      source: res.source,
      confidence: Number(res.confidence.toFixed(3)),
      skills: (res.names || []).map((n) => ({ name: n })),
    });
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
  "9router-skills": {
    id: "9router-skills",
    name: "9Router Skills",
    async listTools() {
      return SKILLS_TOOLS;
    },
    async callTool(name, args) {
      try {
        return await callSkillsTool(name, args);
      } catch (err) {
        return fail(err.message);
      }
    },
  },
  "9router-research": {
    id: "9router-research",
    name: "9Router Research (Feynman)",
    async listTools() {
      return RESEARCH_TOOLS;
    },
    async callTool(name, args, ctx) {
      return callResearchTool(name, args, ctx);
    },
  },
};

export function getBuiltinAdapter(builtinId) {
  return ADAPTERS[builtinId] || null;
}

export function listBuiltinAdapters() {
  return Object.values(ADAPTERS).map(({ id, name }) => ({ id, name }));
}
