# Tasks: Feynman Research Tools MCP & Self-Contained Skills

**Input**: Design documents from `/specs/050-feynman-research-mcp-skills/`  
**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)

**Tests**: Included per story to satisfy 9Router Constitution Principle V (Evidence-Verified Change), with concrete Vitest, ESLint, and live `:20128` verification commands.

**Organization**: Tasks are grouped by user story so each increment can be implemented and verified independently.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: User story mapping (`[US1]`–`[US5]`)
- Every task includes exact repository file paths

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Install pure-JS XML dependency and scaffold attribution/package directories.

- [x] T001 Add pure-JS `fast-xml-parser` dependency to `package.json` (`npm install fast-xml-parser`)
- [x] T002 [P] Create upstream MIT attribution notice in `skills/feynman/LICENSE.upstream` and scaffold `src/lib/mcp/research/` directory

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Shared MCP hub context forwarding, rate pacing, XML parsing utilities, and adapter registration required before any story can run.

**⚠️ CRITICAL**: No user story implementation can begin until this phase is complete.

- [x] T003 Update `UpstreamMcpClient.callTool()` in `src/lib/mcp/upstreamClient.js` to pass `{ secrets: this.server.secrets, config: this.server.config, serverId: this.server.id }` as an optional 3rd argument to `this.builtin.callTool(name, args, ctx)`
- [x] T004 [P] Implement per-source serialized request pacer (`createRequestPacer`) in `src/lib/mcp/research/requestPacer.js`
- [x] T005 [P] Implement query cleaning, DOI/arXiv normalizers, timeout wrapper (`15s`), retry-after parsing, truncation, and credential redaction helpers in `src/lib/mcp/research/scienceDatabaseUtils.js`
- [x] T006 [P] Implement ordered JATS XML inline-text and section extraction (`parseOrderedJats`, `jatsText`, `jatsChildren`) using `fast-xml-parser` in `src/lib/mcp/research/jatsText.js`
- [x] T007 Create `9router-research` adapter dispatcher, tool registry, and `ctx.secrets.env` → `process.env` resolver in `src/lib/mcp/research/index.js` and register `"9router-research"` in `src/lib/mcp/builtinAdapters.js`

**Checkpoint**: Foundation ready — `9router-research` adapter skeleton loads in MCP Hub and receives per-server secrets cleanly.

---

## Phase 3: User Story 1 - Scientific Literature & Preprint Search via MCP Hub (Priority: P1) 🎯 MVP

**Goal**: Expose `science_database_search` across all 8 scholarly databases (`arxiv`, `openalex`, `semanticscholar`, `pubmed`, `europepmc`, `biorxiv`, `medrxiv`, `crossref`) with pacing, bounded retry, and normalized paper records.

**Independent Test**: Enable `9router-research`, call `science_database_search` across all 8 sources (including DOI normalization, Europe PMC full-text snippets, and simulated 429/timeout failures), and verify structured records & fail-open errors without external CLI calls.

- [x] T008 [P] [US1] Port arXiv Atom XML lookup & 3s request pacing (`ARXIV_MIN_GAP_MS`) in `src/lib/mcp/research/scienceDatabaseArxiv.js`
- [x] T009 [P] [US1] Port OpenAlex search/work/author/venue/citations/references/semantic modes in `src/lib/mcp/research/scienceDatabaseOpenAlex.js`
- [x] T010 [P] [US1] Port PubMed E-utilities and Europe PMC metadata/section XML parsers in `src/lib/mcp/research/scienceDatabasePubMedParsers.js`
- [x] T011 [P] [US1] Port Europe PMC open-access full-text snippet retrieval in `src/lib/mcp/research/scienceDatabaseEuropePmcFulltext.js` (depends on T006, T010)
- [x] T012 [P] [US1] Port bioRxiv & medRxiv preprint DOI/window search and published-link resolution in `src/lib/mcp/research/scienceDatabasePreprints.js`
- [x] T013 [US1] Port PubMed search (`pmid:`, `convert:`, `related:`, `fulltext:`, `copyright:`, `citation`) router in `src/lib/mcp/research/scienceDatabasePubMed.js` (depends on T010, T011)
- [x] T014 [US1] Port unified `scienceDatabaseSearch` (including Semantic Scholar & Crossref with retraction notices) in `src/lib/mcp/research/scienceDatabases.js` and wire `science_database_search` into `src/lib/mcp/research/index.js` (depends on T008, T009, T012, T013)
- [x] T015 [P] [US1] Create unit/contract tests for all 8 scientific sources, DOI/arXiv normalization, JATS paragraph boundaries, 429 pacing, and invalid inputs in `tests/unit/mcp-research-science-db.test.js`

