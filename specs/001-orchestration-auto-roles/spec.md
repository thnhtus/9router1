# Feature Specification: Orchestration Auto-Role Assignment

**Feature Branch**: `001-orchestration-auto-roles`

**Created**: 2026-12-04

**Status**: Clarified — Implemented (Verification & Issue Sync Pending)

**Input**: User description: "trong 9router1 có orchestrator model chưa … tự động dán nhãn (auto-label), chia roles dựa trên ranking của LLM" — i.e. remove the manual step of tagging every model with a role, and let orchestration choose which model answers which subtask based on public benchmark ranking rather than the planner's guess.

## Context

Today a user who wants role-aware routing must hand-type a role for each model in the Model Statistics view, and the orchestration strategy uses those roles only as free-text hints pasted into the planner prompt. The planner then names a worker per subtask by intuition. Two consequences:

- Setting up a multi-model combo is manual work proportional to the number of models.
- A cheap general model can end up answering a hard coding subtask, because nothing enforces the ranking that the product already computes.

The product already knows, per model, its percentile rank per capability category, a fit score per difficulty band, and a price tier. This feature turns that existing knowledge into labels and into assignment decisions.

## Clarifications

### Session 2026-12-06

- Q: Should unknown-priced models receive the `cheap-fast` label? → A: No; `cheap-fast` is restricted to known `free` or `cheap` tiers, while unknown-priced models remain assignment-eligible when no cheaper eligible worker exists.
- Q: What is the catalog freshness window before ranking-driven assignment degrades? → A: 7 days (`CATALOG_FRESH_MS = 7 * 86400000 ms`); when the catalog is absent or stale, assignment degrades transparently to legacy planner-proposed ordering with zero extra latency.
- Q: How does restoring a suppressed auto-label behave? → A: Suppressing removes auto labels and blocks re-derivation on refresh; restoring immediately recomputes and surfaces eligible auto labels from the current catalog (verified in commit `275e9dee`).
- Q: How is an unset orchestration planner chosen and surfaced in the UI? → A: It auto-selects the highest-fit `reasoning` model in the combo (else highest-fit catalogued model, else first worker) and displays `"Auto — <model>"` on the combo card alongside stale-ranking warnings.
- Q: Which combo strategies use role-aware auto-assignment in v1? → A: `orchestrate` strategy only; `fusion` and `smart` strategies keep existing roster selection and are out of scope for v1. Unit tests live in `tests/unit/llm-stats-auto-roles.test.js` and `tests/unit/combo-orchestrate.test.js`.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Models label themselves from ranking (Priority: P1)

A user connects several providers and opens the Model Statistics view. Without typing anything, every model listed there already carries one or more capability labels, each showing whether it was derived automatically or entered by hand. The user can start using role-aware routing immediately.

**Why this priority**: Everything else depends on labels existing. Without automatic labelling the feature delivers nothing, and the manual data-entry cost is the single biggest reason the current role system goes unused.

**Independent Test**: Connect a fresh install with zero saved roles, trigger one ranking refresh, and confirm every model that appears in the ranking catalog carries at least one label without any user input. Delivers value on its own: role-aware routing becomes usable, and the dashboard stops showing empty role fields.

**Acceptance Scenarios**:

1. **Given** a model that ranks in the top 10% of the catalog for coding and is priced in the free or cheap tier, **When** ranking data is refreshed, **Then** the model is labelled both `coding` and `cheap-fast`, and both labels are marked as automatic.
2. **Given** a model that ranks mid-pack in every category, **When** ranking data is refreshed, **Then** the model is labelled `chat` and `cheap-fast` (if its price tier qualifies) but not `coding`, `reasoning` or `agent`.
3. **Given** a model the user previously labelled `reasoning` by hand, and a refresh that would derive `coding`, **When** the refresh completes, **Then** the user's `reasoning` label is still present and still marked as manual, and `coding` appears as an additional automatic label.
4. **Given** a model that is configured in the app but absent from the ranking catalog, **When** the refresh completes, **Then** that model is left with no automatic labels and is explicitly shown as "not ranked" rather than silently mislabelled.
5. **Given** refreshed ranking data that no longer supports a model's previous automatic label, **When** the refresh completes, **Then** that automatic label is removed; manual labels are never removed by a refresh.

