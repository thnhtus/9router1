# Tasks: Skills Hub Upgrades

**Input**: Design documents from `specs/029-skills-hub-upgrades/` (spec.md, plan.md)

**Prerequisites**: plan.md ✅, spec.md ✅

**Tests**: Included per phase (constitution V requires verification); each phase must not regress the current baseline of 10 files / 38 tests.

**Organization**: Grouped by phase (A1 → A2 → B1 → B2 → C → D). Each phase ships independently.

## Path Conventions

Single Next.js project: `src/`, `tests/`, `specs/` at repository root.

---

## Phase 1: Foundational (shared by A1/A2)

**Purpose**: Version/backup infrastructure both update and merge rely on.

- [x] T001 Add `skillVersions` table + additive columns `lastCheckedAt`, `updateStatus` on `skillsHub` in `src/lib/db/schema.js`
- [x] T002 Add `skillVersionsRepo` (insert, listBySkill, latestForSkill, pruneToRetention) in `src/lib/db/repos/skillsHubRepo.js`
- [x] T003 Add backup helper `backupSkillDir(slug, reason)` / `restoreSkillDir(versionId)` under `DATA_DIR/skill-backups/` in `src/lib/skillsHub/store.js` (path-checked, size-limited), prune backupDir khi vượt retention
- [x] T004 [P] Add `reassignSkillInProfiles(dropId, keepId)` transaction in `src/lib/db/repos/skillProfilesRepo.js`
- [x] T005 [P] Add constants in `src/shared/constants/skills.js`: `SKILL_VERSION_RETENTION = 5`, `SKILL_UPDATE_CHECK_TTL_MIN = 10`, `SKILL_BUDGET_WARN_CHARS = 32000`, `SKILL_DEAD_DAYS_DEFAULT = 30`

**Checkpoint**: schema + repos + backup ready.

---

## Phase 2: User Story 1 - Update & versioning (Priority: P1) 🎯 MVP

**Goal**: Check remote for new versions, diff, apply with rollback, never clobber manual edits silently.

- [x] T006 Create `src/lib/skillsHub/updater.js` with `resolveRemoteSnapshot(skill)` reusing `parseSkillSourceUrl` + `fetchPublic` and importer limits (MAX_DEPTH/MAX_FILES/MAX_TOTAL_BYTES/timeout)
- [x] T007 Implement `checkUpdates({ slugs })` → per-skill `current | outdated | unreachable | modified`, writing `lastCheckedAt`/`updateStatus`; cache check < 10 min (`SKILL_UPDATE_CHECK_TTL_MIN`); không chạy nền, chỉ khi được gọi
- [x] T008 Implement `applyUpdate(slug, { force })` → validate remote (non-empty, frontmatter, size), backup, version record, `writeSkillContent`, update `sourceRef/contentHash/updatedAt`
- [x] T009 Implement `rollbackSkill(slug)` → restore previous version, record `rollback` version, update metadata; enforce retention 5 (xoá version + backupDir cũ nhất)
- [x] T010 Add `GET/POST` handlers in `src/app/api/skills-hub/updates/route.js` (`check | apply | rollback`), dashboard/CLI guard
- [x] T011 [P] Create `tests/unit/skills-hub-updater.test.js`: current/outdated/unreachable/modified (no force → no write), invalid content, rollback one and multiple steps
- [x] T012 [P] Create `SkillUpdatesCard.js` + wire into `SkillsHubClient.js` (badge, diff summary, confirm when modified)

**Checkpoint**: US1 fully testable via API + UI.

---

## Phase 3: User Story 2 - Merge duplicates (Priority: P1)

**Goal**: Compare two duplicates, choose keeper, merge resources, reassign profiles atomically.

- [x] T013 Implement `mergeDuplicatePair({ keepSlug, dropSlug, resourceDecisions })` in `src/lib/skillsHub/duplicates.js`: backup → copy chosen resources → `reassignSkillInProfiles` (enabled = OR theo profile) → `deleteSkillDir` + `pruneDeletedSkillLinks` → recompute report; restore on any failure
- [x] T014 Add `POST /api/skills-hub/duplicates/merge` route with validation (both exist, distinct)
- [x] T015 [P] Create `tests/unit/skills-hub-merge.test.js`: profile reassignment keeps enabled, resource conflicts, atomic rollback (mock delete throw), duplicate marks recomputed
- [x] T016 [P] Create `MergeDuplicateModal.js` (two-column compare, resource picker, destructive confirm) opened from `SkillsDuplicatesCard.js`

