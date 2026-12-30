---
name: alpha-research
description: Search, read, and query academic papers using 9Router research MCP tools (alpha_* and science_database_search) with open academic fallbacks.
license: MIT
tags: [feynman, research, papers, arxiv, alphaxiv]
---

# Alpha Research

Use the `9router-research` MCP tools first for academic paper discovery, reading, Q&A, code inspection, and annotations. If `9router-research` is disabled, fall back to `9router-web-search` / `9router-web-fetch` or native web retrieval.

## Primary Tools

| Tool | Purpose |
|------|---------|
| `alpha_search` | Search papers (`mode`: `semantic`, `keyword`, `agentic`, `all`). Automatically falls back to OpenAlex semantic search when unauthenticated. |
| `alpha_get_paper` | Fetch paper report or full text (`section` / `sections` filters supported) plus local annotation. Falls back to arXiv metadata lookup. |
| `alpha_ask_paper` | Ask a targeted question about an arXiv/alphaXiv paper (falls back to arXiv metadata + guidance when `ALPHAXIV_TOKEN` is unset). |
| `alpha_read_code` | Inspect a paper's GitHub repository (`githubUrl`, `path`), falling back to public GitHub Contents API. |
| `alpha_annotate_paper` / `alpha_list_annotations` | Save, clear, or list local persistent paper annotations. |
| `science_database_search` | Query `semanticscholar`, `openalex`, `arxiv`, `pubmed`, `europepmc`, `biorxiv`, `medrxiv`, or `crossref`. |

## Workflow

1. For discovery, call `alpha_search` or `science_database_search` (`semanticscholar` or `openalex`).
2. For known arXiv IDs, call `alpha_get_paper` or `science_database_search` (`source: "arxiv"`).
3. For DOI verification and retraction checks, query `science_database_search` on both `crossref` and `openalex`.
4. Always preserve returned DOIs, arXiv IDs, PMIDs/PMCIDs, OpenAlex IDs, and source URLs in your answer.
