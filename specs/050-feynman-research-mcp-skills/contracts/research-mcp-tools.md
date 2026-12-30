# Contract: `9router-research` Built-in MCP Adapter Tools

**Adapter ID**: `9router-research`  
**Display Name**: `9Router Research (Feynman)`  
**Transport**: `builtin` (via `src/lib/mcp/builtinAdapters.js`)

All tools return standard MCP `CallToolResult`:
- Success: `{ content: [{ type: "text", text: JSON.stringify(payload) }] }`
- Error: `{ content: [{ type: "text", text: JSON.stringify({ error: message }) }], isError: true }`

Secrets (`OPENALEX_API_KEY`, `SEMANTIC_SCHOLAR_API_KEY`, `NCBI_API_KEY`, `HF_TOKEN`, `HUGGINGFACE_HUB_TOKEN`, `ALPHAXIV_TOKEN`) are read from `ctx.secrets.env` with `process.env` fallback and MUST be redacted from all error strings before returning.

---

## 1. `science_database_search`
Search scholarly databases and preprint servers.

**Input Schema**:
```json
{
  "type": "object",
  "properties": {
    "source": {
      "type": "string",
      "enum": ["arxiv", "biorxiv", "crossref", "europepmc", "medrxiv", "openalex", "pubmed", "semanticscholar"]
    },
    "query": { "type": "string", "minLength": 1 },
    "limit": { "type": "number", "minimum": 1, "maximum": 100 },
    "sort": { "type": "string", "enum": ["relevance", "pub_date"] }
  },
  "required": ["source", "query"]
}
```

**Behavior Guarantees**:
- Normalizes DOIs (strips `doi:`, `https://doi.org/`, percent-encoding, trailing punctuation) and arXiv IDs.
- Enforces per-source request pacing (`arxiv`: ≥ 3s gap; `crossref`: 400ms polite / 1200ms anonymous; `pubmed`: 100ms keyed / 340ms anonymous) and `15s` request timeout.
- Retries HTTP `429` only up to bounded ceiling (≤ 10s wait); never hangs indefinitely.
- Returns `{ source, query, mode, total, returned, results: ScientificPaperRecord[], provenance: { endpoint, usedApiKey } }`.

---

## 2. `hf_search`
Search Hugging Face models, datasets, or Spaces.

**Input Schema**:
```json
{
  "type": "object",
  "properties": {
    "query": { "type": "string", "minLength": 1 },
    "repoType": { "type": "string", "enum": ["model", "dataset", "space"], "default": "model" },
    "limit": { "type": "number", "minimum": 1, "maximum": 50, "default": 10 },
    "sort": { "type": "string", "enum": ["downloads", "likes", "lastModified"] }
  },
  "required": ["query"]
}
```

## 3. `hf_dataset_info`
Inspect Hugging Face dataset metadata, tags, features, splits, and sibling files.

**Input Schema**:
```json
{
  "type": "object",
  "properties": {
    "dataset": { "type": "string", "minLength": 1 }
  },
  "required": ["dataset"]
}
```

## 4. `hf_repo_files`
List files in a Hugging Face model, dataset, or Space repository.

**Input Schema**:
```json
{
  "type": "object",
  "properties": {
    "repo": { "type": "string", "minLength": 1 },
    "repoType": { "type": "string", "enum": ["model", "dataset", "space"], "default": "dataset" },
    "revision": { "type": "string", "default": "main" },
    "path": { "type": "string" },
    "recursive": { "type": "boolean", "default": false },
    "limit": { "type": "number", "minimum": 1, "maximum": 1000, "default": 200 }
  },
  "required": ["repo"]
}
```

## 5. `hf_repo_read_file`
Read small text files (`README.md`, `config.json`, scripts, dataset cards) from Hugging Face.

**Input Schema**:
```json
{
  "type": "object",
  "properties": {
    "repo": { "type": "string", "minLength": 1 },
    "repoType": { "type": "string", "enum": ["model", "dataset", "space"], "default": "dataset" },
    "path": { "type": "string", "minLength": 1 },
    "revision": { "type": "string", "default": "main" },
    "maxChars": { "type": "number", "minimum": 100, "maximum": 60000, "default": 20000 }
  },
  "required": ["repo", "path"]
}
```

**Security / Size Guard**:
- MUST immediately reject binary/checkpoint/archive extensions (`.7z`, `.bin`, `.ckpt`, `.gguf`, `.h5`, `.joblib`, `.onnx`, `.ot`, `.parquet`, `.pt`, `.pth`, `.safetensors`, `.tar`, `.tgz`, `.zip`) with `isError: true`.

---

## 6. Optional alphaXiv Tools (With Graceful Fallback)

- `alpha_search` (`{ query, mode?: "semantic"|"keyword"|"both"|"agentic"|"all" }`) → uses alphaXiv when `ALPHAXIV_TOKEN` is valid; automatically falls back to OpenAlex semantic search with `fallbackNote`.
- `alpha_get_paper` (`{ paper, fullText?: boolean, section?: string, sections?: string[] }`) → uses alphaXiv when configured; falls back to arXiv lookup (`science_database_search`) with `fallbackNote`.
- `alpha_ask_paper` (`{ paper, question }`) → uses alphaXiv when configured; falls back to arXiv metadata + guidance when unavailable.
- `alpha_read_code` (`{ githubUrl, path?: string }`) → reads paper repository files via alphaXiv or public GitHub API (`fetchPublic`).
- `alpha_annotate_paper` (`{ paper, note?, clear?: boolean }`) & `alpha_list_annotations` (`{}`) → persists local paper annotations under `<DATA_DIR>/research-annotations.json` without requiring external login.