**Checkpoint**: User Story 1 is independently functional and testable via Vitest (`cd tests && npx vitest run unit/mcp-research-science-db.test.js`).

---

## Phase 4: User Story 2 - Self-Contained Feynman Research Skills in Skills Hub (Priority: P1)

**Goal**: Package all 16 Feynman skills as self-contained Skills Hub skills (with workflow prompts and agent roles merged in, MCP-first tool guidance, and workspace output isolation) installable as an optional `feynman-research` pack.

**Independent Test**: Install `pack: "feynman-research"` via `POST /api/skills-hub/import`, verify all 16 skills appear under `Research & Docs` with valid YAML frontmatter, zero broken `/command` stubs, and core-8 default install unchanged.

- [x] T016 [P] [US2] Register `FEYNMAN_RESEARCH_SKILLS` and `SKILL_PACKS` in `src/shared/constants/skills.js` and add Feynman/research category rules in `src/lib/piSkills.js`
- [x] T017 [P] [US2] Create self-contained utility/standalone skills (`alpha-research`, `docker`, `eli5`, `pdf-explore`, `preview`, `session-search`) in `skills/feynman/<slug>/SKILL.md` adapted for `9router-research` MCP tools and workspace output isolation
- [x] T018 [P] [US2] Create self-contained workflow skills merging upstream `prompts/*.md` & `.feynman/agents/*.md` (`deep-research`, `literature-review`, `paper-writing`, `source-comparison`, `ml-training-recipe`) in `skills/feynman/<slug>/SKILL.md` (keeping `SKILL.md <= 5,500` chars and offloading long templates to `skills/feynman/<slug>/references/workflow.md`)
- [x] T019 [P] [US2] Create remaining self-contained workflow skills merging upstream `prompts/*.md` & `.feynman/agents/*.md` (`autoresearch`, `paper-code-audit`, `replication`, `research-review`, `session-log`) in `skills/feynman/<slug>/SKILL.md` (keeping `SKILL.md <= 5,500` chars and offloading long templates to `skills/feynman/<slug>/references/workflow.md`)
- [x] T020 [US2] Extend `installBuiltin9RouterSkills({ pack, ids, overwrite })` in `src/lib/skillsHub/importer.js` and accept `body.pack` in `src/app/api/skills-hub/import/route.js` while keeping omitted `pack` backward-compatible with core 8 `SKILLS` (depends on T016, T017, T018, T019)
- [x] T021 [P] [US2] Add pack selector tabs/options (`Core (8)` vs `Feynman Research (16)`) in `src/app/(dashboard)/dashboard/skills/components/ImportSkillsModal.js`
- [x] T022 [P] [US2] Create unit tests validating frontmatter, `SKILL.md <= 5500` chars, absence of `/command` stubs, `MAX_FILES`/`MAX_TOTAL_BYTES` compliance, and `pack: "feynman-research"` import isolation in `tests/unit/skills-hub-feynman-pack.test.js`

**Checkpoint**: User Stories 1 and 2 together deliver the complete research MCP + self-contained skill workflow experience.

---

## Phase 5: User Story 3 - Hugging Face Artifact & Metadata Discovery via MCP (Priority: P2)

