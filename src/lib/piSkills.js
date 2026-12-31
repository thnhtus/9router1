// Shared Pi-skill helpers used by the proxy (auto-inject) and the Jev router.
// One source of truth for scanning ~/.pi/agent/skills + friends and for building
// the injected prompt text.

import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";

const SKILL_ROOTS = [".pi/agent/skills", ".claude/skills", ".agents/skills"];
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---/;

const catalogCache = new Map(); // profileSlug -> { version, skills: [{ name, description, path, category }] }

// Coarse buckets for the dashboard (skills carry no category metadata, so this is
// prefix + keyword matching on the name, falling back to the description).
const CATEGORY_RULES = [
  [/^(turnstile|gateway-workers|cloudflare-one|basin|k2|agents-sdk|durable-objects)/, "CF Security & Data"],
  [/^(cf-cli|wrangler|cloudflare|cloudflare-email-service|sandbox|nextjs-on-cloudflare|workers)/, "CF Apps & SDK"],
  [/^(impeccable|design-taste|shadcn|vercel-brand|ui-overhaul|forma|antislop|humanizer|framer|colorize)/, "Design & UI"],
  [/^(founder-|clickup)/, "Business"],
  [/^(pre-qc|qc-test|web-perf)/, "QA & Perf"],
  [/^(graphify|last30days|use-tinyfish|document-to-ieee|find-skills|reach|alpha-research|autoresearch|deep-research|eli5|literature-review|ml-training-recipe|paper-code-audit|paper-writing|pdf-explore|preview|replication|research-review|session-log|session-search|source-comparison|docker)/, "Research & Docs"],
  [/^(ego-browser|browseros|playwright|reverse-engineer|rea-)/, "Browser & RE"],
  [/^(openrig|rigs|refocusing|council-mode|ponytail|pi-)/, "Agent workflow"],
];
const CATEGORY_KEYWORDS = [
  [/zero trust|\bsase\b|\bvpn\b|\bswgs\b|cloudflare one|\bwan\b|\brouting\b|dns|\bdpi\b|turnstile|\bbot\b/i, "CF Security & Data"],
  [/basin|\biceberg\b|\br2\b|\bstream\b|durable object|\bdo\b|k2|\bagent\b|sdk/i, "CF Security & Data"],
  [/cloudflare|\bwrangler\b|\bworker\b|\bhttp\b|\bapi\b|sandbox/i, "CF Apps & SDK"],
  [/core web vitals?|\blcp\b|\bfcp\b|\bcls\b|\binp\b|lighthouse|page (speed|perf)|loading performance/i, "QA & Perf"],
  [/\bqa\b|test ?case|regression|sprint review|accessibility audit/i, "QA & Perf"],
  [/\bdesign\b|\bui\b|typography|landing page|visual design/i, "Design & UI"],
  [/\bpdf\b|document|specification|\bsrs\b|\bbrd\b|\bprd\b/i, "Research & Docs"],
  [/\bbrowser\b|playwright|puppeteer|headless|chrome ?devtools/i, "Browser & RE"],
];

export function skillCategory(name = "", description = "") {
  const n = name.toLowerCase();
  for (const [re, cat] of CATEGORY_RULES) if (re.test(n)) return cat;
  for (const [re, cat] of CATEGORY_KEYWORDS) if (re.test(description)) return cat;
  return "Other";
}

// MCP server buckets, matched on the server name plus the target's host / command
// basename (not the full URL, so query ids can't trigger false hits). First match wins.
// ponytail: hand-kept table; add a rule when a new server lands in "Other".
const MCP_RULES = [
  [/\b(clickup|linear|asana|notion|trello|jira)\b/, "Project Mgmt"],
  [/\b(gitlab|github|bitbucket)\b/, "Code & Repo"],
  [/\b(supabase|postgres|mysql|sqlite|mongodb|redis|neon)\b/, "Data & DB"],
  [/\b(figma|figcraft|open-design|open design|framer|penpot|blender)\b/, "Design & 3D"],
  [/\b(cloudflare|vercel|netlify|aws|gcp|azure|fly)\b/, "Cloud & Deploy"],
  [/\b(postman|swagger|openapi)\b/, "API & SDK"],
  [/\b(firecrawl|tinyfish|exa|jina|reach|brave|tavily)\b/, "Web & Research"],
  [/\b(chrome-devtools|playwright|puppeteer|browser)\b/, "Browser"],
];

