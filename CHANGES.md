# Changelog — 9router1 local features

Running log of every feature built on top of upstream 9Router in this repository.
Upstream release notes live in [`CHANGELOG.md`](./CHANGELOG.md); this file only
records local work. Newest first, grouped by date (from `git log` + `specs/`).

Legend: `spec` = feature spec under `specs/<NNN>-…/` · `docs` = design docs under `docs/`

[English](./CHANGES.md) • [Tiếng Việt](./i18n/CHANGES.vi.md) • [中文](./i18n/CHANGES.zh-CN.md) • [日本語](./i18n/CHANGES.ja-JP.md) • [Português (Brasil)](./i18n/CHANGES.pt-BR.md) • [Русский](./i18n/CHANGES.ru.md) • [ไทย](./i18n/CHANGES.th.md) • [فارسی](./i18n/CHANGES.fa_IR.md) • [Indonesia](./i18n/CHANGES.id-ID.md) • [Español](./i18n/CHANGES.es.md) • [Français](./i18n/CHANGES.fr.md)

> This English file is canonical. Translations are best-effort mirrors under
> `i18n/CHANGES.<locale>.md` and may lag behind.

---

## 2026-12-13

- **Harness memory mirror into the real DB** (`spec 030`) — pi's `memory_write` / `scratchpad` tool calls are now mirrored into `agentMemories` (Postgres when `DATABASE_URL` is set, Supabase REST or SQLite otherwise). The pi extension buffers the calls per turn and sends them as `entries` to `POST /api/v1/memory/ingest`; the route normalizes them (redact → 8K cap → type mapping `long_term→semantic`, `daily→episodic`, `scratchpad→working`), stores them as approved rows under `harness:pi`, and retries are idempotent through `metadata.entryKey` + a partial unique index (migration 015, Postgres DDL, `scripts/supabase/agent-memory-entry-key.sql`). Toggle with the new `memoryHarnessIngest` setting (dashboard memory page) or `NINEROUTER_MEMORY_INGEST=0` on the pi side. Markdown stays the source of truth.

## 2026-12-12

- **MCP call counter accuracy** — `mcpCallHourly` now records which path counted a call (`source`: `hub` = real forwarded calls, `proxy` = MCP tool calls the model only asked for) so one call is no longer double counted; the dashboard reads the Hub recorder. Supabase writes go through an atomic `mcp_call_hourly_inc` RPC instead of an upsert that overwrote the count, write failures are logged (throttled) instead of swallowed, and the 24h read merges every storage backend hour-bucket-wise. `schema` v15, migration 014, `scripts/supabase/mcp-call-hourly.sql`.

- **Code Mode performance upgrades** (`spec 028`) — per-run server record cache in `hubManager.ensureConnected`, configurable concurrency (`MCP_CODE_MODE_MAX_CONCURRENCY`, default 4) and rate (`MCP_CODE_MODE_RUNS_PER_MIN`, default 20). Verified parallel MCP calls were already working; the cost was per-call DB reads, not sandbox overhead.
- **Hybrid storage offload to Supabase REST** (`spec 027`) — heavy repos (request details, usage, memories…) moved to a Supabase REST backend with a SQLite fallback, then a read path and REST fallback for the remaining heavy repos. Selected by `src/lib/db/storageBackend.js` (Postgres > Supabase REST > SQLite).
- **Provider list page size** — client provider list uses the fixed default page size.

## 2026-12-11

- **Combo exclusion upgrade** (`spec 026`) — exclude models per combo; bench countdown badge on combo cards.
- **Combo error handling & resilience** (`spec 023`).
- **MCP Hub centralized OAuth** (`spec 025`) — Hub OAuth is now the default for new OAuth MCP servers, with Direct OAuth kept as an opt-in mode; per-server connection test.
- **CommandCode** — models listing/sync from the public catalog, free-tier context limits pinned, advertised `maxOutput` capped at 200k (upstream zod ceiling).
- **SSE** — schema-aware tool-arg unwrapping, server keepAlive timeouts.
- **Build** — optional `pg` / langgraph imports marked `webpackIgnore`.

## 2026-12-10

- **Plan–Execute combo strategy** (`spec 020`) — auto mode plans with the brain model before executing with the worker; response cache bypassed for internal planner/worker turns, `reasoning_content` extracted.
- **Dual-store persistence** (`spec 022`) — stateless state persisted to the DB, optional Postgres data-plane routing via `DATABASE_URL`.
- **Provider models sync** (`spec 024`) — "Sync models" button per provider.
- **OpenTyphoon** provider with free-tier models.
- **Live queue** fix — workflow-selector recursion stopped, stale pending/agent runs swept.

## 2026-12-09

