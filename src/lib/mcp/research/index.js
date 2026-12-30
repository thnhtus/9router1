// 9Router Research MCP Adapter (`9router-research`) — exposes Feynman's
// academic database search, Hugging Face artifact discovery, and alphaXiv/local
// annotation tools inside MCP Hub (MIT License, Companion-Inc/feynman).

import {
  annotatePaper,
  alphaAskPaper,
  alphaGetPaper,
  alphaReadCode,
  alphaSearch,
  listAnnotations,
} from "./alpha.js";
import { datasetInfo, hfSearch, listRepoFiles, readRepoFile } from "./huggingface.js";
import { SCIENCE_DATABASE_SOURCE_IDS, scienceDatabaseSearch } from "./scienceDatabases.js";
import { formatText, redactResearchError } from "./scienceDatabaseUtils.js";

const ok = (data) => ({
  content: [{ type: "text", text: formatText(data) }],
});

const fail = (err, ctx) => ({
  content: [{ type: "text", text: JSON.stringify({ error: redactResearchError(err, ctx) }) }],
  isError: true,
});

export const RESEARCH_TOOLS = [
  {
    name: "science_database_search",
    description:
      "Search read-only scholarly literature databases: Semantic Scholar, OpenAlex, arXiv ID lookup, PubMed, Europe PMC (metadata + open-access JATS full-text snippets), bioRxiv, medRxiv, and Crossref (DOI metadata + retraction notices).",
    inputSchema: {
      type: "object",
      properties: {
        source: {
          type: "string",
          enum: [...SCIENCE_DATABASE_SOURCE_IDS],
          description: "Scholarly database to query.",
        },
        query: {
          type: "string",
          description:
            "Search query, mode command (e.g. semantic:, openalex_search_works:, pmid:, convert:, fulltext:, arxiv_get_papers:), paper title, or DOI.",
        },
        limit: {
          type: "number",
          description: "Maximum records to return (default 5, max 20; up to 100 for arXiv ID lists).",
        },
        sort: {
          type: "string",
          enum: ["relevance", "pub_date"],
          description: "Sort order for PubMed or Semantic Scholar.",
        },
      },
      required: ["source", "query"],
    },
  },
  {
    name: "hf_search",
    description: "Search Hugging Face Hub models, datasets, or Spaces.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query." },
        repoType: {
          type: "string",
          enum: ["model", "dataset", "space"],
          description: "Repository type (default: model).",
        },
        limit: { type: "number", description: "Maximum results (default 10, max 50)." },
        sort: {
          type: "string",
          enum: ["downloads", "likes", "lastModified"],
          description: "Sort field.",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "hf_dataset_info",
    description:
      "Inspect Hugging Face dataset metadata, tags, card data, features, splits, and sibling files.",
    inputSchema: {
      type: "object",
      properties: {
        dataset: { type: "string", description: "Dataset repo id (e.g. HuggingFaceH4/ultrachat_200k)." },
      },
      required: ["dataset"],
    },
  },
  {
    name: "hf_repo_files",
    description: "List files in a Hugging Face model, dataset, or Space repository.",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "Hub repo id (e.g. openai-community/gpt2)." },
        repoType: {
          type: "string",
          enum: ["model", "dataset", "space"],
          description: "Repository type (default: dataset).",
        },
        revision: { type: "string", description: "Git revision (default: main)." },
        path: { type: "string", description: "Optional subdirectory path." },
        recursive: { type: "boolean", description: "List recursively (default: false)." },
        limit: { type: "number", description: "Maximum entries (default 200, max 1000)." },
      },
      required: ["repo"],
    },
  },
  {
    name: "hf_repo_read_file",
    description:
      "Read a small text file (README.md, config.json, script) from a Hugging Face repo. Strictly blocks binary checkpoints and archives.",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "Hub repo id." },
        repoType: {
          type: "string",
          enum: ["model", "dataset", "space"],
          description: "Repository type (default: dataset).",
        },
        path: { type: "string", description: "File path inside the repo." },
        revision: { type: "string", description: "Git revision (default: main)." },
        maxChars: { type: "number", description: "Maximum characters (default 20000, max 60000)." },
      },
      required: ["repo", "path"],
    },
  },
  {
    name: "alpha_search",
    description:
      "Search papers via alphaXiv (with automatic fallback to OpenAlex semantic search when unauthenticated or unavailable).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query." },
        mode: {
          type: "string",
          enum: ["semantic", "keyword", "both", "agentic", "all"],
          description: "Search mode (default: semantic).",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "alpha_get_paper",
    description:
      "Fetch a paper's alphaXiv report or full text plus any local annotation (falls back to arXiv metadata lookup when unauthenticated).",
    inputSchema: {
      type: "object",
      properties: {
        paper: { type: "string", description: "arXiv ID, arXiv URL, or alphaXiv URL." },
        fullText: { type: "boolean", description: "Return raw full text instead of AI report." },
        section: { type: "string", description: "Single section to extract (abstract, methodology, results, ...)." },
        sections: {
          type: "array",
          items: { type: "string" },
          description: "Multiple sections to extract.",
        },
      },
      required: ["paper"],
    },
  },
  {
    name: "alpha_ask_paper",
    description:
      "Ask a targeted question about an arXiv/alphaXiv paper (falls back to arXiv metadata + guidance when ALPHAXIV_TOKEN is unset).",
    inputSchema: {
      type: "object",
      properties: {
        paper: { type: "string", description: "arXiv ID or URL." },
        question: { type: "string", description: "Question about the paper." },
      },
      required: ["paper", "question"],
    },
  },
  {
    name: "alpha_read_code",
    description:
      "Read files or directory overview from a paper's GitHub repository (uses alphaXiv or public GitHub Contents API fallback).",
    inputSchema: {
      type: "object",
      properties: {
        githubUrl: { type: "string", description: "GitHub repository URL." },
        path: { type: "string", description: "File or directory path (default: '/')." },
      },
      required: ["githubUrl"],
    },
  },
  {
    name: "alpha_annotate_paper",
    description: "Save or clear a persistent local annotation for a paper.",
    inputSchema: {
      type: "object",
      properties: {
        paper: { type: "string", description: "Paper ID (arXiv ID, DOI, or URL)." },
        note: { type: "string", description: "Annotation text (required unless clear=true)." },
        clear: { type: "boolean", description: "Clear the existing annotation." },
      },
      required: ["paper"],
    },
  },
  {
    name: "alpha_list_annotations",
    description: "List all persistent local paper annotations.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
];

export async function callResearchTool(name, args = {}, ctx = undefined) {
  try {
    const a = args && typeof args === "object" && !Array.isArray(args) ? args : {};
    switch (name) {
      case "science_database_search":
        return ok(await scienceDatabaseSearch(a, ctx));
      case "hf_search":
        return ok(await hfSearch(a, ctx));
      case "hf_dataset_info":
        return ok(await datasetInfo(a.dataset, ctx));
      case "hf_repo_files":
        return ok(await listRepoFiles(a, ctx));
      case "hf_repo_read_file":
        return ok(await readRepoFile(a, ctx));
      case "alpha_search":
        return ok(await alphaSearch(a, ctx));
      case "alpha_get_paper":
        return ok(await alphaGetPaper(a, ctx));
      case "alpha_ask_paper":
        return ok(await alphaAskPaper(a, ctx));
      case "alpha_read_code":
        return ok(await alphaReadCode(a, ctx));
      case "alpha_annotate_paper":
        return ok(await annotatePaper(a));
      case "alpha_list_annotations":
        return ok(await listAnnotations());
      default:
        return fail(new Error(`unknown tool: ${name}`), ctx);
    }
  } catch (err) {
    return fail(err, ctx);
  }
}
