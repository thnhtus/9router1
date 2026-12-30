# Phase 0 Research: Feynman Research Tools MCP & Self-Contained Skills

**Feature**: `050-feynman-research-mcp-skills`  
**Date**: 2026-12-30  
**Spec**: [spec.md](./spec.md)

## 1. Upstream Feynman Architecture & Porting Strategy

### Decision
Port Feynman's standalone research modules (`extensions/research-tools/*`) into 9Router as an opt-in built-in MCP adapter (`9router-research`) in `src/lib/mcp/builtinAdapters.js`, and bundle the 16 adapted research skills as an optional Skills Hub pack under `skills/feynman/` (or `skills/research-*` pack registry) with `prompts/*.md` and `.feynman/agents/*.md` workflow guidance merged directly into each skill.

### Rationale
- **Zero nested agent loops**: Wrapping `feynman` CLI via `stdio` spawns a second Pi agent runtime, duplicates LLM API calls, risks MCP tool timeouts on multi-minute `/deepresearch` runs, and requires external Node/Pi setup (`node >= 22.22`, `~/.feynman/agent/auth.json`). Porting the pure HTTP/API tools directly into `9router-research` lets every client connected to 9Router's MCP Hub use its own active model.
- **Native MCP Hub integration**: `9router-memory` and `9router-skills` already use the `ADAPTERS` registry in `src/lib/mcp/builtinAdapters.js` and `UpstreamMcpClient` (`transport: "builtin"`), avoiding child-process management, `MAX_STDIO_PROCS` slot usage, and stdio startup latency.
- **Self-contained Skills Hub compatibility**: In upstream `Companion-Inc/feynman`, 10 of 16 skills (`deep-research`, `literature-review`, `paper-writing`, `source-comparison`, `ml-training-recipe`, `paper-code-audit`, `replication`, `research-review`, `session-log`, `autoresearch`) are thin wrappers delegating to `/deepresearch`, `/lit`, `/draft`, etc. in `prompts/*.md` and 4 agents in `.feynman/agents/*.md`. Merging each prompt + agent role specification directly into the skill package (`SKILL.md` + optional `references/`) makes them immediately usable in Claude Code, Codex, Cursor, Hermes, AGY, and Pi without Feynman's CLI.

### Alternatives Considered
1. **Wrap `feynman` CLI over `stdio` MCP (`feynman -p --mode json`)**: Rejected for primary integration because it duplicates agent loops, incurs double LLM billing, and times out under long multi-agent runs. Can remain a separate user-configured external MCP server if desired later.
2. **Import raw `Companion-Inc/feynman/skills/*` directly via URL**: Rejected because 10/16 upstream skills have incomplete instructions without `prompts/*.md` and `.feynman/agents/*.md`, and `alpha-research` / `eli5` / `session-search` instruct agents to run `feynman alpha ...` or grep `~/.feynman/sessions/`.

---

## 2. Passing Per-Server Secrets & Env Config to Built-in MCP Adapters

### Decision
Extend `UpstreamMcpClient.callTool()` in `src/lib/mcp/upstreamClient.js` to pass an optional third context argument `{ secrets: this.server.secrets, config: this.server.config, serverId: this.server.id }` to `this.builtin.callTool(name, args, ctx)`. Inside `9router-research`, resolve optional API keys in order: `ctx?.secrets?.env?.[KEY]` → `process.env[KEY]`.

### Rationale
- Currently `src/lib/mcp/upstreamClient.js:295` calls `this.builtin.callTool(name, args)` without passing `this.server.secrets`. Existing adapters (`9router-memory`, `9router-skills`) ignore the 3rd argument, so this change is 100% backward-compatible.
- Storing optional keys (`OPENALEX_API_KEY`, `SEMANTIC_SCHOLAR_API_KEY`, `NCBI_API_KEY`, `HF_TOKEN` / `HUGGINGFACE_HUB_TOKEN`, `ALPHAXIV_TOKEN`) in the MCP Hub server's encrypted/redacted `secrets.env` automatically leverages `redactSecretsInText()` and `redactToolResult()` in `src/lib/mcp/secretStore.js` and `hubManager.js`.

