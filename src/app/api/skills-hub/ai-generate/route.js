// LLM-assisted skill creation, description suggestion, and routing test via local 9Router.
import { NextResponse } from "next/server";
import { resolveCliApiKey } from "@/app/api/cli-tools/resolveApiKey.js";
import { listHubSkills } from "@/lib/db/repos/skillsHubRepo.js";
import { getSkillProfileBySlug, resolveProfileSkills } from "@/lib/db/repos/skillProfilesRepo.js";
import { extractJsonObject, sanitizeAiSkillDraft } from "@/lib/skillsHub/aiDraftParser.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_PROMPT_CHARS = 16_000;

function getLoopbackBaseUrl(request) {
  const reqUrl = new URL(request.url);
  const port = process.env.PORT || reqUrl.port || "20128";
  return `http://127.0.0.1:${port}`;
}

async function call9routerLlm({ baseUrl, apiKey, model, system, prompt, maxTokens = 2000 }) {
  const headers = { "Content-Type": "application/json", "x-9r-skill-pick": "1" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const res = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: model || "auto",
      messages: [
        { role: "system", content: system },
        { role: "user", content: prompt },
      ],
      temperature: 0,
      max_tokens: maxTokens,
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || data?.error || `HTTP ${res.status}`;
    throw new Error(`9Router LLM error: ${msg}`);
  }

  const msg = data?.choices?.[0]?.message || {};
  const content = String(msg.content || "").trim();
  if (content) return { content, usedModel: data?.model || model || "auto" };

  const reasoning = String(msg.reasoning_content || "").trim();
  if (reasoning) {
    throw new Error("Model spent token budget on reasoning without final answer");
  }
  throw new Error("Model returned an empty response");
}

async function callWithRetry(params) {
  try {
    return await call9routerLlm(params);
  } catch (err) {
    if (!/reasoning|empty response/i.test(err.message)) throw err;
    return await call9routerLlm({ ...params, maxTokens: (params.maxTokens || 2000) * 2 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const action = body?.action || "create";
    const model = typeof body?.model === "string" && body.model.trim() ? body.model.trim() : "auto";
    const baseUrl = getLoopbackBaseUrl(request);
    const apiKey = await resolveCliApiKey(null);

    if (action === "create") {
      const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
      if (!prompt) {
        return NextResponse.json({ error: "Please describe the skill you want to create." }, { status: 400 });
      }
      if (prompt.length > MAX_PROMPT_CHARS) {
        return NextResponse.json({ error: `Prompt too long (max ${MAX_PROMPT_CHARS} chars).` }, { status: 400 });
      }

      const system = `You author high-grade AI agent skills (SKILL.md format).
Return ONLY a single valid JSON object (no prose outside JSON):
{
  "slug": "lowercase-hyphen-slug",
  "name": "Human Readable Title",
  "description": "Use when ... (120-220 chars clear trigger description)",
  "category": "One of: CF Security & Data, CF Apps & SDK, Design & UI, Business, QA & Perf, Research & Docs, Browser & RE, Agent workflow, Other",
  "tags": ["tag1", "tag2"],
  "content": "---\\nname: lowercase-hyphen-slug\\ndescription: \\"Use when ...\\"\\n---\\n\\n# Title\\n\\n## When to Use\\n...\\n\\n## Workflow\\n...\\n\\n## Examples\\n\`\`\`sh\\n...\\n\`\`\`\\n\\n## Guardrails\\n..."
}`;

      const { content, usedModel } = await callWithRetry({ baseUrl, apiKey, model, system, prompt });
      const parsed = extractJsonObject(content);
      const draft = sanitizeAiSkillDraft(parsed);
      return NextResponse.json({ draft, usedModel });
    }

    if (action === "suggest-description") {
      const contentText = typeof body?.content === "string" ? body.content.slice(0, MAX_PROMPT_CHARS) : "";
      const currentDesc = typeof body?.currentDescription === "string" ? body.currentDescription : "";
      const slug = typeof body?.slug === "string" ? body.slug : "skill";

      const system = `You write concise, high-trigger SKILL.md frontmatter descriptions (100-200 chars, starting with "Use when...").
Return ONLY a JSON object: { "suggestions": ["option 1", "option 2", "option 3"] }`;
      const prompt = `Skill: ${slug}\nCurrent description: ${currentDesc || "(none)"}\n\nSKILL.md:\n${contentText}`;

      const { content, usedModel } = await callWithRetry({ baseUrl, apiKey, model, system, prompt, maxTokens: 600 });
      const parsed = extractJsonObject(content);
      const suggestions = Array.isArray(parsed?.suggestions)
        ? parsed.suggestions.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 5)
        : [];
      return NextResponse.json({ suggestions, usedModel });
    }

    if (action === "test-route") {
      const query = typeof body?.query === "string" ? body.query.trim() : "";
      if (!query) {
        return NextResponse.json({ error: "Query is required for routing test." }, { status: 400 });
      }
      if (query.length > MAX_PROMPT_CHARS) {
        return NextResponse.json({ error: `Query too long (max ${MAX_PROMPT_CHARS} chars).` }, { status: 400 });
      }

      const profileSlug = typeof body?.profileSlug === "string" && body.profileSlug.trim()
        ? body.profileSlug.trim().toLowerCase()
        : "default";
      const [allSkills, profile] = await Promise.all([
        listHubSkills({ enabledOnly: true }),
        getSkillProfileBySlug(profileSlug),
      ]);
      const active = resolveProfileSkills(profile, allSkills);
      if (!active.length) {
        return NextResponse.json({ picked: [], reason: "No enabled skills in selected profile" });
      }

      const catalogText = active.map((s) => `- ${s.slug}: ${s.description || "(no description)"}`).join("\n");
      const system = `You are a skill selector. Pick up to 3 relevant skill slugs for the task. Return ONLY JSON: { "picked": ["slug-a"], "reason": "short reason" }\n\nCatalog:\n${catalogText}`;
      const { content, usedModel } = await callWithRetry({
        baseUrl,
        apiKey,
        model,
        system,
        prompt: `Task: ${query}`,
        maxTokens: 400,
      });
      const parsed = extractJsonObject(content);
      const allowed = new Set(active.map((s) => s.slug));
      const picked = Array.isArray(parsed?.picked) ? parsed.picked.filter((p) => allowed.has(p)) : [];
      return NextResponse.json({ picked, reason: parsed?.reason || "", usedModel });
    }

    return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
  } catch (err) {
    const status = /empty|JSON|Invalid|too long|required/i.test(err.message) ? 400 : 500;
    return NextResponse.json({ error: err.message }, { status });
  }
}
