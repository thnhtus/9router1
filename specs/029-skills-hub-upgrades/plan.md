# Implementation Plan: Skills Hub Upgrades

**Branch**: `029-skills-hub-upgrades` | **Date**: 2026-12-12 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/029-skills-hub-upgrades/spec.md`

## Summary

Nâng cấp Skills Hub (đã hoạt động đầy đủ trên instance `:20128`) theo 6 hướng, chia 4 phase độc lập có thể ship riêng:

- **Phase A (P1)** — Vòng đời skill: kiểm tra bản mới từ nguồn, diff, update có rollback; hợp nhất skill trùng lặp (hiện 5 cặp) chuyển tham chiếu profile an toàn.
- **Phase B (P2)** — Context budget theo profile (cảnh báo ngưỡng, skill "chết") và MCP adapter ghi (`create_skill`, `update_skill`, `pick_skills`).
- **Phase C (P3)** — Trust level / provenance và cảnh báo script.
- **Phase D (P3)** — Browser E2E cho các luồng chính.

Nguyên tắc: tái dùng schema và module hiện có (`sourceRef`, `contentHash`, `duplicates.js`, `harnessSync.pruneDeletedSkillLinks`, `skillPickStats`), không đổi mô hình store `~/.agents/skills` + symlink.

## Technical Context

**Language/Version**: JavaScript ESM (Node ≥ 22.5), Next.js 16 App Router

**Primary Dependencies**: better-sqlite3 / node:sqlite (qua `src/lib/db`), `confbox` (YAML frontmatter), `fetchPublic` (SSRF guard), vitest

**Storage**: SQLite tables `skillsHub` và `skillProfiles` (`src/lib/db/schema.js` L562-601) + filesystem store `~/.agents/skills/<slug>/` + manifest `.9router-skills-manifest.json` trong mỗi harness dir

**Testing**: `cd tests && npx vitest run unit/skills-hub-*.test.js` (baseline hiện tại: 10 file / 38 test xanh); browser E2E chạy trên instance đang hoạt động `http://127.0.0.1:20128` (không mở port mới)

**Target Platform**: macOS/Linux self-host, standalone Next.js server

**Project Type**: Web app (Next.js dashboard + API + proxy)

**Performance Goals**: kiểm tra update cho toàn bộ skill ngoài ≤ 30s với mạng bình thường; merge 1 cặp < 2s

**Constraints**: không đổi store layout; mọi fetch ngoài qua `fetchPublic()`; mọi thao tác ghi qua `resolveSkillDir()` + kiểm tra đường dẫn; API skills-hub yêu cầu CLI token/dashboard guard

**Scale/Scope**: 178 skill hiện tại, 8 harness, 1 profile

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- **I. Provider-Agnostic Engine** ✅ Không đụng `open-sse/`; toàn bộ thay đổi nằm trong `src/lib/skillsHub/`, `src/app/api/skills-hub/`, dashboard, `src/lib/mcp/builtinAdapters.js`.
- **II. Format Fidelity** ✅ Không đụng translator.
- **III. Fail-Open** ⚠️ Áp dụng: update/merge phải không bao giờ làm hỏng skill đang dùng; lỗi mạng chỉ đánh dấu trạng thái; adapter write trả lỗi có cấu trúc. Sẽ kiểm tra trong từng task.
- **IV. Config-Driven** ✅ Ngưỡng budget (N ngày, max chars) đưa vào constants `src/shared/constants/skills.js` hoặc settings, không hardcode rải rác.
- **V. Evidence-Verified Change** ⚠️ Mỗi phase phải: vitest xanh (không hồi quy 38 test hiện có), eslint sạch trên file đã sửa, và verify trực tiếp trên `:20128` (API status + UI) trước khi báo hoàn thành.

Gate: PASS với ghi chú III/V bắt buộc được kiểm ở từng task.

## Project Structure

### Documentation (this feature)