### Alternatives Considered
1. **Process-level environment variables only**: Rejected because dashboard users configure MCP server credentials through MCP Hub Server Modal (`secrets.env`), and Constitution Principle IV favors config-driven management without editing `.env` files.

---

## 3. XML Parsing for arXiv, PubMed & Europe PMC Full-Text JATS

### Decision
Add `fast-xml-parser` (MIT license, pure JavaScript, zero native bindings) as a dependency in root `package.json`, and port Feynman's `jats-text.ts`, `science-database-arxiv.ts`, and `science-database-pubmed-parsers.ts` to ESM JS under `src/lib/mcp/research/`.

### Rationale
- arXiv Atom feeds (`export.arxiv.org/api/query`) and PubMed/Europe PMC E-utilities/REST endpoints return nested XML and JATS XML (`<sec>`, `<p>`, `<italic>`, `<sub>`, `<sup>`, `<xref>`).
- Preserving inline scientific notation and paragraph boundaries (`parseOrderedJats` with `preserveOrder: true, trimValues: false, parseTagValue: false`) is a core accuracy requirement (US1 Scenario 2) and cannot be done safely with regex.
- `fast-xml-parser` is pure JS (satisfies Constitution Principle IV's zero-native-toolchain constraint) and matches Feynman's tested parser behavior (`fast-xml-parser@5.x`).

### Alternatives Considered
1. **Regex-based XML extraction**: Rejected because nested JATS inline tags and mixed text nodes corrupt equations, chemical formulas, and section boundaries.
2. **Native C++ XML parser (`libxmljs2`)**: Rejected by Constitution Principle IV (requires native compilation toolchain).

---

## 4. Optional alphaXiv Integration Without `@companion-ai/alpha-hub` Lock-In

### Decision
Implement `9router-research` alphaXiv calls directly in `src/lib/mcp/research/alpha.js` using alphaXiv's documented protocol (verified from `@companion-ai/alpha-hub@0.1.7`), preserving Feynman's `withPaperFallback` pattern without bundling `@companion-ai/alpha-hub`:
- **Authenticated MCP path (`ALPHAXIV_TOKEN` / `ALPHAXIV_API_KEY` set)**: Connect via `@modelcontextprotocol/sdk`'s `StreamableHTTPClientTransport` to `https://api.alphaxiv.org/mcp/v1` with `Authorization: Bearer <token>`, calling `discover_papers`, `get_paper_content`, `answer_pdf_queries`, and `read_files_from_github_repository`.
- **Public REST search path**: `alpha_search` can query alphaXiv's public REST search (`https://api.alphaxiv.org/search/v2/paper/fast?q=...&includePrivate=false`) when no token is configured, and falls back to OpenAlex semantic search (`semantic: <query>`) if unreachable or failing.
- **Unauthenticated / error fallbacks (`fallbackNote`)**:
  - `alpha_search` → OpenAlex semantic search (`semantic: <query>`).
  - `alpha_get_paper` → arXiv ID lookup (`scienceDatabaseSearch` source `arxiv`).
  - `alpha_read_code` → public GitHub Contents API (`api.github.com/repos/.../contents/...` via existing `fetchPublic`).
  - `alpha_ask_paper` → arXiv metadata + actionable guidance to fetch/parse the PDF with client tools.
- **Local paper annotations (`alpha_annotate_paper` / `alpha_list_annotations`)**: Store locally in `<DATA_DIR>/research-annotations.json` using atomic temp-file + rename so annotations work offline without requiring alphaXiv login and without adding a DB migration.

### Rationale
- Avoids pulling `@companion-ai/alpha-hub` and its transitive auth/browser-login assumptions into 9Router's server bundle.
- Aligns directly with Constitution Principle III (Fail-Open, Degrade Gracefully) and Spec US4.

### Alternatives Considered
1. **Bundle `@companion-ai/alpha-hub`**: Rejected because it expects `~/.feynman/` interactive CLI OAuth login flows unsuitable for a headless Next.js MCP Hub server.

---

## 5. Skills Hub Packaging & Context Budget Protection

### Decision
- Store the 16 adapted Feynman skills in repo under `skills/feynman/<slug>/SKILL.md` (with supporting role/template files in `references/` if a skill exceeds comfortable single-file length) and register them in `src/shared/constants/skills.js` as a separate pack (`FEYNMAN_RESEARCH_SKILLS` / `SKILL_PACKS`) alongside the existing 8 `SKILLS`.
- Extend `POST /api/skills-hub/import` (`mode: "builtin"`) and `ImportSkillsModal.js` so users can install either **9Router Core Skills (8)** or **Feynman Research Pack (16)** independently, without auto-injecting all 16 skills into the default active profile.
- Add `research` / `"Research & Docs"` matching rules in `src/lib/piSkills.js` (`CATEGORY_RULES` / `CATEGORY_KEYWORDS`) so imported Feynman skills categorize cleanly as `Research & Docs` (and `QA & Perf` / `Design & UI` won't misclassify them).
- Ensure adapted skills explicitly instruct agents to:
  1. Prefer `9router-research` MCP tools (`science_database_search`, `hf_search`, `hf_dataset_info`, `hf_repo_files`, `hf_repo_read_file`, `alpha_*`) first, falling back to `9router-web-search` / `9router-web-fetch` or native client web tools if `9router-research` is disabled.
  2. Write research outputs (`outputs/`, `papers/`, `notes/`) under an explicit user-confirmed workspace or sub-directory so code repositories like `9router1` are not polluted unexpectedly.
  3. Include upstream MIT license and attribution (`Companion-Inc/feynman`) in `LICENSE.upstream` / skill pack metadata.

### Rationale
- Respects Skills Hub's 32,000-char default profile budget (`SKILL_BUDGET_WARN_CHARS` in `src/shared/constants/skills.js`) and `MAX_FILES = 40` / `MAX_TOTAL_BYTES = 5MB` limits in `src/lib/skillsHub/importer.js`.
- Keeps `installBuiltin9RouterSkills()` backward-compatible when `ids` is omitted or defaults to core 9Router skills, while supporting `pack: "feynman-research"` or explicit `ids`.

### Alternatives Considered
1. **Append all 16 Feynman skills directly into `SKILLS` array in `src/shared/constants/skills.js`**: Rejected because existing "Install All Built-ins" callers and tests expect `SKILLS` to represent core 9Router API skills; mixing them in without a pack boundary would bloat default installations and risk breaking existing unit test expectations.

---

## 6. Opt-In MCP Server Provisioning & UI Toggle

### Decision
- Register `"9router-research"` in `src/lib/mcp/builtinAdapters.js` (`ADAPTERS["9router-research"]`), mirroring `"9router-skills"`.
- Add a toggle endpoint (or generalize `/api/skills-hub/mcp-adapter` / add `/api/mcp-hub/research-adapter` or UI action in MCP Hub) and ensure `ServerModal.js` lists `"9router-research"` automatically via `listBuiltinAdapters()`.
- Keep `"9router-research"` **opt-in** (not auto-enabled on boot like `9router-memory`), so fresh installations incur zero extra tool-list tokens until enabled by the user.

### Rationale
- `ServerModal.js` (`src/app/(dashboard)/dashboard/mcp-hub/components/ServerModal.js`) and `POST /api/mcp-hub/servers` already dynamically query `listBuiltinAdapters()` / `getBuiltinAdapter(config.builtinId)`! Registering `"9router-research"` in `ADAPTERS` immediately makes it selectable in MCP Hub UI + API.
- Adding a convenience toggle in Skills Hub / MCP Hub (mirroring `POST /api/skills-hub/mcp-adapter`) gives users a 1-click setup experience (< 30 seconds, matching SC-001).
