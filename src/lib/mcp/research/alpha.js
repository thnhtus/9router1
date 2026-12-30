// Optional alphaXiv paper intelligence (Streamable HTTP MCP + public fast search)
// with graceful fallback to OpenAlex, arXiv, and public GitHub API, plus atomic
// local paper annotations stored under <DATA_DIR>/research-annotations.json.
// Adapted from Companion-Inc/feynman & Companion-Inc/alpha-hub (MIT License).

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { getDataDir } from "@/lib/dataDir.js";
import { fetchPublic } from "@/shared/utils/ssrfGuard.js";
import { extractPaperSections } from "./alphaSections.js";
import { scienceDatabaseSearch } from "./scienceDatabases.js";
import {
  cleanQuery,
  getResearchSecret,
  REQUEST_TIMEOUT_MS,
  SCIENCE_DB_USER_AGENT,
  withTimeout,
} from "./scienceDatabaseUtils.js";

const ALPHAXIV_MCP_URL = "https://api.alphaxiv.org/mcp/v1";
const ALPHAXIV_REST_SEARCH_URL = "https://api.alphaxiv.org/search/v2/paper/fast";
const MAX_ANNOTATION_CHARS = 16_000;
const ARXIV_ID_RE =
  /(?:^|arxiv\.org\/(?:abs|pdf)\/|alphaxiv\.org\/(?:abs|overview)\/)(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?)/i;

const alphaToken = (ctx) =>
  getResearchSecret("ALPHAXIV_TOKEN", ctx) ?? getResearchSecret("ALPHAXIV_API_KEY", ctx);

function annotationsFilePath() {
  return path.join(getDataDir(), "research-annotations.json");
}

function normalizePaperId(raw) {
  const trimmed = cleanQuery(raw, "Paper ID is required.");
  const m = ARXIV_ID_RE.exec(trimmed);
  return m?.[1] || trimmed;
}

function toPaperUrl(paper) {
  const trimmed = cleanQuery(paper, "Paper ID or URL is required.");
  const m = ARXIV_ID_RE.exec(trimmed);
  if (m?.[1]) return `https://arxiv.org/abs/${m[1]}`;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://www.alphaxiv.org/abs/${trimmed}`;
}

async function readAnnotationsMap() {
  const filePath = annotationsFilePath();
  try {
    const raw = await fsp.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    if (err?.code === "ENOENT") return {};
    return {};
  }
}

async function writeAnnotationsMap(map) {
  const filePath = annotationsFilePath();
  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `.research-annotations-${crypto.randomUUID()}.tmp`);
  await fsp.writeFile(tmpPath, JSON.stringify(map, null, 2) + "\n", "utf8");
  fs.renameSync(tmpPath, filePath);
}

export async function annotatePaper({ paper, note, clear = false } = {}) {
  const paperId = normalizePaperId(paper);
  const map = await readAnnotationsMap();
  if (clear) {
    const existed = Object.prototype.hasOwnProperty.call(map, paperId);
    delete map[paperId];
    await writeAnnotationsMap(map);
    return { paperId, cleared: existed };
  }
  const text = cleanQuery(note, "Annotation note is required unless clear=true.");
  if (text.length > MAX_ANNOTATION_CHARS) {
    throw new Error(`Annotation exceeds ${MAX_ANNOTATION_CHARS} character limit.`);
  }
  const now = new Date().toISOString();
  const prev = map[paperId];
  const record = {
    paperId,
    note: text,
    createdAt: prev?.createdAt || now,
    updatedAt: now,
  };
  map[paperId] = record;
  await writeAnnotationsMap(map);
  return record;
}

export async function listAnnotations() {
  const map = await readAnnotationsMap();
  const items = Object.values(map).sort((a, b) =>
    String(b?.updatedAt || "").localeCompare(String(a?.updatedAt || ""))
  );
  return { count: items.length, annotations: items };
}