```text
specs/029-skills-hub-upgrades/
├── spec.md
├── plan.md
├── tasks.md
├── research.md       # quyết định kỹ thuật từng phase
├── data-model.md     # thay đổi schema (skillVersions + retention 5, lastCheckedAt/updateStatus)
└── checklists/
    └── requirements.md
```

### Source Code (repository root)

```text
src/lib/skillsHub/
├── store.js            # + writeSkillContent versioning hook, read skill meta
├── importer.js         # + resolveSourceRef(), fetchRemoteSkillSnapshot()
├── harnessSync.js      # re-use pruneDeletedSkillLinks khi merge
├── duplicates.js       # + mergeDuplicatePair()
├── updater.js          # NEW: checkUpdates(), applyUpdate(), rollbackSkill()
└── budget.js           # NEW: profileBudget(), deadSkills()

src/lib/db/repos/
├── skillsHubRepo.js    # + skillVersions repo, sourceRef update helpers
└── skillProfilesRepo.js# + reassignSkillInProfiles()

src/app/api/skills-hub/
├── updates/route.js    # NEW: GET check, POST apply, POST rollback
├── duplicates/merge/route.js  # NEW
├── profiles/[id]/budget/route.js # NEW (hoặc gộp vào profiles/[id])
├── skills/[id]/route.js    # Phase C: trust computed in response (no new column)

src/app/(dashboard)/dashboard/skills/
├── SkillsHubClient.js        # + tab Updates, badge
├── components/SkillUpdatesCard.js   # NEW
├── components/MergeDuplicateModal.js # NEW
├── components/ProfileBudgetCard.js  # NEW
└── components/SkillDetailDrawer.js   # + trust badge, version history

src/lib/mcp/builtinAdapters.js  # + create_skill, update_skill, pick_skills

tests/unit/
├── skills-hub-updater.test.js      # NEW
├── skills-hub-merge.test.js        # NEW
├── skills-hub-budget.test.js       # NEW
└── skills-hub-mcp-adapter.test.js  # mở rộng

tests/e2e/ (hoặc playwright config hiện có) # Phase D
```

**Structure Decision**: Giữ nguyên kiến trúc hiện tại (route group dashboard + lib/skillsHub + db repos). Không tạo service layer mới; mỗi năng lực là một module nhỏ trong `src/lib/skillsHub/` được route API và adapter MCP gọi chung.

## Phase breakdown

### Phase A1 — Update & versioning (P1)

**Schema** (thêm vào `src/lib/db/schema.js`):

```sql
skillVersions: {
  id TEXT PRIMARY KEY,
  skillId TEXT NOT NULL,
  reason TEXT NOT NULL,        -- 'install' | 'update' | 'rollback' | 'manual-edit'
  sourceRef TEXT,              -- snapshot nguồn tại thời điểm đó
  contentHash TEXT NOT NULL,
  files TEXT NOT NULL DEFAULT '[]',  -- [{ path, sha, bytes }] (không lưu full content)
  backupDir TEXT,              -- đường dẫn bản sao trong DATA_DIR/skill-backups/<id>/
  createdAt TEXT NOT NULL
}
```

`skillsHub` đã có `sourceRef`, `contentHash`, `updatedAt` → không cần cột mới. Thêm cột `lastCheckedAt TEXT` và `updateStatus TEXT` (`unknown|current|outdated|unreachable|modified`) qua migration additive.

**Module `updater.js`**:
- `resolveRemoteSnapshot(skill)` → tái dùng `parseSkillSourceUrl` + fetch qua `fetchPublic`, áp cùng giới hạn (MAX_DEPTH/FILES/BYTES/timeout) như importer.
- `checkUpdates({ slugs? })` → so `contentHash` remote vs local; nếu local hash ≠ hash lưu trong bản version gần nhất ⇒ `modified` (người dùng sửa tay).
- `applyUpdate(slug, { force })` → backup thư mục hiện tại vào `DATA_DIR/skill-backups/`, ghi version record, ghi nội dung mới qua `writeSkillContent` (giữ kiểm tra path), cập nhật `sourceRef/contentHash/updatedAt`.
- `rollbackSkill(slug)` → lấy version kế trước, restore thư mục + metadata, ghi version `rollback`.
- **Retention**: mỗi skill giữ 5 version gần nhất (constant cấu hình được `SKILL_VERSION_RETENTION`, mặc định 5); khi ghi version thứ 6, xoá bản cũ nhất kèm backupDir của nó. Rollback nhiều lần liên tiếp lùi đúng một bước mỗi lần trong phạm vi 5 bản.
- **Không kiểm tra nền**: chỉ `checkUpdates` khi người dùng yêu cầu; kết quả cache theo `lastCheckedAt` (không check lại trong 10 phút, `SKILL_UPDATE_CHECK_TTL_MIN`).