const mcpTargetId = (target = "") => {
  try {
    return new URL(target).hostname;
  } catch {
    return target.split(/\s+/).slice(0, 4).map((t) => t.split("/").pop()).join(" ");
  }
};

export function mcpCategory(name = "", target = "") {
  const id = `${name} ${mcpTargetId(target)}`.toLowerCase();
  for (const [re, cat] of MCP_RULES) if (re.test(id)) return cat;
  return "Other";
}

export function clearSkillCatalog() {
  catalogCache.clear();
}

async function loadHubCatalogSkills(profileSlug = "default") {
  try {
    const [{ listHubSkills }, { getSkillProfileBySlug, resolveProfileSkills }, { getSkillsStoreDir }] = await Promise.all([
      import("@/lib/db/repos/skillsHubRepo.js"),
      import("@/lib/db/repos/skillProfilesRepo.js"),
      import("@/lib/skillsHub/store.js"),
    ]);
    const allHubSkills = await listHubSkills();
    if (!Array.isArray(allHubSkills) || allHubSkills.length === 0) return null;

    const slug = String(profileSlug || "default").trim().toLowerCase() || "default";
    const profile = (await getSkillProfileBySlug(slug)) || (await getSkillProfileBySlug("default"));
    const resolved = resolveProfileSkills(profile, allHubSkills);
    const storeDir = getSkillsStoreDir();
    const mapped = resolved
      .map((s) => ({
        name: s.slug,
        description: String(s.description || "").slice(0, 200),
        path: path.join(storeDir, s.slug),
        category: s.category || skillCategory(s.slug, s.description || ""),
        source: "hub",
      }))
      .filter((s) => fsSync.existsSync(path.join(s.path, "SKILL.md")));

    return mapped.length > 0 ? mapped : null;
  } catch {
    // Fallback to legacy SKILL_ROOTS when DB isn't initialized (e.g. isolated unit tests)
    return null;
  }
}

export async function getSkillCatalog({ profileSlug = "default" } = {}) {
  const key = String(profileSlug || "default").trim().toLowerCase() || "default";
  if (catalogCache.has(key)) return catalogCache.get(key);

  let skills = await loadHubCatalogSkills(key);
  if (!skills) {
    skills = [];
    for (const rel of SKILL_ROOTS) {
      const root = path.join(/*turbopackIgnore: true*/ os.homedir(), rel);
      let entries = [];
      try {
        entries = await fs.readdir(/*turbopackIgnore: true*/ root);
      } catch {
        continue;
      }
      for (const name of entries.sort()) {
        if (name.startsWith(".")) continue; // hidden/backup dirs (e.g. .bak-skills-hub) are not skills
        const full = path.join(/* turbopackIgnore: true */ root, name);
        const st = await fs.stat(full).catch(() => null);
        if (!st?.isDirectory()) continue;
        let raw = "";
        try {
          raw = await fs.readFile(path.join(full, "SKILL.md"), "utf-8");
        } catch {
          continue; // no SKILL.md -> not a skill
        }
        skills.push({
          name,
          description: frontmatterDescription(raw).slice(0, 200),
          path: full,
          category: skillCategory(name, frontmatterDescription(raw)),
        });
      }
    }
  }
  const version = createHash("sha256")
    .update(key + "\n" + skills.map((s) => s.name + s.description + s.category).join("\n"))
    .digest("hex")
    .slice(0, 12);
  const entry = { version, skills };
  catalogCache.set(key, entry);
  return entry;
}

