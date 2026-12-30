# Implementation Plan: Feynman Research Tools MCP & Self-Contained Skills

**Branch**: `050-feynman-research-mcp-skills` | **Date**: 2026-12-30 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/050-feynman-research-mcp-skills/spec.md`

## Summary

Port `Companion-Inc/feynman`'s scientific research toolset into 9Router as an opt-in built-in MCP Hub adapter (`9router-research`) and bundle Feynman's 16 research skills as a self-contained Skills Hub pack (`feynman-research`). Rather than spawning a nested `feynman` CLI / Pi agent loop over `stdio`, 9Router exposes the 8 academic database integrations (`arxiv`, `openalex`, `semanticscholar`, `pubmed`, `europepmc`, `biorxiv`, `medrxiv`, `crossref`), Hugging Face discovery/safe-read tools, and optional alphaXiv tools (with automatic OpenAlex/arXiv fallback) directly in-process via `src/lib/mcp/builtinAdapters.js`, while embedding `prompts/*.md` and `.feynman/agents/*.md` workflow guidance directly inside each skill package under `skills/feynman/`.

## Technical Context

**Language/Version**: JavaScript ESM (Node ≥ 22.5), Next.js 16 App Router

**Primary Dependencies**: `@modelcontextprotocol/sdk`, `confbox`, `undici` (existing); `fast-xml-parser` (new, pure JS, MIT — required for arXiv Atom XML & PubMed/Europe PMC ordered JATS XML parsing); `fetchPublic` SSRF guard, Vitest

**Storage**: Existing SQLite tables (`mcpServers`, `mcpServerSecrets`, `skillsHub`, `skillProfiles` via `src/lib/db/repos/*`); filesystem skill store (`~/.agents/skills/<slug>/`); local JSON store (`<DATA_DIR>/research-annotations.json`) for paper annotations — no SQLite schema migrations required

**Testing**: `cd tests && npx vitest run unit/mcp-research-*.test.js unit/skills-hub-feynman-pack.test.js` with mocked `fetch` fixtures for all external databases, plus regression checks on `unit/skills-hub-*.test.js` and `unit/mcp-hub-*.test.js`; `npx eslint` on changed files; live verification against the already-running instance on port `20128`

**Target Platform**: macOS / Linux / Windows self-hosted Node.js server (`9router-app`)

**Project Type**: Full-stack Next.js web app (API routes + MCP Hub + Skills Hub + Dashboard UI)

**Performance Goals**: Per-source timeout `15s`; bounded 429 retry wait `≤ 10s`; adapter listing/toggle `< 100ms`; Skills Hub pack import `< 2s` for all 16 skills

**Constraints**: Zero native dependencies added; never expose secrets/API keys in MCP outputs, errors, or logs; never spawn nested LLM/CLI loops; preserve existing `installBuiltin9RouterSkills` core-8 default behavior; preserve upstream MIT license attribution (`Companion-Inc/feynman`)

**Scale/Scope**: 1 new built-in MCP adapter (`9router-research` exposing 11 tools across 8 academic databases + HF + alphaXiv + annotations), 16 self-contained skills under `skills/feynman/`, 1 new pure-JS dependency (`fast-xml-parser`)

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- **I. Provider-Agnostic Engine**: PASS — All changes live in `src/lib/mcp/`, `src/lib/skillsHub/`, `src/lib/piSkills.js`, `src/shared/constants/skills.js`, `src/app/api/`, `src/app/(dashboard)/`, and `skills/feynman/`. `open-sse/` routing and translators are completely untouched.
- **II. Format Fidelity Through Translators**: PASS — No provider request/response translator changes are needed.
- **III. Fail-Open, Degrade Gracefully**: PASS — `9router-research` enforces timeouts, request pacing, bounded 429 backoff, strict binary file blocking on Hugging Face, and automatic open-source fallback when alphaXiv credentials are missing or fail. Tool errors return structured MCP `isError: true` payloads without crashing the hub.
- **IV. Config-Driven, Never Hardcoded**: PASS — Adapter is opt-in via MCP Hub server configuration; optional API keys (`OPENALEX_API_KEY`, `SEMANTIC_SCHOLAR_API_KEY`, `NCBI_API_KEY`, `HF_TOKEN`, `ALPHAXIV_TOKEN`) come from MCP server `secrets.env` / env vars; `FEYNMAN_RESEARCH_SKILLS` pack registry lives in `src/shared/constants/skills.js`. Adding `fast-xml-parser` is justified because ordered JATS XML inline tags (`<italic>`, `<sub>`, `<sup>`, `<xref>`) cannot be reliably parsed with regex and `fast-xml-parser` requires no native build toolchain.
- **V. Evidence-Verified Change (NON-NEGOTIABLE)**: PASS — Plan includes isolated Vitest fixture tests for every database/HF/alpha fallback path, Skills Hub pack tests, eslint on changed files, and live smoke tests on port `20128` without spawning a second server.

**Post-Phase 1 Design Re-Check**: PASS — Passing `{ secrets, config, serverId }` as an optional 3rd parameter in `UpstreamMcpClient.callTool()` keeps existing `9router-memory` and `9router-skills` adapters backward-compatible while enabling per-server secret redaction; keeping local annotations in `<DATA_DIR>/research-annotations.json` avoids unnecessary SQLite migrations; splitting `FEYNMAN_RESEARCH_SKILLS` as a separate pack in `src/shared/constants/skills.js` protects existing default Skills Hub budgets and core-8 installs.

## Project Structure

### Documentation (this feature)

```text
specs/050-feynman-research-mcp-skills/
├── plan.md              # This file (/speckit.plan output)
├── research.md          # Phase 0 research decisions & alternatives
├── data-model.md        # Entities, validation rules, and file/secret storage
├── quickstart.md        # Unit, lint, and live :20128 validation steps
├── contracts/           # Phase 1 interface contracts
│   ├── research-mcp-tools.md
│   └── research-skills-pack.md
└── tasks.md             # Phase 2 output (/speckit.tasks - not created yet)
```

### Source Code (repository root)

```text
package.json                                    # Add fast-xml-parser (pure JS)
skills/feynman/                                 # 16 adapted self-contained Feynman skills + LICENSE.upstream
├── alpha-research/SKILL.md
├── autoresearch/{SKILL.md,references/workflow.md}
├── deep-research/{SKILL.md,references/workflow.md}
├── docker/SKILL.md
├── eli5/SKILL.md
├── literature-review/{SKILL.md,references/workflow.md}
├── ml-training-recipe/{SKILL.md,references/workflow.md}
├── paper-code-audit/{SKILL.md,references/workflow.md}
├── paper-writing/{SKILL.md,references/workflow.md}
├── pdf-explore/SKILL.md
├── preview/SKILL.md
├── replication/{SKILL.md,references/workflow.md}
├── research-review/{SKILL.md,references/workflow.md}
├── session-log/{SKILL.md,references/workflow.md}
├── session-search/SKILL.md
├── source-comparison/{SKILL.md,references/workflow.md}
└── LICENSE.upstream

src/
├── shared/constants/skills.js                  # Add FEYNMAN_RESEARCH_SKILLS & SKILL_PACKS
├── lib/
│   ├── piSkills.js                             # Add Feynman/research category rules
│   ├── mcp/
│   │   ├── upstreamClient.js                   # Pass { secrets, config, serverId } to builtin.callTool
│   │   ├── builtinAdapters.js                  # Register "9router-research" adapter
│   │   └── research/                           # Ported Feynman research-tools (ESM JS)
│   │       ├── index.js                        # Tool schemas + callResearchTool dispatcher + secret redaction
│   │       ├── requestPacer.js
│   │       ├── scienceDatabaseUtils.js
│   │       ├── jatsText.js
│   │       ├── scienceDatabaseArxiv.js
│   │       ├── scienceDatabaseOpenAlex.js
│   │       ├── scienceDatabasePubMed.js
│   │       ├── scienceDatabasePubMedParsers.js
│   │       ├── scienceDatabaseEuropePmcFulltext.js
│   │       ├── scienceDatabasePreprints.js
│   │       ├── scienceDatabases.js
│   │       ├── huggingface.js
│   │       └── alpha.js                        # alphaXiv client + OpenAlex/arXiv/GitHub fallback + local annotations
│   └── skillsHub/
│       └── importer.js                         # Extend installBuiltin9RouterSkills with pack selection
├── app/
│   ├── api/
│   │   ├── skills-hub/import/route.js          # Pass optional body.pack to installBuiltin9RouterSkills
│   │   └── mcp-hub/research-adapter/route.js   # Opt-in 1-click toggle for 9router-research (mirrors mcp-adapter)
│   └── (dashboard)/dashboard/
│       └── skills/
│           ├── SkillsHubClient.js              # Pass researchMcp status prop to SkillsHarnessSync
│           └── components/
│               ├── ImportSkillsModal.js        # Pack selector: Core (8) vs Feynman Research (16)
│               └── SkillsHarnessSync.js        # Optional 1-click toggle card for 9router-research MCP adapter

tests/unit/
├── mcp-research-science-db.test.js
├── mcp-research-huggingface.test.js
├── mcp-research-alpha-fallback.test.js
├── mcp-research-adapter.test.js
└── skills-hub-feynman-pack.test.js
```

**Structure Decision**: Reuse 9Router's existing `src/lib/mcp/builtinAdapters.js`, `src/lib/skillsHub/importer.js`, and `skills/` layout directly inside the single Next.js repository, isolating ported Feynman logic under `src/lib/mcp/research/` and `skills/feynman/`.

## Complexity Tracking

No Constitution violations requiring exceptions.