**Goal**: Expose `hf_search`, `hf_dataset_info`, `hf_repo_files`, and `hf_repo_read_file` with strict blocking of binary checkpoints/archives and bounded 429 retry.

**Independent Test**: Invoke HF search, dataset metadata, repo file listing, and text file read against mocked HF API responses, and confirm binary extensions (`.safetensors`, `.gguf`, `.pt`, `.parquet`, `.zip`) are rejected immediately.

- [x] T023 [P] [US3] Implement `hfSearch`, `datasetInfo`, `listRepoFiles`, and `readRepoFile` (with `BLOCKED_FILE_EXTENSIONS`, `HF_TOKEN`/`HUGGINGFACE_HUB_TOKEN`, `429` retry, and truncation) in `src/lib/mcp/research/huggingface.js`
- [x] T024 [US3] Register `hf_search`, `hf_dataset_info`, `hf_repo_files`, and `hf_repo_read_file` in `src/lib/mcp/research/index.js` (depends on T023)
- [x] T025 [P] [US3] Create unit tests for HF search, dataset inspection, file listing, binary file rejection, and 429 backoff in `tests/unit/mcp-research-huggingface.test.js`

**Checkpoint**: User Story 3 is independently functional and testable via Vitest (`cd tests && npx vitest run unit/mcp-research-huggingface.test.js`).

---

## Phase 6: User Story 4 - Optional alphaXiv Paper Intelligence with Graceful Fallback (Priority: P2)

**Goal**: Expose `alpha_search`, `alpha_get_paper`, `alpha_ask_paper`, `alpha_read_code`, `alpha_annotate_paper`, and `alpha_list_annotations` with automatic OpenAlex/arXiv/GitHub fallback when unauthenticated and atomic local annotation storage under `DATA_DIR`.

**Independent Test**: Call `alpha_*` tools with mocked `ALPHAXIV_TOKEN` (success path) and without credentials (seamless fallback with `fallbackNote`), plus local annotation write/list/clear in temp `DATA_DIR`.

- [x] T026 [P] [US4] Implement alphaXiv client (`https://api.alphaxiv.org/mcp/v1` via `StreamableHTTPClientTransport` when `ALPHAXIV_TOKEN` is set and public `https://api.alphaxiv.org/search/v2/paper/fast`) with `withPaperFallback` (OpenAlex, arXiv, `fetchPublic` GitHub code fallback) and atomic `<DATA_DIR>/research-annotations.json` store in `src/lib/mcp/research/alpha.js`
- [x] T027 [US4] Register `alpha_search`, `alpha_get_paper`, `alpha_ask_paper`, `alpha_read_code`, `alpha_annotate_paper`, and `alpha_list_annotations` in `src/lib/mcp/research/index.js` (depends on T026)
- [x] T028 [P] [US4] Create unit tests covering authenticated alphaXiv, unauthenticated fallback with `fallbackNote`, GitHub code read fallback, and annotation CRUD in `tests/unit/mcp-research-alpha-fallback.test.js`

**Checkpoint**: User Story 4 is independently functional and fails open without alphaXiv credentials.

---

## Phase 7: User Story 5 - Opt-In Activation, Credential Hygiene & Provenance Attribution (Priority: P3)

**Goal**: Provide 1-click opt-in toggle for `9router-research` in API + UI and verify secret redaction across tool errors/diagnostics.

**Independent Test**: Toggle `9router-research` via `POST /api/mcp-hub/research-adapter`, verify `GET /api/skills-hub/status` reports `researchMcp`, and confirm simulated errors containing API keys redact those secrets completely.

