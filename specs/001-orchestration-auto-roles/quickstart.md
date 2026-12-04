# Quickstart — verify Orchestration Auto-Role Assignment

Targets the **already-running** instance on port **20128** (dashboard `/dashboard`, API `/v1`).
Do not start a second server on a new port (project rule). Auth is the dashboard cookie:
`POST /api/auth/login` with the configured password (default `123456`).

Baseline checks before touching anything:

```bash
cd tests && npx vitest run unit/combo-orchestrate.test.js    # must be green before and after
cd .. && npx eslint src/lib/llmStats.js src/app/api/llm-stats/route.js src/sse/handlers/chat.js \
  "src/app/(dashboard)/dashboard/model-stats/page.js" "src/app/(dashboard)/dashboard/combos/page.js" \
  open-sse/services/combo.js open-sse/services/comboTrace.js
```

---

## Scenario 1 — Labels appear with zero manual entry (US1, SC-001, SC-002)

1. Open `http://localhost:20128/dashboard/model-stats`.
2. If the ranking catalog is empty (`catalogSize` 0), run one sync (existing button / `POST {action:"sync"}`).
3. Reload.

### Expect

- Every model row that has a catalog match shows at least one label badge, and at least one badge is marked
  as automatic (`auto`).
- Models with no catalog match show "not ranked yet" with an inline refresh action, not an empty cell and
  not a disabled control with a tooltip-only reason.
- A model ranked top-10% in code and priced free/cheap shows both `coding` and `cheap-fast`.

**Fail signals**: a ranked model with no badge; an unranked model silently labelled `chat`;
`cheap-fast` on a `mid`/`premium` model.

---

## Scenario 2 — Manual labels survive a refresh (US1-AC3, FR-008, SC-005)

1. Pick a model, type `reasoning` into its label field, click **Save roles**.
2. Confirm the row shows `reasoning` marked as manual (`you`).
3. Trigger `POST /api/llm-stats {action:"autolabel"}` (or a full sync).
4. Reload.

**Expect**: `reasoning` is still present and still manual; any derived label appears *in addition*;
nothing the user typed was renamed or removed. Repeat with a refresh that would derive a contradicting
label (e.g. user says `chat` on a top-3% coding model) — the manual label must win the display order and
must not be deleted.

---

## Scenario 3 — Assignment follows ranking, not roster order (US2, SC-003)

Combo: at least three models spanning two price tiers, one of them clearly top-ranked for code.

1. `POST /v1/chat/completions` with `model: "<combo-name>"` and a prompt that decomposes into a code-heavy
   subtask plus a conversational one (e.g. "refactor this parser and also explain what it does").
2. Inspect the combo trace for the run.

**Expect**: the code-heavy subtask's attempt row is the top-ranked coding model, `assignment.resolution` is
`ranking-driven` or `overruled`, and the conversational subtask does not land on the premium tier while a
free/cheap eligible model exists.

**Fail signals**: code subtask assigned to the first-listed model; premium model used for a trivial subtask;
any assignment record with an empty `label` when `need` was declared.

---

## Scenario 4 — Degradation is invisible (US2-AC5, FR-019, SC-006)

1. Clear the ranking catalog (KV key `catalog` under scope `llmStats`) or set its `fetchedAt` older than
   seven days.
2. Run the same combo request as Scenario 3.

**Expect**: the request completes, the planner answers or the subtasks run exactly as the previous release
(planner pick → round-robin), latency is in the previous release's range, and the trace shows
`resolution: "no-need"` or `"planner-kept"` rather than an error. No 4xx/5xx caused by missing ranking.

---

## Scenario 5 — Overrule is explainable (US3, SC-004)

1. Force a mismatch: configure the combo's planner to a cheap model whose plan names itself for a coding
   subtask, while a top-10% coding model sits in the roster.
2. Run the request, then open the run's detail.

**Expect**: the subtask row reads like
`need=coding → <coding-model> (label=coding, top 3%, tier=cheap) over <planner-pick>`,
with the planner's proposal visible next to the final choice. A reader can answer "why this model" in
under ten seconds without opening logs.

---

## Scenario 6 — Suppression and restoration (FR-011, US3-AC3)

1. On a model with automatic labels, toggle automatic labelling off (`POST {suppressAutoLabel:{id,off:true}}`).
2. Trigger a sync or `{action:"autolabel"}`.
3. Toggle back on, then trigger derivation again.

**Expect**: after step 2 the model has no automatic labels and is never picked by ranking (planner/round-robin
only); after step 3 the labels return without a restart. Other models are unaffected at every step.

---

## Scenario 7 — Tuning knobs are reachable and honoured (US4, FR-026…FR-028)

1. Open `http://localhost:20128/dashboard/combos`, edit an orchestrate combo.
2. Lower **max subtasks** to 2, set **review rounds** to 1, leave the rest at defaults.
3. Run a request that would otherwise produce 4+ subtasks.

**Expect**: the config shows every knob with its default value; the run executes at most 2 subtasks;
review runs once; the effective planner is displayed even when none was explicitly chosen (and, with ranking
data available, that auto-planner is the best reasoning fit rather than the first model). Clearing all
knobs back to defaults reproduces the pre-feature run exactly.

---

## Regression gate

```bash
cd tests && npx vitest run unit/combo-orchestrate.test.js unit/llm-stats-roles.test.js
cd .. && node tests/__baseline__/verify-no-regression.mjs
```

`tests/__baseline__/known-fails.txt` must not gain an entry. The existing call-order assertion
`["p/brain","p/w1","p/w2","p/w1","p/brain"]` in `tests/unit/combo-orchestrate.test.js:35` is the single
best signal that the default (no `assign` injected) path is untouched.