---

### User Story 2 - Orchestration assigns subtasks by ranking (Priority: P2)

A user runs an orchestration combo of five models spanning free and premium tiers. The request is decomposed into subtasks. Each subtask is answered by the model that is both labelled for the required capability and ranks highest for the difficulty involved, subject to the price tier the subtask justifies. A cheap general model is no longer sent a hard refactor while an expensive coding specialist sits idle.

**Why this priority**: This is the actual user-visible benefit of labelling. Story 1 alone produces correct data on a screen; Story 2 converts it into better answers and lower cost.

**Independent Test**: Run one orchestration request against a combo whose models have clearly different coding ranks, with a prompt that decomposes into at least one code-heavy subtask. Confirm the code-heavy subtask is answered by the highest-ranked coding model in the combo, not by the first-listed model.

**Acceptance Scenarios**:

1. **Given** a combo containing one top-10% coding model and one mid-pack general model, **When** a subtask requires code and the ranking data is available, **Then** the coding model answers it.
2. **Given** the same combo, **When** a subtask is conversational and cheap to satisfy, **Then** a model in the free or cheap price tier answers it rather than the premium specialist.
3. **Given** a subtask whose required capability has no matching labelled worker, **When** assignment runs, **Then** the request still completes, falling back to the planner's stated worker and then to an even distribution across workers, and no request fails because of assignment.
4. **Given** two workers with equal fit for the same capability, **When** several subtasks need that capability, **Then** the subtasks are spread across both rather than all landing on the first one.
5. **Given** ranking data is unreachable or stale beyond its freshness window, **When** orchestration runs, **Then** behaviour is identical to the previous release (planner names the worker) and the run is not failed or slowed beyond the normal planner timeout.
6. **Given** no planner is configured for the combo, **When** orchestration runs, **Then** the highest-fit reasoning model in the combo is used as planner instead of the first-listed model.

---

### User Story 3 - Every assignment is explainable (Priority: P3)

After a request completes, the user opens the request detail and sees, per subtask, which model answered, which labels and rank figures justified that choice, and whether the planner's own suggestion was overruled. The same view lets the user correct the outcome by changing a model's labels.

**Why this priority**: Without this, the assignment looks random and users will distrust or disable it. Being able to see and correct the reasoning is what makes automatic assignment acceptable.

**Independent Test**: Run a request through a two-model combo, open its detail, and confirm every subtask row states the assigned model, the label used, the rank percentile, and whether the planner's pick was accepted or overruled.

**Acceptance Scenarios**:

1. **Given** a completed orchestration request, **When** the user opens the request detail, **Then** each subtask shows the assigned model, the capability label that drove the choice, and whether the choice was planner-proposed or ranking-driven.
2. **Given** a subtask where the planner proposed a different worker than ranking selected, **When** the user reads the detail, **Then** the overruled proposal and the reason for overruling are both visible.
3. **Given** the user removes an automatic label from a model in the Model Statistics view, **When** the label is removed, **Then** the change is reflected in the next orchestration run and the next refresh does not re-add it until the user explicitly restores automatic labelling for that model.
4. **Given** the user views a model row, **When** they inspect it, **Then** they can distinguish automatic labels from manual ones without opening any secondary dialog.

---

### User Story 4 - Orchestration knobs are reachable (Priority: P4)

A user configuring a combo can see and change how many subtasks are allowed, whether a review round runs, and the planner and worker time budgets, instead of relying on defaults that only exist in code.

**Why this priority**: Ranking-driven assignment makes orchestration worth tuning; leaving the knobs hidden keeps the improved behaviour out of reach for anyone who wants fewer subtasks or a faster timeout.

**Independent Test**: Open a combo's configuration, change the maximum subtask count, save, and confirm the next request respects the new limit.

**Acceptance Scenarios**:

1. **Given** a combo using orchestration, **When** the user opens its configuration, **Then** the maximum number of subtasks is visible with its default value, along with review rounds and planner and worker time budgets.
2. **Given** the user lowers the maximum subtask count, **When** the next request decomposes into more subtasks than allowed, **Then** no more than the configured number are executed and the extra work is folded into the permitted subtasks rather than dropped silently.
3. **Given** the user leaves every knob untouched, **When** a request runs, **Then** today's defaults apply and no behaviour change occurs.