**API** `src/app/api/skills-hub/updates/route.js`:
- `GET` → `{ items: [{ slug, status, remoteHash, diffSummary }] }`
- `POST { action: "check" | "apply" | "rollback", slugs?, force? }`

**UI**: `SkillUpdatesCard.js` trong tab Registry (badge "N updates"), modal diff tóm tắt (dùng diff text đơn giản: file đổi + số dòng thêm/xoá), nút Update / Rollback có confirm khi `modified`.

**Tests** (`tests/unit/skills-hub-updater.test.js`): mock fetch nguồn; cases: current, outdated, unreachable, modified (không ghi đè khi không force), invalid content (rỗng/không frontmatter/lớn), rollback khôi phục đúng, rollback nhiều bước.

**Verify**: API GET trên `:20128` với token; sửa thử một skill cài từ URL local; vitest + eslint.

---

### Phase A2 — Merge duplicate (P1)

**Module**: mở rộng `duplicates.js`:
- `mergeDuplicatePair({ keepSlug, dropSlug, resourceDecisions })`
  1. Validate cả hai tồn tại và khác nhau; `resolveSkillDir` cho cả hai.
  2. Backup `dropSlug` (dùng chung backup dir của Phase A1).
  3. Copy resource được chọn giữ từ drop → keep (không ghi đè file đã có trừ khi user chọn).
  4. `reassignSkillInProfiles(dropId, keepId)` trong transaction SQLite: với mỗi profile, nếu có drop → thay bằng keep; trạng thái enabled của keep ở profile đó = OR của enabled(drop) và enabled(keep) (giữ bật nếu một trong hai đang bật).
  5. Xoá `dropSlug` qua `deleteSkillDir` + `pruneDeletedSkillLinks`.
  6. Recompute duplicate report.
- Nếu bất kỳ bước 2-5 lỗi → restore từ backup, xoá version record tạm, trả lỗi.

**API** `POST /api/skills-hub/duplicates/merge { keepSlug, dropSlug, resources? }`.

**UI**: `MergeDuplicateModal.js` mở từ `SkillsDuplicatesCard` — hai cột nội dung, chọn resource, nút Merge (destructive confirm).

**Tests** (`tests/unit/skills-hub-merge.test.js`): profile reassignment giữ trạng thái enabled, resource conflict, rollback khi lỗi giữa chừng (mock `deleteSkillDir` throw), duplicate marks recomputed.

---

### Phase B1 — Context budget (P2)

**Module `budget.js`**:
- `profileBudget(profileSlug)` → `{ totalChars, estTokens, enabledCount, topSkills: [{slug, chars}], overThreshold }`.
- `deadSkills({ days })` → từ `skillPickStats` + `pickStats` lịch sử, skill enabled nhưng 0 pick trong N ngày.

**Config**: `src/shared/constants/skills.js` thêm `SKILL_BUDGET_WARN_CHARS` (mặc định = 4 × `skillMaxChars` = 32000, cấu hình được) và `SKILL_DEAD_DAYS_DEFAULT = 30`.

**API**: mở rộng `GET /api/skills-hub/profiles/[id]` trả thêm `budget`; `GET /api/skills-hub/status` thêm `deadSkills` (đã có `pickStats24h`).

**UI**: `ProfileBudgetCard.js` trong tab Profiles: progress bar, cảnh báo vàng khi vượt ngưỡng, list skill nặng, toggle tắt nhanh.

