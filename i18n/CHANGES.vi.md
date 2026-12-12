# Nhật ký thay đổi — Các feature local của 9router1

Nhật ký ghi lại mọi feature được làm thêm trên nền 9Router gốc trong repo này.
Release notes của upstream nằm ở [`CHANGELOG.md`](../CHANGELOG.md); file này chỉ ghi công việc local.
Mới nhất trước, gom theo ngày (từ `git log` + `specs/`).

Chú thích: `spec` = feature spec trong `specs/<NNN>-…/` · `docs` = tài liệu thiết kế trong `docs/`

[English](../CHANGES.md) • [Tiếng Việt](./CHANGES.vi.md) • [中文](./CHANGES.zh-CN.md) • [日本語](./CHANGES.ja-JP.md) • [Português (Brasil)](./CHANGES.pt-BR.md) • [Русский](./CHANGES.ru.md) • [ไทย](./CHANGES.th.md) • [فارسی](./CHANGES.fa_IR.md) • [Indonesia](./CHANGES.id-ID.md) • [Español](./CHANGES.es.md) • [Français](./CHANGES.fr.md)

> Bản tiếng Anh là bản gốc (canonical). Các bản dịch chỉ là bản mirror trong
> `i18n/CHANGES.<locale>.md` và có thể chậm hơn bản gốc.

---

## 2026-12-12

- **Nâng cấp hiệu năng Code Mode** (`spec 028`) — cache server record theo từng run trong `hubManager.ensureConnected`, cấu hình được độ song song (`MCP_CODE_MODE_MAX_CONCURRENCY`, mặc định 4) và rate limit (`MCP_CODE_MODE_RUNS_PER_MIN`, mặc định 20). Đã kiểm chứng: gọi MCP song song vốn đã hoạt động; chi phí nằm ở việc đọc DB mỗi lần gọi, không phải sandbox.
- **Hybrid storage offload sang Supabase REST** (`spec 027`) — các repo nặng (request details, usage, memories…) chuyển sang backend Supabase REST với fallback SQLite, sau đó thêm read path và REST fallback cho các repo nặng còn lại. Chọn backend ở `src/lib/db/storageBackend.js` (Postgres > Supabase REST > SQLite).
- **Provider list** — danh sách provider phía client dùng page size mặc định cố định.

## 2026-12-11

- **Nâng cấp Combo exclusion** (`spec 026`) — loại trừ model theo từng combo; badge đếm ngược bench trên card combo.
- **Xử lý lỗi & độ bền của Combo** (`spec 023`).
- **OAuth tập trung cho MCP Hub** (`spec 025`) — Hub OAuth là mặc định cho server OAuth MCP mới, Direct OAuth giữ làm chế độ opt-in; test kết nối từng server.
- **CommandCode** — list/sync model từ catalog công khai, pin context limit của free tier, chặn `maxOutput` quảng cáo ở 200k (giới hạn zod của upstream).
- **SSE** — unwrap tool arg theo schema, timeout keepAlive phía server.
- **Build** — import tuỳ chọn `pg` / langgraph được đánh dấu `webpackIgnore`.

## 2026-12-10

- **Chiến lược Combo Plan–Execute** (`spec 020`) — chế độ auto để model brain lập kế hoạch trước khi worker thực thi; response cache được bỏ qua cho các lượt planner/worker nội bộ, tách `reasoning_content`.
- **Lưu trữ dual-store** (`spec 022`) — state stateless lưu vào DB, routing tuỳ chọn sang Postgres data-plane qua `DATABASE_URL`.
- **Sync models cho provider** (`spec 024`) — nút "Sync models" cho từng provider.
- **Provider OpenTyphoon** với các model free tier.
- **Sửa live queue** — chặn đệ quy workflow-selector, dọn các run pending/agent cũ.

## 2026-12-09

- **Tự động hoá workflow từ chat** (`spec 021`) — workflow được expose như virtual model và kích hoạt từ chat message.
- **CLI Agents** (`spec 020`) — runner `pi` cùng pipeline nhiều bước model + CLI.
- **Pre-check context limit cho Combo** (`spec 018`) — kiểm tra context limit trước khi dispatch, học giới hạn từ lỗi 400.
- **An toàn semantic cache** (`spec 019`) — cache tách theo `systemHash`, sửa false-hit sau khi câu "hi" khớp nhầm entry.
- **SSE tự phục hồi** — tự tiếp tục response bị cắt/hỏng và tool call bị leak; phát hiện danh sách file trơn, text xen kẽ, vòng lặp; tăng số hop tiếp tục.
- **Providers** — thêm Zro, refresh catalog Ollama, sync danh sách OpenCode Free với catalog live, sửa transport Vertex AI Express, fallback env `pi` cho child process.
- **UI Usage** — tích hợp và chỉnh tab agents dashboard; ổn định layout Recent Requests.
- **Embeddings** — bỏ `encoding_format: float` mặc định cho Voyage AI.

## 2026-12-08

