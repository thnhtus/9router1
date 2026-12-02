// LLM-assisted MCP server configuration generator backed by 9Router's own /v1/chat/completions.
// Strictly read-only: generates sanitized draft configs for user review before saving.
// Protected by dashboardGuard LOCAL_ONLY_PATHS + PROTECTED_API_PATHS (/api/mcp-hub/*).

import { NextResponse } from "next/server";
import { resolveCliApiKey } from "@/app/api/cli-tools/resolveApiKey.js";
import { listMcpServers } from "@/lib/db/repos/mcpServersRepo.js";
import { extractJsonObject, sanitizeAiMcpDrafts } from "@/lib/mcp/aiDraftParser.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_PROMPT_CHARS = 16000;

const SYSTEM_PROMPT = `You convert user requests, MCP documentation, README snippets, CLI commands, or JSON/TOML configs into 9Router MCP Hub server definitions.

Return ONLY a single valid JSON object (no markdown prose outside JSON) matching this schema:
{
  "servers": [
    {
      "slug": "lowercase-hyphen-id",
      "name": "Human Readable Name",
      "transport": "stdio" | "http" | "sse",
      "config": {
        // For stdio:
        "command": "npx",
        "args": ["-y", "@modelcontextprotocol/server-example"],
        "cwd": "/optional/dir"
        // OR for http / sse:
        // "url": "https://example.com/mcp",
        // "allowLocalNetwork": false
      },
      "requiredSecrets": [
        { "bucket": "env" | "headers", "key": "API_KEY_NAME", "value": "", "hint": "Where to get this key" }
      ],
      "options": {
        "idleTimeoutSec": 600,
        "callTimeoutMs": 60000,
        "smartFilterOutput": true
      },
      "requiresOAuth": false,
      "notes": "Short 1-sentence note about prerequisites or usage"
    }
  ],
  "warnings": ["Optional warnings if OAuth, external app, or missing arguments apply"]
}

Rules:
- Never use shell wrappers like "sh -c" or "bash -c" in stdio; put the executable in "command" and split arguments into "args".
- For stdio servers, prefer "idleTimeoutSec": 600 so idle processes stop automatically. For http/sse, use 0.
- Put any API keys, tokens, Authorization headers, or secret env vars into "requiredSecrets" (NOT inside config). If the user pasted a real key value, preserve it in "value"; if it is a placeholder like YOUR_API_KEY or \${ENV_VAR}, leave "value": "" and explain in "hint".
- If a remote server requires interactive browser OAuth (e.g. ClickUp, Notion, Linear, Vercel OAuth), set "requiresOAuth": true and add a warning that Phase 1 Hub supports static API keys/headers (not interactive OAuth yet).
- Do NOT invent fake URLs or packages when the user asks for something completely ambiguous; instead explain clearly in "warnings".`;

function getLoopbackBaseUrl(request) {
  // Always target local 9Router loopback port directly (never trust spoofable Host headers)
  const reqUrl = new URL(request.url);
  const port = process.env.PORT || reqUrl.port || "20128";
  return `http://127.0.0.1:${port}`;
}

async function call9routerLlm({ baseUrl, apiKey, model, userPrompt, maxTokens = 1600 }) {
  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const res = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userPrompt },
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
  if (content) return { content, usedModel: data?.model || model };

  const reasoning = String(msg.reasoning_content || "").trim();
  if (reasoning) {
    throw new Error("Model spent token budget on reasoning without final JSON output");
  }
  throw new Error("Model returned an empty response");
}

async function callWithRetry(params) {
  try {
    return await call9routerLlm(params);
  } catch (err) {
    if (!/reasoning|empty response/i.test(err.message)) throw err;
    return await call9routerLlm({ ...params, maxTokens: (params.maxTokens || 1600) * 2 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
    const model = typeof body?.model === "string" && body.model.trim() ? body.model.trim() : "auto";

    if (!prompt) {
      return NextResponse.json({ error: "Please describe an MCP server or paste its install snippet/docs." }, { status: 400 });
    }
    if (prompt.length > MAX_PROMPT_CHARS) {
      return NextResponse.json({ error: `Input too long (max ${MAX_PROMPT_CHARS} chars).` }, { status: 400 });
    }

    const [apiKey, existingServers] = await Promise.all([
      resolveCliApiKey(null),
      listMcpServers(),
    ]);

    const existingSlugs = existingServers.map((s) => s.slug);
    const contextPrompt = existingSlugs.length > 0
      ? `Existing MCP slugs already in Hub (avoid collisions): ${existingSlugs.join(", ")}\n\nUser input:\n${prompt}`
      : `User input:\n${prompt}`;

    const baseUrl = getLoopbackBaseUrl(request);
    const { content, usedModel } = await callWithRetry({
      baseUrl,
      apiKey,
      model,
      userPrompt: contextPrompt,
    });

    const parsed = extractJsonObject(content);
    const { servers, warnings } = sanitizeAiMcpDrafts(parsed, existingSlugs);

    if (servers.length === 0 && warnings.length === 0) {
      return NextResponse.json(
        { error: "The LLM could not extract a valid MCP server configuration from your input. Try pasting the install command or URL." },
        { status: 422 }
      );
    }

    return NextResponse.json({
      model: usedModel,
      servers,
      warnings,
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