export function frontmatterDescription(raw) {
  const m = raw.match(FRONTMATTER_RE);
  const fm = m ? m[1] : "";
  const d = (fm.match(/^description:\s*(.*)$/m) || [])[1];
  if (!d) return "";
  return d.replace(/^["']|["']$/g, "").trim();
}

export async function loadSkillContent(name, maxBytes = 6000, { profileSlug = "default" } = {}) {
  const { skills } = await getSkillCatalog({ profileSlug });
  const s = skills.find((x) => x.name === name);
  if (!s) return null;
  let raw = "";
  try {
    raw = await fs.readFile(path.join(s.path, "SKILL.md"), "utf-8");
  } catch {
    return null;
  }
  return raw.length > maxBytes ? raw.slice(0, maxBytes) + "\n…[truncated]" : raw;
}

export function hasClientSkillCatalog(body) {
  const msgs = body?.messages || body?.input;
  if (!Array.isArray(msgs)) return false;
  for (const m of msgs) {
    const c = m?.content;
    const text = typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => p?.text || "").join(" ") : "";
    if (text && /<available_skills\b/i.test(text)) return true;
  }
  return false;
}

// Request -> selected skill prompt text
const skillPrompts = new WeakMap();
export function setSkillPrompt(request, text) {
  if (text) skillPrompts.set(request, text);
}
export function getSkillPrompt(request) {
  return skillPrompts.get(request);
}
export function hasSkillPrompt(request) {
  return skillPrompts.has(request);
}
export function deleteSkillPrompt(request) {
  skillPrompts.delete(request);
}

export async function buildSkillPrompt(names, { maxChars = 8000, profileSlug = "default" } = {}) {
  if (!names?.length) return "";
  const parts = [];
  let total = 0;
  for (const name of names) {
    const content = await loadSkillContent(name, 6000, { profileSlug });
    if (!content) continue;
    const block = `## ${name}\n\n${content}`;
    if (total + block.length > maxChars) break;
    parts.push(block);
    total += block.length;
  }
  if (!parts.length) return "";
  return `Relevant skills for this task:\n\n${parts.join("\n\n---\n\n")}`;
}

export async function pickSkillsEmbedding(query, { topK = 2, threshold = 0.3, profileSlug = "default" } = {}) {
  const { version, skills } = await getSkillCatalog({ profileSlug });
  if (!skills.length) return { names: [], confidence: 0, source: "embedding", catalogVersion: version };
  const { embedText } = await import("@/lib/memory/embed.js");
  const q = await embedText(query);
  if (!q) return { names: [], confidence: 0, source: "embedding", catalogVersion: version };
  const embeds = await Promise.all(skills.map((s) => embedText(`${s.name}: ${s.description}`)));
  const scored = skills
    .map((s, i) => ({ name: s.name, score: cos(q, embeds[i]) }))
    .sort((a, b) => b.score - a.score);
  const picked = scored.filter((x) => x.score >= threshold).slice(0, topK);
  return { names: picked.map((x) => x.name), confidence: picked[0]?.score || 0, source: "embedding", catalogVersion: version };
}

export async function pickSkillsLLM({ query, request, apiKey, topK = 2, profileSlug = "default" }) {
  const { version, skills } = await getSkillCatalog({ profileSlug });
  if (!skills.length) return { names: [], confidence: 0, source: "llm", catalogVersion: version };
  const catalogText = skills.map((s) => `- ${s.name}: ${s.description || "(no description)"}`).join("\n");
  const system = `You are a skill selector. Pick up to ${topK} most relevant skill names for the task. Reply ONLY with a JSON array of exact skill names, e.g. ["skill-a"]. No other text.\n\nCatalog:\n${catalogText}`;
  const origin = new URL(request.url).origin;
  let res;
  try {
    res = await fetch(`${origin}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        "x-9r-skill-pick": "1",
      },
      body: JSON.stringify({
        model: "auto",
        messages: [
          { role: "system", content: system },
          { role: "user", content: `Task: ${query}` },
        ],
        temperature: 0,
        max_tokens: 128,
      }),
    });
  } catch (e) {
    return { names: [], confidence: 0, source: "llm", catalogVersion: version, error: e?.message };
  }
  const data = await res.json().catch(() => ({}));
  const text = (data.choices?.[0]?.message?.content || "").trim();
  let names = [];
  try {
    names = JSON.parse(text);
  } catch {
    names = [];
  }
  const arr = Array.isArray(names) ? names : [];
  names = arr.filter((n) => skills.some((s) => s.name === n)).slice(0, topK);
  return { names, confidence: names.length ? 1 : 0, source: "llm", catalogVersion: version };
}

function cos(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}