- **Response Cache v3/v4** (`spec 013`–`016`) — analytics tiết kiệm prompt cache, scope cross-provider và global, semantic cache, Redis L2, route rules, pattern masking.
- **Delegation v2** (`spec 012`) — guardrails chủ động (loop-breaker nudge, auto-escalation), kiểm tra lệnh shell, hash lỗi chuẩn hoá, phân loại theo intent.
- **Hợp nhất Model Agents + Delegation** (`spec 011`) — tương quan theo run, view chi tiết, UI dạng tab, bảng scan và tool trace với `callId`/mode/action/`errorHash`.
- **Mở rộng Quota tracker** (`spec 006`–`009`) — theo dõi quota fallback, budget theo connection, spec mở rộng nguồn.
- **BytePlus** — endpoint `/api/v3` và catalog model live.

## 2026-12-07

- **Response Cache v2** (`spec 005`) — replay streaming, SQLite L2, singleflight, header điều khiển cache, thống kê token/cost tiết kiệm, ổn định prompt cache.
- **Thông báo lỗi** — unwrap message lỗi JSON bị escape từ upstream qua `extractUpstreamMessage`.
- **Kado** có `safety_identifier` ổn định cho key thương mại.

## 2026-12-06

- **Response cache** (`spec 003`) — opt-in, fail-open, kèm bộ test Vitest.
- **Combo auto-block** (`spec 002`) — bench member lỗi theo loại error, sắp xếp fallbackPool, khôi phục health 1 click, audit event 30 ngày.
- **OAuth 2.1 client cho MCP Hub** (`spec 004`) phục vụ Code Mode.
- **Code Mode** khởi đầu: sandbox WASM QuickJS chạy trong child process, hỗ trợ TypeScript.
- **Độ bền Combo** — failover model bị deprecate (410 `ModelDeprecated`), bỏ system-reminder bị leak, failover khi harness context bị echo.

## 2026-12-03 → 2026-12-05

- **Skills Hub** (`docs/skills-hub/`) — hub tập trung, `~/.agents/skills` là canonical store duy nhất, sync symlink sang mọi harness, profiles, phát hiện skill trùng, MCP adapter `9router-skills`.
- **Code Mode M2** (`docs/code-mode/`) — `run_code` trong sandbox, auth upstream uỷ quyền, báo cáo resource và API surface, SDK `@9router/code-mode-client`.
- **Auto-role cho orchestration** (`spec 001`) — role model tự suy ra từ stats và gán cho orchestration của combo.

## 2026-11-28 → 2026-12-02

- **Model Agents** tracking từng request thời gian thực trên agent graph, tự track chat request thật.
- **Prompt Instructions** trang quản lý riêng với attribution request theo từng instruction.
- **Web Fetch & Search** provider trên dashboard; audit reply của web mirror.
- **Gemini Web** provider với xử lý response native, converter format, browser đi qua proxy, chuỗi fallback context + judge.
- **Copilot** danh sách model live được gate theo entitlement của account.
- **Token saver** gộp các lượt history cũ khi prompt vượt context budget.
- **Open-SSE services** cập nhật (phát hiện & chuẩn hoá wall, quota fallback, empty failover).
- Fix: budget key-limit đọc từ key đang dùng, chặn model id null trong `/v1/models`, dọn `function_call_output` mồ côi, tự tiếp tục reply bị cắt, retry session H2 hỏng của OpenCode.

---

## Danh mục spec feature

Mỗi spec đánh số trong `specs/` tương ứng một entry ở trên:

| Spec | Feature |
| --- | --- |
| 001 | Auto-role cho orchestration |
| 002 | Combo auto-block model lỗi |
| 003 | Response cache tự động |
| 004 | MCP Hub OAuth client tích hợp |
| 005 | Nâng cấp Cache v2 |
| 006 | Mở rộng Quota tracker |
| 007 | Bounded agent delegation |
| 008 | Theo dõi quota fallback |
| 009 | Mở rộng nguồn quota |
| 010 | Triển khai i18n đầy đủ |
| 011 | Hợp nhất Model Agents & Delegation |
| 012 | Delegation v2 guardrails chủ động |
| 013 | Tab Cache & Response Cache v3 |
| 014 | Scope cache cross-provider & global |
| 015 | Cache request có tools & prompt anchor |
| 016 | Cache v4 (semantic, route rules, masking, Redis L2) |
| 017 | Refresh model OpenCode |
| 018 | Pre-check context limit cho Combo |
| 019 | An toàn semantic cache |
| 020 | Pipeline workflow agent |
| 021 | Tự động hoá workflow từ chat |
| 022 | Lưu trữ dual-store |
| 023 | Xử lý lỗi & độ bền Combo |
| 024 | Tự đồng bộ model provider |
| 025 | OAuth tập trung MCP Hub |
| 026 | Nâng cấp Combo exclusion |
| 027 | Hybrid storage offload |
| 028 | Nâng cấp hiệu năng Code Mode |

---

Bản dịch: [`i18n/CHANGES.*.md`](./) — muốn thêm ngôn ngữ, copy `CHANGES.md` thành
`i18n/CHANGES.<locale>.md`, dịch nó, rồi thêm vào switcher phía trên.