---

### Edge Cases

- **Ranking source unavailable on first run**: a brand-new install with no cached ranking data. Combo must still work with today's behaviour and the UI must say labelling is pending, not that it failed.
- **Catalog and provider list do not overlap**: none of the user's models appear in ranking. All models show "not ranked"; assignment falls back to planner picks; no error surface.
- **Every model is labelled identically**: assignment degenerates to even distribution. Acceptable and must not error.
- **Fewer workers than subtasks**: multiple subtasks share one worker. The assignment must still prefer fit over spread.
- **Planner returns a capability name outside the closed vocabulary**: treated as "no requirement", falling back to the planner's named worker. Must not fail the plan parse.
- **A model's ranking changes mid-combo-run**: the run uses the snapshot taken at plan time; a later refresh must not change an in-flight request.
- **User deletes all labels on a model, including automatic ones**: the model becomes assignable only by planner choice and round-robin, never by ranking, until automatic labelling is restored for it.
- **Tied rank percentiles**: tie broken by price tier (cheaper first) so cost never loses a genuine tie.
- **Single-model combo**: orchestration must keep working, with the single model as planner, worker and synthesiser.

## Requirements *(mandatory)*

### Functional Requirements

#### Automatic labelling

- **FR-001**: System MUST derive capability labels for every configured model that also appears in the ranking catalog, with no user input and no per-model setup step.
- **FR-002**: Every capability label MUST come from a closed vocabulary: `coding`, `reasoning`, `agent`, `chat`. An additional `cheap-fast` label MAY be attached based on price tier, not on capability.
- **FR-003**: System MUST attach a capability label only when the model's category rank places it in the top 10% of the ranking catalog for that category.
- **FR-004**: System MUST attach `chat` to any ranked model that does not qualify for a stronger capability label, so that no ranked model is ever unassignable.
- **FR-005**: System MUST attach `cheap-fast` only to models whose price tier is known to be free or low-cost. A model whose price is unknown MUST NOT be labelled `cheap-fast`, but MUST remain eligible for assignment when no cheaper eligible worker exists.
- **FR-006**: System MUST cap a model at three labels so that assignment stays unambiguous.
- **FR-007**: Automatic labels and user labels MUST be stored and displayed as distinct sources; the effective label set is their union.
- **FR-008**: User labels MUST never be created, modified, or deleted by any automatic process.
- **FR-009**: Automatic labels MUST be recomputed whenever ranking data is refreshed, and labels no longer supported by the data MUST be withdrawn.
- **FR-010**: A model absent from the ranking catalog MUST be marked "not ranked", MUST receive no automatic capability label, and MUST NOT be selected by ranking at assignment time.
- **FR-011**: A user MUST be able to suppress automatic labelling for a single model and later restore it, without affecting other models.

#### Ranking-driven assignment

- **FR-012**: The orchestration planner MUST state, per subtask, a required capability drawn from the same closed vocabulary, and MUST be permitted to state none.
- **FR-013**: System MUST select a worker for each subtask by matching the required capability, then ranking fit for the subtask's difficulty, then price tier.
- **FR-014**: Worker eligibility MUST respect a price ceiling for subtask difficulty: low-difficulty subtasks MUST NOT consume premium-tier workers while a cheaper eligible worker exists.
- **FR-015**: When no eligible worker matches the required capability, System MUST fall back in this order — the worker the planner named, then even distribution across workers — and MUST NOT fail the request.
- **FR-016**: When several eligible workers tie on fit, System MUST prefer the cheaper one, then the one serving fewer subtasks in the current run.
- **FR-017**: System MUST pin the ranking snapshot used for assignment at plan time so an in-flight request is unaffected by a concurrent refresh.
- **FR-018**: When no planner is configured for a combo, System MUST use the highest-fit reasoning-capable model in that combo as planner.
- **FR-019**: When ranking data is unavailable or older than its freshness window, System MUST behave exactly as the previous release and MUST NOT delay the request beyond the normal planner timeout.
- **FR-020**: Assignment logic MUST be side-effect free and MUST NOT mutate the request body, the combo definition, or stored labels.

#### Explainability

