# Quickstart Validation Guide: Feynman Research Tools MCP & Self-Contained Skills

**Feature**: `050-feynman-research-mcp-skills`  
**Live Instance**: `http://127.0.0.1:20128` (do NOT start a second server on another port)

---

## 1. Automated Verification (Unit & Contract Tests)

Run targeted Vitest suites from `tests/`:
```bash
cd tests && npx vitest run \
  unit/mcp-research-science-db.test.js \
  unit/mcp-research-huggingface.test.js \
  unit/mcp-research-alpha-fallback.test.js \
  unit/mcp-research-adapter.test.js \
  unit/skills-hub-feynman-pack.test.js
```
Verify existing Skills Hub & MCP Hub suites remain green and no new failures enter the baseline:
```bash
cd tests && npx vitest run unit/skills-hub-*.test.js unit/mcp-hub-*.test.js
npx eslint src/lib/mcp/ src/lib/skillsHub/ src/shared/constants/skills.js src/app/api/
```

---

## 2. Live Verification on Running Instance (`:20128`)

### Step A: Enable `9router-research` MCP Adapter
1. Open `http://127.0.0.1:20128/dashboard/mcp-hub` (or call `POST /api/mcp-hub/servers` / research adapter toggle endpoint).
2. Add or enable the built-in adapter `9router-research` (`transport: "builtin"`, `config: { builtinId: "9router-research" }`).
3. Confirm tool discovery lists `science_database_search`, `hf_search`, `hf_dataset_info`, `hf_repo_files`, `hf_repo_read_file`, `alpha_search`, `alpha_get_paper`, `alpha_ask_paper`, `alpha_read_code`, `alpha_annotate_paper`, `alpha_list_annotations`.

### Step B: Verify MCP Tool Execution & Fail-Open Guarantees
1. Call `science_database_search` with `{ "source": "arxiv", "query": "2106.09685" }` → expect LoRA paper metadata (`title`, `authors`, `arxivId`, `doi`, `url`).
2. Call `science_database_search` with `{ "source": "openalex", "query": "attention is all you need", "limit": 3 }` → expect 3 normalized records with OpenAlex IDs & citation counts.
3. Call `hf_repo_read_file` with `{ "repo": "openai-community/gpt2", "repoType": "model", "path": "model.safetensors" }` → expect structured `isError: true` blocking binary weights.
4. Call `alpha_search` without `ALPHAXIV_TOKEN` → expect OpenAlex fallback results accompanied by `fallbackNote` (no crash).

### Step C: Install & Inspect Feynman Research Skill Pack
1. Open `http://127.0.0.1:20128/dashboard/skills` → Import → Built-in Packs → select **Feynman Research Pack (16)** (or `POST /api/skills-hub/import` with `{ "mode": "builtin", "pack": "feynman-research" }`).
2. Confirm all 16 skills appear under category `Research & Docs` in `~/.agents/skills/<slug>/` with valid frontmatter and zero `"do not try to read a relative prompt-template path"` stubs.
3. Sync to a test harness (or query `read_skill` via `9router-skills`) and verify `deep-research` contains complete workflow + provenance steps referencing `science_database_search`.