- **Chat workflow automation** (`spec 021`) — workflows exposed as virtual models and triggered from chat messages.
- **CLI Agents** (`spec 020`) — `pi` runner plus multi-step model + CLI workflow pipeline.
- **Combo context pre-check** (`spec 018`) — context-limit pre-check before dispatch, limits learned from 400 errors.
- **Semantic cache safety** (`spec 019`) — cache isolated by `systemHash`, false-hit fix after an unrelated "hi" match.
- **SSE self-repair** — auto-continue incomplete/corrupted responses and leaked tool calls; detect bare file lists, interleaved text, loops; more continuation hops.
- **Providers** — Zro provider added, Ollama catalog refreshed, OpenCode Free list synced with the live catalog, Vertex AI Express transport repaired, `pi` env fallback for child processes.
- **Usage UI** — agents dashboard tabs integrated and polished; Recent Requests layout stabilized.
- **Embeddings** — default `encoding_format: float` omitted for Voyage AI.

## 2026-12-08

- **Response Cache v3/v4** (`spec 013`–`016`) — prompt-cache savings analytics, cross-provider and global scope, semantic cache, Redis L2, route rules, pattern masking.
- **Delegation v2** (`spec 012`) — active guardrails (loop-breaker nudge, auto-escalation), shell-command inspection, normalized error hashing, intent-aware triage.
- **Model Agents + Delegation unified** (`spec 011`) — run correlation, detail views, tabbed UI, scan table and tool trace with `callId`/mode/action/`errorHash`.
- **Quota tracker expansion** (`spec 006`–`009`) — quota fallback tracking, per-connection budgets, source expansion specs.
- **BytePlus** — `/api/v3` endpoint and live model catalog.

## 2026-12-07

- **Response Cache v2** (`spec 005`) — streaming replay, SQLite L2, singleflight, cache-control headers, tokens/cost saved, prompt-cache stability.
- **Error messages** — escaped JSON upstream message unwrapped via `extractUpstreamMessage`.
- **Kado** provider gets a stable `safety_identifier` for commercial keys.

## 2026-12-06

- **Response cache** (`spec 003`) — opt-in, fail-open, with a Vitest suite.
- **Combo auto-block** (`spec 002`) — bench failed members by error kind, fallbackPool ordering, 1-click health restore, 30-day audit events.
- **MCP Hub OAuth 2.1 client** (`spec 004`) for Code Mode.
- **Code Mode** initial QuickJS child-process WASM sandbox with TypeScript support.
- **Combo resilience** — deprecated models (410 `ModelDeprecated`) failover, leaked system-reminders stripped, failover on echoed harness context.

## 2026-12-03 → 2026-12-05

- **Skills Hub** (`docs/skills-hub/`) — centralized hub, `~/.agents/skills` as the single canonical store, harness symlink sync, profiles, duplicate detection, `9router-skills` MCP adapter.
- **Code Mode M2** (`docs/code-mode/`) — sandboxed `run_code`, delegated upstream auth, resource reporting and API surfaces, `@9router/code-mode-client` SDK.
- **Orchestration auto-roles** (`spec 001`) — model roles auto-derived from stats and assigned to combo orchestration.

## 2026-11-28 → 2026-12-02

- **Model Agents** realtime per-request tracking in the agent graph, auto-tracking of real chat requests.
- **Prompt Instructions** standalone management page with per-instruction request attribution.
- **Web Fetch & Search** provider on the dashboard; web mirror replies audited.
- **Gemini Web** provider with native response handling, format converters, proxy-routed browser, context + judge fallback chain.
- **Copilot** live model list gated by account entitlement.
- **Token saver** folds older history turns when the prompt exceeds the context budget.
- **Open-SSE services** updated (wall detection & normalize, quota fallback, empty failover).
- Fixes: key-limit budget reads from the presented key, null model ids guarded in `/v1/models`, orphan `function_call_output` pruned, truncated single-model replies auto-continued, OpenCode poisoned H2 sessions retried.

---

## Feature specs index

Every numbered spec in `specs/` maps to one of the entries above:

| Spec | Feature |
| --- | --- |
| 001 | Orchestration auto-roles |
| 002 | Combo auto-block failed models |
| 003 | Automatic response cache |
| 004 | Built-in MCP Hub OAuth client |
| 005 | Cache v2 upgrade |
| 006 | Quota tracker expansion |
| 007 | Bounded agent delegation |
| 008 | Quota fallback tracking |
| 009 | Quota source expansion |
| 010 | Full i18n implementation |
| 011 | Unified Model Agents & Delegation |
| 012 | Delegation v2 active guardrails |
| 013 | Cache tab & response cache v3 |
| 014 | Cross-provider & global cache scope |
| 015 | Tool-request cache & prompt anchor |
| 016 | Cache v4 (semantic, route rules, masking, Redis L2) |
| 017 | OpenCode models refresh |
| 018 | Combo context-limit pre-check |
| 019 | Semantic cache safety |
| 020 | Agent workflow pipeline |
| 021 | Chat-driven workflow automation |
| 022 | Dual-store persistence |
| 023 | Combo error handling & resilience |
| 024 | Provider models auto-sync |
| 025 | MCP Hub centralized OAuth |
| 026 | Combo exclusion upgrade |
| 027 | Hybrid storage offload |
| 028 | Code Mode performance upgrades |

---

Translations: [`i18n/CHANGES.*.md`](./i18n) — to add a language, copy `CHANGES.md` to
`i18n/CHANGES.<locale>.md`, translate it, and add it to the switcher above.
