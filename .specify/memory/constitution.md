<!--
Sync Impact Report
==================
Version change: (template, unversioned) → 1.0.0
Ratification: 2026-12-04 (first adoption; no prior ratified version existed)

Modified principles: none (initial ratification — five placeholders replaced with project principles)
  [PRINCIPLE_1_NAME] → I. Provider-Agnostic Engine
  [PRINCIPLE_2_NAME] → II. Format Fidelity Through Translators
  [PRINCIPLE_3_NAME] → III. Fail-Open, Degrade Gracefully
  [PRINCIPLE_4_NAME] → IV. Config-Driven, Never Hardcoded
  [PRINCIPLE_5_NAME] → V. Evidence-Verified Change (NON-NEGOTIABLE)

Added sections:
  [SECTION_2_NAME] → Platform & Data Constraints
  [SECTION_3_NAME] → Development Workflow & Quality Gates

Removed sections: none

Templates requiring updates:
  ✅ .specify/templates/plan-template.md — "Constitution Check" gate is generic; no edit needed,
     gates are now derivable from Principles I–V (verified: L39-43 references the constitution file)
  ✅ .specify/templates/spec-template.md — no constitution-specific sections referenced; no edit needed
  ✅ .specify/templates/tasks-template.md — task phases are story-based; principles add no new task types
  ✅ .specify/templates/checklist-template.md — generic; no edit needed
  ✅ .pi/prompts/speckit.*.md — installed for Pi integration; no Claude-only naming found in the
     constitution-specific command

Follow-up TODOs: none. Ratification date is the adoption date of this document (repo had no earlier
constitution, .specify/ was bootstrapped with `specify init . --here --integration pi` on the same day).
-->

# 9Router Constitution

## Core Principles

### I. Provider-Agnostic Engine

`open-sse/` is the routing and translation engine and MUST stay independent of the Next.js app.
It MUST be usable standalone: no import from `src/app/`, no Next.js APIs, no dashboard state.

- Requests MUST flow `src/app/api/v1/*` → `src/sse/handlers/chat.js` → `open-sse/handlers/chatCore.js`
  → `open-sse/executors/*` → `open-sse/translator/*`. Anything that skips a stage MUST justify why.
- App-side glue stays in `src/sse/`; per-provider upstream logic stays in `open-sse/`.
- `open-sse/AGENTS.md` is binding for anything under `open-sse/` and MUST be read before editing.

Rationale: the engine is the product's core value (40+ providers, one OpenAI-compatible endpoint).
Coupling it to the dashboard makes providers untestable in isolation and blocks the CLI/standalone use.

### II. Format Fidelity Through Translators

Every format conversion MUST be a registered translator, never an inline ad-hoc rewrite.

- Translators self-register via `register(from, to, reqFn, resFn)`; a new translator file MUST be
  imported in `open-sse/translator/index.js` or it never runs.
- A fragile pair (thinking blocks, tool ids, non-base64 images, `is_error`) MUST use a direct
  `source:target` route instead of the lossy double-hop through OpenAI.
- Role, block and model strings MUST come from `open-sse/translator/schema/` and
  `open-sse/config/` constants — not string literals in translator bodies.
- A translator change MUST come with a fixture-based test under `tests/translator/`.

Rationale: translation loss is silent. A dropped thinking block or mangled tool id surfaces as a
client bug days later, so the contract has to be explicit and covered by fixtures.

### III. Fail-Open, Degrade Gracefully

A routing enhancement MUST never be the reason a request fails.

- Request-body mutators (`open-sse/rtk/`, `headroom.js`, token savers, combo strategies) MUST be
  fail-open: on any error they return `null` and leave the body untouched; they MUST NOT throw.
- Combo strategies (fallback, round-robin, smart, fusion, orchestrate) MUST degrade to a single
  answering model when planning, panel quorum or worker fan-out fails.
- A failed or timed-out upstream MUST be recorded through the existing health path
  (`markComboMember`, panel cooldown) rather than silently retried forever.
- `is_error` / `status:"error"` tool results MUST be preserved through RTK so failure traces survive.

Rationale: 9Router sits in front of a user's editor. A token saver that throws, or an orchestrate
planner that fails to parse, would break every downstream client at once.

### IV. Config-Driven, Never Hardcoded

Registries, model lists and provider metadata MUST be generated or config-sourced.

- `open-sse/providers/registry/index.js` is generated: regenerate with
  `scripts/migrate-registry.mjs` / `injectDisplayToRegistry.mjs`; do not hand-edit.
- Adding a provider means: copy `providers/REGISTRY_TEMPLATE.js`, add models to
  `config/providerModels.js`, and only add an executor for non-OpenAI-compatible upstreams.
- Model, alias and provider-name constants live under `src/shared/constants/` and `open-sse/config/`.
- Adding a dependency MUST be justified; `better-sqlite3`, `ws` and the AWS credential providers stay
  optional so a plain install never needs a native toolchain.

Rationale: forty-plus providers multiplied by drift between a hand-typed registry and a config file
is the main source of "works for me" routing bugs.

### V. Evidence-Verified Change (NON-NEGOTIABLE)

A change is done when it is verified on the running instance, not when the code is written.