- **FR-021**: Each orchestration run MUST record, per subtask, the assigned model, the capability label applied, the rank figure used, and whether the planner's proposal was accepted or overruled.
- **FR-022**: The request detail view MUST surface those assignment records per subtask, including the overrule reason when applicable.
- **FR-023**: The Model Statistics view MUST show, per model, the effective labels with their source, the rank percentile per capability category, and the fit score per difficulty band.
- **FR-024**: The Model Statistics view MUST let a user add, remove, or replace a model's labels without leaving the view.
- **FR-025**: Any control whose outcome depends on ranking data must state on the surface why it is unavailable (for example "not ranked yet — refresh ranking"), not only in a hover tooltip.

#### Configuration

- **FR-026**: Combo configuration MUST expose the maximum subtask count, the number of review rounds, planner time budget, worker time budget, and a heartbeat-keepalive option for workers, each showing its default.
- **FR-027**: Combo configuration MUST show the effective planner for a combo, including the case where none is explicitly chosen.
- **FR-028**: Leaving every configuration value untouched MUST produce today's behaviour exactly.

### Key Entities

- **Model Profile**: one per configured model. Holds the model's identity, its rank percentile per capability category, its fit score per difficulty band, its price tier, and its ranking freshness timestamp.
- **Label**: a single capability or price descriptor. Attributes: name (from the closed vocabulary), source (automatic or user), and the profile it belongs to. A profile has at most three effective labels.
- **Label Suppression**: a per-profile flag recording that the user turned off automatic labelling for that model.
- **Assignment Record**: the outcome of one subtask in one orchestration run. Attributes: subtask identity, required capability, assigned model, capability label applied, rank figure used, planner's proposed model, and the resolution (accepted / overruled / fell back).
- **Combo Tuning**: per-combo orchestration settings — maximum subtasks, review rounds, planner and worker time budgets, keepalive preference — each with an effective value and the default it falls back to.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: After a single ranking refresh on a fresh install, 100% of models that appear in both the user's provider list and the ranking catalog carry at least one label, with zero manual entries.
- **SC-002**: A user can go from "no labels anywhere" to a fully labelled, usable orchestration combo in under one minute using one action.
- **SC-003**: In a combo of at least three models spanning two price tiers, at least 90% of code-heavy subtasks are answered by a model labelled `coding` and ranked in the top 10% for that category.
- **SC-004**: A user can determine why a specific model answered a specific subtask within 10 seconds, from the request detail alone, without consulting logs or configuration.
- **SC-005**: Zero user-entered labels are lost or altered across 100% of automatic refreshes, including refreshes where the derived label contradicts the user label.
- **SC-006**: Orchestration success rate and latency are unchanged (no more than the pre-existing variance) when ranking data is unavailable, compared with the previous release.
- **SC-007**: Fewer than 5% of orchestration subtasks require the user to manually reassign a worker after seeing the result.
- **SC-008**: Every exposed tuning knob is discoverable from the combo configuration view without a code change, a database edit, or documentation lookup.
- **SC-009**: No orchestration request fails as a consequence of labelling or assignment data being incomplete, contradictory, or stale.

## Assumptions

- The existing ranking source (an external public model-benchmark catalog plus a locally cached copy) is the authoritative input for rank percentiles and stays available; when it is not, the feature degrades to today's behaviour rather than substituting another source.
- "Top 10%" is measured within the ranking catalog as a whole, matching how percentile ranks are already expressed in the product.
- The price-tier ladder already in use (free / cheap / mid / premium / unknown) is reused unchanged; `cheap-fast` depends on it and treats `unknown` as *not* cheap (FR-005), while assignment still admits `unknown` where the level's ladder allows it.
- Difficulty bands remain two (everyday and hard), so fit scores continue to be expressed as two numbers per model.
- Labels are a routing aid, not a guarantee: a user may still overrule any assignment by choosing the planner or by relabelling models.
- Role-aware behaviour applies to the orchestration strategy only. The fusion and smart-level strategies keep using roster selection as today, and may reuse labels in a later feature.
- Reviewing rounds, when enabled, continue to be capped at the existing maximum; this feature exposes the setting, it does not raise the ceiling.
- Users are technical operators who already run the app locally; no onboarding flow, permissions model, or multi-tenant separation is introduced.
- Usage history older than seven days is not used for tuning or assignment; it remains available for reporting.
