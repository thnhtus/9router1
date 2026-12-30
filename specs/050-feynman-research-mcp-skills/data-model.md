# Data Model: Feynman Research Tools MCP & Self-Contained Skills

**Feature**: `050-feynman-research-mcp-skills`  
**Date**: 2026-12-30

## 1. Existing Entities Reused (No DB Schema Migration Required)

### 1.1 `mcpServers` & `mcpServerSecrets` (SQLite `src/lib/db/schema.js`)
Represents the `9router-research` adapter instance in MCP Hub.
- `slug`: `"research"` (or `"feynman-research"` if `"research"` is taken)
- `name`: `"9Router Research (Feynman)"`
- `transport`: `"builtin"`
- `enabled`: `boolean` (default opt-in `false` until enabled; `true` once toggled on)
- `config`: `{ builtinId: "9router-research" }`
- `options`: `{ autoStart: true, smartFilterOutput: false, callTimeoutMs: 30000 }`
- `secrets.env` (optional encrypted/redacted key-value map):
  - `OPENALEX_API_KEY` — raises OpenAlex polite pool limits
  - `SEMANTIC_SCHOLAR_API_KEY` — avoids Semantic Scholar anonymous rate limits
  - `NCBI_API_KEY` — raises PubMed/NCBI E-utilities limit (3 → 10 req/s)
  - `HF_TOKEN` / `HUGGINGFACE_HUB_TOKEN` — accesses gated/private Hugging Face metadata
  - `ALPHAXIV_TOKEN` — enables authenticated alphaXiv queries

### 1.2 `skillsHub` & `skillProfiles` (SQLite `src/lib/db/schema.js` + `~/.agents/skills/<slug>/`)
Stores the 16 adapted Feynman skills using the canonical Skills Hub schema:
- `slug`: lowercase kebab-case matching upstream (`alpha-research`, `autoresearch`, `deep-research`, `docker`, `eli5`, `literature-review`, `ml-training-recipe`, `paper-code-audit`, `paper-writing`, `pdf-explore`, `preview`, `replication`, `research-review`, `session-log`, `session-search`, `source-comparison`)
- `sourceType`: `"builtin"`
- `sourceRef`: `"feynman-research:<slug>"` (or `<slug>`)
- `category`: `"Research & Docs"`
- `tags`: `["feynman", "research", ...]`
- `resources`: optional relative paths under `references/` or `LICENSE.upstream`

---

## 2. In-Memory / Returned Tool Entities

### 2.1 `ScienceDatabaseQuery`
Input payload for `science_database_search`:
- `source`: `"arxiv" | "biorxiv" | "crossref" | "europepmc" | "medrxiv" | "openalex" | "pubmed" | "semanticscholar"` (required)
- `query`: non-empty string (trimmed; supports mode prefixes like `semantic:`, `openalex_search_works:`, `pmid:`, `convert:`, `fulltext:`, `arxiv_get_papers:`)
- `limit`: integer in `[1, 25]` (default `10`; `arxiv` exact ID lookup supports up to `100`)
- `sort`: `"relevance" | "pub_date"` (optional; ignored for unsupported sources)

### 2.2 `ScientificPaperRecord`
Normalized output item returned inside `science_database_search` results:
- `title`: string | undefined
- `authors`: string[] | undefined
- `year`: number | undefined
- `publishedDate`: string (YYYY-MM-DD or YYYY) | undefined
- `venue`: string | undefined
- `doi`: string | undefined
- `url`: string | undefined
- `pdfUrl`: string | undefined
- `arxivId`: string | undefined
- `pmid`: string | undefined
- `pmcid`: string | undefined
- `semanticScholarId`: string | undefined
- `openAlexId`: string | undefined
- `citationCount`: number | undefined
- `referenceCount`: number | undefined
- `isOpenAccess`: boolean | undefined
- `abstract`: string (bounded/truncated) | undefined
- `sections`: array of `{ heading: string, text: string }` (for Europe PMC full-text queries, bounded) | undefined
- `retractionNotices`: array of `{ type: string, doi?: string, date?: string, sources: string[] }` (Crossref) | undefined
- `source`: string (endpoint provenance)

### 2.3 `HuggingFaceArtifactRecord` & `HuggingFaceRepoFile`
Returned by `hf_search`, `hf_dataset_info`, `hf_repo_files`, `hf_repo_read_file`:
- `repo`: string (`owner/name`)
- `repoType`: `"model" | "dataset" | "space"`
- `revision`: string (default `"main"`)
- `downloads` / `likes` / `tags` / `cardData` / `features` / `splits` (when present)
- `files`: array of `{ path, type, size }` (capped at `limit`, default 200, max 1000)
- `fileRead`: `{ path, contentType, sizeChars, truncated, content, url }` (binary extensions strictly rejected)

### 2.4 `PaperAnnotationRecord` (Local File Store under `DATA_DIR`)
Persisted at `<DATA_DIR>/research-annotations.json` (keyed by normalized paper ID, e.g. `2106.09685` or DOI):
- `paperId`: string (normalized arXiv ID, URL, or DOI)
- `note`: string (non-empty text, max 16,000 chars)
- `createdAt`: ISO-8601 timestamp
- `updatedAt`: ISO-8601 timestamp

**Validation & State Rules**:
- Empty `paperId` or empty `note` (when `clear !== true`) MUST fail validation.
- Writes use atomic temp-file + rename under `DATA_DIR` (`src/lib/dataDir.js`), never writing into repo code paths.

---

## 3. Built-in Skill Pack Registry Metadata

Extended registry metadata in `src/shared/constants/skills.js`:
- `SKILL_PACKS`:
  - `"core"` → existing `SKILLS` (8 core 9Router API skills)
  - `"feynman-research"` → `FEYNMAN_RESEARCH_SKILLS` (16 adapted Feynman skills)
- Each entry in `FEYNMAN_RESEARCH_SKILLS`:
  - `id`: skill slug (e.g., `"deep-research"`)
  - `name`: human-readable title
  - `description`: concise trigger description (≤ 200 chars)
  - `pack`: `"feynman-research"`
  - `sourceDir`: `"skills/feynman/<slug>"`
  - `upstreamSource`: `"Companion-Inc/feynman"`
  - `upstreamLicense`: `"MIT"`