**Checkpoint**: all 5 current duplicate pairs can be resolved from the UI.

---

## Phase 4: User Story 3 - Context budget (Priority: P2)

**Goal**: Per-profile budget visibility, threshold warning (non-blocking), dead-skill report.

- [x] T017 Create `src/lib/skillsHub/budget.js`: `profileBudget(slug)` (totalChars, estTokens, enabledCount, topSkills, overThreshold @ `SKILL_BUDGET_WARN_CHARS`) and `deadSkills({ days })``
- [x] T018 Extend `GET /api/skills-hub/profiles/[id]` with `budget`; extend `GET /api/skills-hub/status` with `deadSkills`
- [x] T019 [P] Create `tests/unit/skills-hub-budget.test.js`: totals only enabled, threshold flag, dead skills with mocked pick stats
- [x] T020 [P] Create `ProfileBudgetCard.js` (progress bar, warning, heavy-skill list with quick disable) in Profiles tab

---

## Phase 5: User Story 4 - MCP adapter writes (Priority: P2)

**Goal**: Agent can create/update skills and ask for relevant picks; no delete.

- [x] T021 Add `create_skill`, `update_skill`, `pick_skills` tools to `SKILLS_TOOLS` in `src/lib/mcp/builtinAdapters.js` (slug validation, 200KB limit, update requires existing, update records a `manual-edit` version)
- [x] T022 [P] Extend `tests/unit/skills-hub-mcp-adapter.test.js`: happy paths + reject bad slug, too large, unknown slug, no delete tool exposed

**Checkpoint**: agent-managed skills without dashboard.

---

## Phase 6: User Story 5 - Trust & provenance (Priority: P3)

**Goal**: Show origin + trust level + executable-file warning before enabling.

- [x] T023 Implement `trustLevel(skill)` and `executableFiles(resources)` in `src/lib/skillsHub/store.js` (computed, not stored)
- [x] T024 Expose trust in `GET /api/skills-hub/skills/[id]` and show badge + warning in `SkillDetailDrawer.js`; one-time confirm when enabling a low-trust skill
- [x] T025 [P] Add unit cases to `tests/unit/skills-hub-store.test.js` for trust mapping and script detection

---

## Phase 7: User Story 6 - Browser E2E (Priority: P3)

**Goal**: Real dashboard flows covered on the running instance.

- [x] T026 Write E2E script (browser tool per project setup) against `http://127.0.0.1:20128`: registry render, import test skill, create profile with 2 skills + budget, harness dry-run sync, delete test skill *(implemented in `scripts/e2e-skills-hub.mjs`; all 8 steps passed 2026-12-30)*
- [x] T027 Report failing step with selector/step detail; clean up `e2e-` prefixed skills after run *(step/selector error wrapper + `finally` cleanup verified; `~/.agents/skills/` clean)*

---

## Dependencies

- Phase 1 blocks Phases 2, 3 (backup/versions) and partially 5 (update_skill version record).
- Phase 2 (A1) before Phase 5's `update_skill` versioning.
- Phases 4, 6, 7 independent of each other.
- Recommended order: 1 → 2 → 3 → 4 → 5 → 6 → 7.

## Verification per phase (constitution V)

1. `cd tests && npx vitest run unit/skills-hub-*.test.js unit/pi-skill-*.test.js unit/skill-pick-stats.test.js` → no regression of the 38-test baseline.
2. `npx eslint` on changed files.
3. Live check on `:20128` via CLI token (`x-9r-cli-token`) + browser UI.
4. Report verified vs not verified separately.

## Parallel opportunities

- T004/T005 together with T001-T003.
- Tests (T011, T015, T019, T022, T025) can be written in parallel with their UI counterpart.
- Phases 4 and 6 can run in parallel after Phase 3.
