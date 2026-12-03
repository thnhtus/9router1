// Parse and sanitize LLM-generated skill drafts before returning to UI.
import { extractJsonObject } from "@/lib/mcp/aiDraftParser.js";
import { normalizeSkillSlug, validateSkillSlug } from "@/lib/db/repos/skillsHubRepo.js";
import { scoreSkill } from "@/shared/utils/skillScore.js";
import { skillCategory } from "@/lib/piSkills.js";
import { parseSkillFrontmatter } from "./store.js";

export { extractJsonObject };

const MAX_CONTENT_CHARS = 50_000;

function ensureFrontmatter({ content, slug, description }) {
  const trimmed = String(content || "").trim();
  if (/^---\r?\n[\s\S]*?\r?\n---/.test(trimmed)) {
    return trimmed;
  }
  const safeDesc = String(description || "").replace(/"/g, '\\"').trim();
  return `---\nname: ${slug}\ndescription: "${safeDesc}"\n---\n\n${trimmed}`;
}

export function sanitizeAiSkillDraft(parsed) {
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Invalid skill draft payload");
  }

  const rawSlug = parsed.slug || parsed.name || "custom-skill";
  const slug = normalizeSkillSlug(rawSlug) || "custom-skill";
  validateSkillSlug(slug);

  let content = typeof parsed.content === "string" ? parsed.content.trim() : "";
  if (!content) {
    throw new Error("Model draft is missing SKILL.md content");
  }
  if (content.length > MAX_CONTENT_CHARS) {
    content = content.slice(0, MAX_CONTENT_CHARS);
  }

  const fmPre = parseSkillFrontmatter(content);
  const description = String(parsed.description || fmPre.description || "").trim();
  content = ensureFrontmatter({ content, slug, description });

  const fm = parseSkillFrontmatter(content);
  const finalDesc = fm.description || description;
  const { score, grade, signals } = scoreSkill({ raw: content, dirName: slug, resources: [] });
  const category = String(parsed.category || skillCategory(slug, finalDesc) || "Other").trim() || "Other";

  return {
    slug,
    name: String(parsed.name || fm.name || slug).trim(),
    description: finalDesc,
    category,
    tags: Array.isArray(parsed.tags) ? parsed.tags.map((t) => String(t).trim()).filter(Boolean) : fm.tags,
    content,
    autoScore: score,
    autoGrade: grade,
    signals,
  };
}