async function callAlphaMcpTool(toolName, args, token) {
  const client = new Client({ name: "9router-research", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(ALPHAXIV_MCP_URL), {
    requestInit: {
      headers: { Authorization: `Bearer ${token}` },
    },
  });
  try {
    await client.connect(transport, { timeout: REQUEST_TIMEOUT_MS });
    const res = await client.callTool(
      { name: toolName, arguments: args },
      undefined,
      { timeout: REQUEST_TIMEOUT_MS }
    );
    if (res?.isError) {
      throw new Error(res.content?.[0]?.text || `alphaXiv tool ${toolName} returned an error`);
    }
    const text = res?.content?.[0]?.text;
    if (!text) return res?.content;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  } finally {
    await client.close().catch(() => {});
  }
}

async function searchRestFast(query, token) {
  const url = new URL(ALPHAXIV_REST_SEARCH_URL);
  url.searchParams.set("q", query);
  url.searchParams.set("includePrivate", "false");
  return withTimeout(REQUEST_TIMEOUT_MS, async (signal) => {
    const res = await fetch(url, {
      headers: {
        accept: "application/json",
        "user-agent": SCIENCE_DB_USER_AGENT,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      signal,
    });
    if (!res.ok) {
      throw new Error(`alphaXiv REST search failed (${res.status} ${res.statusText})`);
    }
    return res.json();
  });
}

async function withPaperFallback(run, fallback) {
  try {
    return await run();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    if (fallback) {
      try {
        const fb = await fallback.run();
        return {
          fallbackNote: `alphaXiv unavailable (${reason}); these results are from ${fallback.source}.`,
          ...(fb && typeof fb === "object" && !Array.isArray(fb) ? fb : { data: fb }),
        };
      } catch {
        /* preserve guidance error below */
      }
    }
    throw new Error(
      `${reason}\nalphaXiv did not answer this call. Use science_database_search (source "arxiv", "openalex", or "semanticscholar") instead.`
    );
  }
}

export async function alphaSearch({ query, mode = "semantic" } = {}, ctx = undefined) {
  const q = cleanQuery(query, "alpha_search requires a non-empty query.");
  const m = String(mode || "semantic").trim().toLowerCase();
  const token = alphaToken(ctx);
  return withPaperFallback(
    async () => {
      if (!token) {
        return {
          mode: "public-fast",
          results: await searchRestFast(q, undefined),
        };
      }
      if (m === "all") {
        const [broad, agentic] = await Promise.all([
          callAlphaMcpTool("discover_papers", { keywords: q.split(/\s+/), question: q, difficulty: 1 }, token),
          callAlphaMcpTool("discover_papers", { keywords: q.split(/\s+/), question: q, difficulty: 3 }, token),
        ]);
        return { semantic: broad, keyword: broad, agentic };
      }
      const difficulty = m === "agentic" ? 3 : 1;
      return await callAlphaMcpTool(
        "discover_papers",
        { keywords: q.split(/\s+/), question: q, difficulty },
        token
      );
    },
    {
      source: "OpenAlex semantic search",
      run: () => scienceDatabaseSearch({ source: "openalex", query: `semantic: ${q}`, limit: 10 }, ctx),
    }
  );
}

export async function alphaGetPaper(
  { paper, fullText = false, section, sections } = {},
  ctx = undefined
) {
  const target = cleanQuery(paper, "alpha_get_paper requires an arXiv ID or paper URL.");
  const token = alphaToken(ctx);
  const paperId = normalizePaperId(target);
  const annotations = await readAnnotationsMap();
  const localAnnotation = annotations[paperId];

  const payload = await withPaperFallback(
    async () => {
      if (!token) {
        throw new Error("ALPHAXIV_TOKEN is not configured");
      }
      const raw = await callAlphaMcpTool(
        "get_paper_content",
        { url: toPaperUrl(target), ...(fullText ? { fullText: true } : {}) },
        token
      );
      if (section || (Array.isArray(sections) && sections.length > 0)) {
        const extracted = extractPaperSections(raw, section, sections);
        return {
          paper: target,
          fullText: Boolean(fullText),
          extractedSections: extracted,
          ...(extracted.missing.length === 0 ? {} : { rawPreview: typeof raw === "string" ? raw.slice(0, 4000) : raw }),
        };
      }
      return typeof raw === "object" && raw !== null ? raw : { content: raw };
    },
    ARXIV_ID_RE.test(target) || /^\d{4}\.\d{4,5}(?:v\d+)?$/i.test(target)
      ? {
          source: "arXiv metadata lookup",
          run: () => scienceDatabaseSearch({ source: "arxiv", query: paperId }, ctx),
        }
      : undefined
  );

  return localAnnotation ? { ...payload, localAnnotation } : payload;
}

export async function alphaAskPaper({ paper, question } = {}, ctx = undefined) {
  const target = cleanQuery(paper, "alpha_ask_paper requires a paper ID or URL.");
  const q = cleanQuery(question, "alpha_ask_paper requires a question.");
  const token = alphaToken(ctx);
  const paperId = normalizePaperId(target);

  return withPaperFallback(
    async () => {
      if (!token) {
        throw new Error("ALPHAXIV_TOKEN is not configured");
      }
      return await callAlphaMcpTool(
        "answer_pdf_queries",
        { paper: toPaperUrl(target), queries: [q] },
        token
      );
    },
    ARXIV_ID_RE.test(target) || /^\d{4}\.\d{4,5}(?:v\d+)?$/i.test(target)
      ? {
          source: "arXiv abstract & metadata (configure ALPHAXIV_TOKEN or fetch PDF directly for full PDF Q&A)",
          run: () => scienceDatabaseSearch({ source: "arxiv", query: paperId }, ctx),
        }
      : undefined
  );
}

function parseGitHubRepoUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid GitHub repository URL: ${rawUrl}`);
  }
  if (parsed.hostname.toLowerCase() !== "github.com") {
    throw new Error(`Expected github.com URL, got ${parsed.hostname}`);
  }
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts.length < 2) {
    throw new Error(`GitHub URL must include owner and repo: ${rawUrl}`);
  }
  return {
    owner: parts[0],
    repo: parts[1].replace(/\.git$/i, ""),
  };
}

export async function alphaReadCode(
  { githubUrl, path: repoPath = "/" } = {},
  ctx = undefined,
  fetcher = fetchPublic
) {
  const rawUrl = cleanQuery(githubUrl, "alpha_read_code requires a GitHub repository URL.");
  const targetPath = String(repoPath || "/").trim() || "/";
  const token = alphaToken(ctx);

  return withPaperFallback(
    async () => {
      if (!token) {
        throw new Error("ALPHAXIV_TOKEN is not configured");
      }
      return await callAlphaMcpTool(
        "read_files_from_github_repository",
        { githubUrl: rawUrl, path: targetPath },
        token
      );
    },
    {
      source: "GitHub public Contents API",
      run: async () => {
        const { owner, repo } = parseGitHubRepoUrl(rawUrl);
        const rel = targetPath.replace(/^\/+/, "");
        const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents${rel ? `/${rel}` : ""}`;
        const res = await fetcher(apiUrl, {
          headers: {
            Accept: "application/vnd.github+json",
            "User-Agent": SCIENCE_DB_USER_AGENT,
          },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!res.ok) {
          throw new Error(`GitHub request failed (${res.status} ${res.statusText})`);
        }
        const data = await res.json();
        if (Array.isArray(data)) {
          return {
            repo: `${owner}/${repo}`,
            path: rel || "/",
            entries: data.slice(0, 100).map((e) => ({
              name: e.name,
              path: e.path,
              type: e.type,
              size: e.size,
            })),
          };
        }
        const content =
          data?.content && data?.encoding === "base64"
            ? Buffer.from(data.content, "base64").toString("utf8").slice(0, 40_000)
            : undefined;
        return {
          repo: `${owner}/${repo}`,
          path: data?.path || rel,
          size: data?.size,
          content,
          htmlUrl: data?.html_url,
        };
      },
    }
  );
}