- Tests: `cd tests && npx vitest run <path>` (the committed `test` script is a Unix-only
  workaround and MUST NOT be relied on). The suite is not expected all-green on a plain checkout:
  ~938 pass / ~64 fail, with expected red catalogued in `tests/__baseline__/known-fails.txt`
  plus `unit/embeddings.cloud.test.js` (the `cloud/` worker dir is not in this repo) and
  `unit/xai-oauth-service.test.js` (5s timeout when discovery is unreachable).
  Regressions are judged with `tests/__baseline__/verify-no-regression.mjs`, not a raw run.
- After touching provider registry or alias logic, run the `tests/__baseline__/verify-*.mjs`
  snapshots.
- Lint: `npx eslint .` MUST pass on changed files.
- Live verification MUST use the port already running (default **20128**, dashboard `/dashboard`,
  API `/v1`). Do NOT start a second server on a new port; if something must run, reuse the
  existing process.
- Completion reports MUST separate what was verified (test counts, lint exit, live HTTP status)
  from what was not.

Rationale: this repo has a large pre-existing red set and several credential-dependent live tests.
Without an explicit baseline and live evidence, "tests pass" becomes unfalsifiable.

## Platform & Data Constraints

- Runtime: Node ≥22.5 for `node:sqlite`; the DB adapter fallback chain is
  `bun:sqlite` → `better-sqlite3` (optional native) → `node:sqlite` → `sql.js` (always works) in
  `src/lib/db/driver.js`. New code MUST NOT assume any single driver is present.
- Persistence is SQLite under `src/lib/db/`. New code MUST import from `@/lib/db/index.js`; per-entity
  logic belongs in `src/lib/db/repos/*`; schema changes belong in `src/lib/db/migrations/`.
  `src/lib/localDb.js` is a backward-compat shim and MUST NOT be the import target for new work.
- DB location resolves via `src/lib/db/paths.js` (`DATA_DIR`, else `~/.9router`). Usage logs
  (`src/lib/usageDb.js`, `usage.json`, `log.txt`) live under the 9Router home dir and do not follow
  `DATA_DIR` — treat them as a separate store.
- Secrets: provider credentials, OAuth tokens and API keys MUST stay in the credential store; they
  MUST NOT be written to logs, planner/worker prompts (orchestrate and fusion explicitly forbid it),
  or committed files. Agents MUST NOT read `.env*` files.
- Dashboard APIs are cookie-authenticated (`POST /api/auth/login`); any new route MUST keep the same
  auth posture as its neighbours (`export const dynamic = "force-dynamic"` where state is per-request).
- Two published artifacts live in this repo (`9router-app` at the root, `9router` CLI in `cli/`).
  A change that touches both MUST keep their versions and build steps independent.

## Development Workflow & Quality Gates

- Read before editing: `docs/ARCHITECTURE.md` (request lifecycle, fallback, OAuth, cloud sync) and
  `open-sse/AGENTS.md` (engine conventions). `ARCHITECTURE.md` is stale on persistence — the SQLite
  layer above is authoritative.
- Dev: `PORT=20128 NEXT_PUBLIC_BASE_URL=http://localhost:20128 npm run dev`. `next dev` otherwise
  defaults to 20127. Production: `npm run build && PORT=20128 HOSTNAME=0.0.0.0 npm run start`.
- Git: work on a feature/fix branch; never push to a protected branch, never
  `reset --hard`/`stash`/`clean` a dirty tree, never read `.env`.
- Quality gates before handoff: changed-file lint clean, targeted vitest green, no new entries in the
  known-fail baseline, and a live check against the already-running instance.
- Spec Kit artifacts (`specs/<feature>/spec.md`, `plan.md`, `tasks.md`) MUST NOT contradict these
  principles; a plan that violates one MUST record the violation and its justification in the plan's
  Constitution Check section.

## Governance

This constitution supersedes ad-hoc practice for anything it covers. Where it conflicts with a
convenience shortcut, the constitution wins; where it conflicts with `AGENTS.md` / `CLAUDE.md`
runtime guidance, those files MUST be amended to match this document.

- Amendments: propose the change as a diff to `.specify/memory/constitution.md` with the rationale,
  the affected principles, and a migration note for existing code. Amendments take effect only after
  the diff is reviewed and merged.
- Versioning is semantic. MAJOR: a principle is removed or redefined incompatibly. MINOR: a new
  principle or section is added, or guidance is materially expanded. PATCH: clarifications, wording
  and typo fixes with no semantic change. `RATIFIED` is the original adoption date; `LAST_AMENDED`
  changes on every accepted amendment.
- Compliance review: every plan created with `/speckit.plan` MUST pass the Constitution Check gate
  before Phase 0 research and again after Phase 1 design. Every task list from `/speckit.tasks` MUST
  keep the story-based phases, and verification tasks MUST name the concrete command (vitest path,
  eslint, live endpoint) rather than "test it".
- Violations are allowed only when recorded in the plan's Complexity Tracking table with why the
  simpler, compliant alternative was rejected.
- Runtime guidance files: `AGENTS.md`, `CLAUDE.md`, `open-sse/AGENTS.md`, `docs/ARCHITECTURE.md`.

**Version**: 1.0.0 | **Ratified**: 2026-12-04 | **Last Amended**: 2026-12-04