- [x] T029 [P] [US5] Add opt-in adapter toggle endpoint (`export const runtime = "nodejs"; export const dynamic = "force-dynamic";`) in `src/app/api/mcp-hub/research-adapter/route.js` and include `researchMcp` state in `src/app/api/skills-hub/status/route.js`
- [x] T030 [P] [US5] Wire `researchMcp={status?.researchMcp}` from `src/app/(dashboard)/dashboard/skills/SkillsHubClient.js` and add 1-click `9router-research` MCP adapter toggle card in `src/app/(dashboard)/dashboard/skills/components/SkillsHarnessSync.js`
- [x] T031 [P] [US5] Create unit tests verifying `9router-research` adapter registration, `UpstreamMcpClient` secret forwarding, and secret redaction on upstream errors in `tests/unit/mcp-research-adapter.test.js`

**Checkpoint**: All 5 user stories are independently implemented and unit-tested.

---

## Phase 8: Polish & Cross-Cutting Verification

**Purpose**: End-to-end validation, regression baseline verification, lint gate, and live `:20128` verification per Constitution Principle V.

- [x] T032 Run targeted and regression Vitest suites: `cd tests && npx vitest run unit/mcp-research-*.test.js unit/skills-hub-*.test.js unit/mcp-hub-*.test.js` and check `node tests/__baseline__/verify-no-regression.mjs`
- [x] T033 Run ESLint on all changed/new files: `npx eslint src/lib/mcp/ src/lib/skillsHub/ src/lib/piSkills.js src/shared/constants/skills.js src/app/api/skills-hub/ src/app/api/mcp-hub/ src/app/\(dashboard\)/dashboard/skills/ tests/unit/mcp-research-*.test.js tests/unit/skills-hub-feynman-pack.test.js`
- [ ] T034 Execute live validation checklist in `specs/050-feynman-research-mcp-skills/quickstart.md` against `http://127.0.0.1:20128` (toggle `9router-research`, call `science_database_search`, verify binary HF block, verify `alpha_search` fallback, install `feynman-research` pack)

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)** → **Phase 2 (Foundational)** → **Phases 3–7 (User Stories)** → **Phase 8 (Polish & Verification)**
- Once **Phase 2** completes:
  - **US1**, **US2**, **US3**, **US4**, and **US5** can execute **in parallel** (only `src/lib/mcp/research/index.js` tool registration lines are shared across US1/US3/US4, which wire cleanly after each story's module completes).

### Within Each User Story

- Ported module helpers (`[P]`) → Dispatcher wiring in `src/lib/mcp/research/index.js` or `importer.js` → API/UI integration → Unit/Contract tests.

### Parallel Execution Examples

- **Phase 2**: `T004` (`requestPacer.js`), `T005` (`scienceDatabaseUtils.js`), `T006` (`jatsText.js`) run simultaneously.
- **US1**: `T008` (`scienceDatabaseArxiv.js`), `T009` (`scienceDatabaseOpenAlex.js`), `T010` (`scienceDatabasePubMedParsers.js`), `T012` (`scienceDatabasePreprints.js`), and `T015` (tests) can be developed in parallel.
- **US2**: `T016` (`skills.js` + `piSkills.js`), `T017`, `T018`, `T019` (authoring the 16 `SKILL.md` files), `T021` (`ImportSkillsModal.js`), and `T022` (tests) run in parallel.
- **Cross-Story**: After Phase 2, **US2** (Skills Hub pack) has zero dependency on **US1/US3/US4** code and can be built completely in parallel with **US1**.

---

## Implementation Strategy

### MVP Scope (Recommended First Delivery)
1. Complete **Phase 1 (Setup)** + **Phase 2 (Foundational)** (`T001`–`T007`).
2. Complete **Phase 3 (US1)** (`T008`–`T015`) + **Phase 4 (US2)** (`T016`–`T022`) to unlock 8-source scientific literature search via MCP and all 16 self-contained Feynman workflows in Skills Hub.
3. Incrementally add **Phase 5 (US3: Hugging Face)**, **Phase 6 (US4: alphaXiv + fallback)**, **Phase 7 (US5: Opt-in toggle & secret hygiene)**, and **Phase 8 (Verification)**.
