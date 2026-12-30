# Tasks: Provider Models Auto-Sync

**Feature**: [spec.md](spec.md) · **Plan**: [plan.md](plan.md)

## Phase 1 — Server

- [x] T001 Refactor `GET /api/providers/[id]/models` body into `resolveConnectionModels(connection)` (no behavior change).
- [x] T002 Add `POST /api/providers/[id]/models` that resolves the live catalog, upserts new chat models into the custom-model store (`addCustomModel`), returns `{ added, updated, skipped, total, warning? }`.
- [x] T003 Preserve user data: never delete aliases, disabled ids, or existing custom rows; skip static-catalog ids and non-chat ids.
- [x] T004 Empty/failed upstream answer returns `unchanged: true` + warning instead of clearing the list.
- [x] T005 Per-connection in-flight lock (`SYNC_IN_FLIGHT`) → second call returns `409 { inProgress: true }`.
- [x] T006 Normalize ids that carry a provider prefix (`qoder/…`, `nous/…`) before storing.

## Phase 2 — Frontend

- [x] T007 Add `syncingModels` state + `handleSyncModels()` to the provider detail page.
- [x] T008 Add **Sync models** button to the *Available Models* card header; disabled + spinner while syncing.
- [x] T009 Button only renders when the provider has an active connection (avoids unsupported/no-connection dead ends).
- [x] T010 Refetch custom models and report `{added, updated, failed, warning}` after the sync.
- [x] T011 Surface the first server error message in the result alert (auth/support failures are actionable).

## Phase 3 — Verification

- [x] T012 `npx eslint` clean on both touched files.
- [x] T013 `npx next build` succeeds.
- [x] T014 Manual check on the running dev/prod instance: button visible, spinner, result alert, no data loss *(Playwright verified 2026-12-30 on `/dashboard/providers/chutes`: button visible, `POST /models` 200 added 42 models, alert `"Added 42 models"`)*.
- [x] T015 Manual check for an unsupported provider: error message names the reason, list unchanged *(Playwright verified 2026-12-30 on `/dashboard/providers/tavily`: `POST /models` 400 `Provider tavily does not support models listing`, alert surfaced reason, list unchanged)*.

## Notes

- Sync persists into the same `customModels` store used by *Add Model*, so synced entries are editable/deletable and appear in combos & the model selector immediately.
- Restarting the running instance on port 20128 is required for the new `POST` handler to be served (production build).
