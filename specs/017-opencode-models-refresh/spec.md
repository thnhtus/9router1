# Feature Specification: OpenCode Provider Model Refresh

**Feature Branch**: `017-opencode-models-refresh`
**Created**: 2026-12-09
**Status**: Draft
**Input**: User description: "kiểm tra và update lại models của provider opencode" (lên plan để làm)

## Context

The `opencode` provider (OpenCode Free / Zen lane) exposes a hard-coded, explicitly declared model list in its registry entry. Free-lane providers rotate models frequently: models get retired, renamed, or added, and non-chat models (image, embedding, TTS) must be declared explicitly because their endpoint format differs from chat models. A stale list means users either cannot see currently available free models, or can select a model that no longer works.

## User Scenarios & Testing

### Primary User Story

An operator using the router wants the OpenCode Free provider to offer exactly the models that upstream currently serves, with each model routed to the correct endpoint format, so that selecting any listed model produces a working request.

### Acceptance Scenarios

1. **Given** the upstream OpenCode model catalog is reachable, **When** the refresh is performed, **Then** the provider's declared model list matches the live catalog: no model is listed that upstream no longer serves, and no model upstream serves is missing.
2. **Given** a newly added upstream model, **When** it is added to the registry, **Then** its route format is explicit and correct (chat vs. non-chat, target format), and it is selectable in the dashboard.
3. **Given** a model upstream has retired, **When** the refresh is performed, **Then** it is removed from the declared list, and any provider quirks that referenced only that model are removed too.
4. **Given** the upstream catalog is unreachable or returns an unexpected shape, **When** the refresh runs, **Then** the existing registry stays unchanged and the reason is reported — no partial or guessed list is written.
5. **Given** the refreshed list, **When** an operator lists the provider's models through the local running instance, **Then** the served list equals the declared list.

### Edge Cases

- Upstream returns models that the free lane does not actually authorize (paid-only entries) — they must not be added to a `noAuth` provider.
- A model is served under a different display name than its id, or its id changes while the display name stays — id is authoritative.
- Catalog contains duplicate ids or entries with no `id` field — ignore malformed entries rather than emitting a broken model.
- Declared quirks keyed on a model id (e.g. an auto-tool-choice model list) that no longer exists must be cleaned up or the quirk silently stops applying.

## Requirements

### Functional Requirements

- **FR-001**: The system MUST compare the provider's declared model list against the live upstream catalog and report three sets: still valid, newly available, no longer served.
- **FR-002**: The declared list MUST be updated to be exactly the intersection of the upstream catalog and what the lane actually serves free of charge; retired models MUST be removed, new ones added.
- **FR-003**: Every non-chat model (image / embedding / speech / system-specific) MUST be declared with an explicit endpoint format rather than relying on the chat default.
- **FR-004**: Model display names MUST be human-readable and consistent with the naming pattern already used for the provider.
- **FR-005**: Provider-level quirks that reference individual model ids MUST stay consistent with the resulting list.
- **FR-006**: The refresh MUST NOT run when upstream is unreachable or returns an unusable payload; it MUST report the failure instead of writing anything.
- **FR-007**: The refreshed list MUST be verifiable against the running instance's model listing for that provider.
- **FR-008**: The change MUST NOT alter routing behaviour for models that remain in the list.

### Key Entities

- **Provider registry entry**: the provider's static description — identity, transport, quirks, and declared model list.
- **Model entry**: a model id, its display name, and (where non-chat) its explicit route format.
- **Upstream model catalog**: the live list the provider serves; the source of truth for the refresh.

## Success Criteria

### Measurable Outcomes

- **SC-001**: Declared model count equals the number of free-lane models in the live catalog (zero stale, zero missing).
- **SC-002**: 100% of non-chat models in the list route to their declared format, verified by a live request or endpoint-format check.
- **SC-003**: The model list served by the running instance matches the declared list with zero diff.
- **SC-004**: Every listed model can be selected and started in the dashboard without a validation error.
- **SC-005**: Performing the refresh twice in a row produces no further diff (idempotent).

## Assumptions

- The upstream catalog is queryable without credentials (the provider is an unauthenticated free lane); this is assumed true because the provider's existing model fetcher uses the same unauthenticated endpoint.
- "Free" means what the lane returns publicly; paid-only entries that upstream advertises but does not serve on the free lane are excluded.
- Existing transport-level behaviour (reasoning injection, streaming flags, headers) is out of scope unless a new model requires it.
- The provider's display name/category/identity does not change in this feature.