**Tests** (`tests/unit/skills-hub-budget.test.js`): tính tổng đúng theo enabled, ngưỡng, dead skills với mock pick stats.

---

### Phase B2 — MCP adapter ghi (P2)

Mở rộng `SKILLS_TOOLS` trong `builtinAdapters.js`:
- `create_skill { slug, content }` → validate slug, size limit (200KB), ghi qua `writeSkillContent`, upsert registry.
- `update_skill { slug, content }` → chỉ skill đã tồn tại; ghi version `manual-edit` (dùng Phase A1).
- `pick_skills { query, topK? }` → gọi `pickSkillsEmbedding`/`pickSkillsLLM` với profile default, trả `[{ slug, reason }]` ngắn.
- Không có `delete_skill`.

**Tests**: mở rộng `skills-hub-mcp-adapter.test.js` cho các tool mới + từ chối slug xấu, quá lớn, không tồn tại.

---

### Phase C — Trust & provenance (P3)

**Module**: `trustLevel(skill)` trong `store.js`/`skillsHubRepo`:
- Map nguồn: `builtin` → high; `local` → medium; `github` → medium; `url` → low-medium; `ai` → low.
- `executableFiles(resources)` → phát hiện `.sh/.js/.py/.mjs` trong skill folder → giảm mức, gắn warning.
- Trust level được **tính tại chỗ** từ `sourceType` + resource (không thêm cột, không migration, không lưu lịch sử).

**API/UI**: hiển thị badge trong Detail Drawer; confirm một lần khi bật skill `low` đầu tiên cho profile (localStorage/server flag).

---

### Phase D — Browser E2E (P3)

Chạy trên instance đang hoạt động `:20128` bằng browser tool đã có trong môi trường (ego-browser/Playwright per project setup):
1. Mở `/dashboard/skills` → registry render ≥ số skill hiện có.
2. Import một skill test từ URL local.
3. Tạo profile mới, bật 2 skill, xem budget.
4. Sync harness (dry-run) → không lỗi.
5. Xoá skill test → registry giảm, link treo bị dọn.
Mỗi bước báo lỗi kèm selector/step cụ thể.

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| Bảng `skillVersions` mới | Cần lịch sử + rollback nhiều bước, diff | Chỉ lưu 1 backup file: không rollback nhiều lần, không biết "modified" so với bản nào |
| Module `updater.js` riêng | Update logic dùng chung API + MCP + tests | Nhét vào importer.js (550 dòng) làm module quá tải và khó test |

## Risks

- **Rate limit GitHub** khi check nhiều skill → cache `lastCheckedAt` (vd. không check lại trong 10 phút), gom request, báo rõ lỗi.
- **Diff file lớn** → chỉ trả diff tóm tắt (file + số dòng), không trả full patch qua API.
- **Merge sai profile** → transaction SQLite + test reassignment kỹ; backup trước khi xoá.
- **Update ghi đè sửa tay** → bắt buộc `force` khi hash local khác hash version gần nhất.
- **E2E phụ thuộc dữ liệu thật** → tạo/xoá skill test với prefix `e2e-`, dọn sau khi chạy.

## Execution order

A1 → A2 (cùng bảng versions/backup) → B1 → B2 (dùng version từ A1) → C → D.

Mỗi phase là một PR/commit riêng, có thể dừng sau bất kỳ phase nào và vẫn có giá trị.

## Verification (per constitution V)

Mỗi phase:
1. `cd tests && npx vitest run unit/skills-hub-*.test.js unit/pi-skill-*.test.js unit/skill-pick-stats.test.js` → không hồi quy 38 test hiện có.
2. `npx eslint` trên file đã sửa.
3. Verify trực tiếp trên `:20128`: gọi API bằng CLI token (`x-9r-cli-token` sinh từ `~/.9router-dev/machine-id` + `auth/cli-secret`), mở UI bằng browser.
4. Báo cáo tách rõ "đã verify" vs "chưa verify".
