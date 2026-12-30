# Đánh giá lại 049 — Vì sao không thể đổ hết lên Supabase free 500MB và hướng đi thay thế

**Ngày đánh giá**: 2026-12-30 (~11:20 ICT)
**Người thực hiện**: Crux-alpha (phiên đánh giá lại theo yêu cầu owner)
**Phạm vi**: `specs/049-postgres-storage-offload/` + số liệu đo trực tiếp trên DB live (chế độ read-only) và health endpoint đang chạy trên port **20128** (PID 95756).
**Tuyên bố an toàn**: Trong lượt đánh giá này **không** có lệnh ghi/xóa/VACUUM/migration nào vào DB, **không** đọc `.env`, **không** kill process hay mở port mới. Mọi con số dưới đây đến từ truy vấn `sqlite3 -readonly`, `dbstat`, `PRAGMA`, `GET /api/health`, DNS và tài liệu công khai.

---

## 1. Kết luận ngắn (TL;DR)

1. **Tiền đề của plan cũ không khả thi trên Supabase free.** Plan 049 giả định chuyển ~1.6–2.1GB dữ liệu nặng từ SQLite sang Supabase Postgres, nhưng Supabase free chỉ có **500MB database** (+1GB object storage tách riêng), project **bị pause sau 7 ngày không hoạt động** và **không có backup tự động**. Riêng bảng `requestDetails` trong SQLite đã chiếm **~1.29GB on-disk / 1.22GB JSON** — **một mình gấp ~2.4 lần toàn bộ dung lượng database free**. Tổng phần nặng cần chuyển (~2.2GB allocated) gấp **~4.4 lần** quota, chưa kể index Postgres và dữ liệu phát sinh mới.

2. **Ngay cả khi không chuyển dữ liệu cũ, dòng dữ liệu live dưới workload swarm của owner cũng sẽ làm đầy 500MB trong thời gian ngắn.** Ngày 2026-12-29, chỉ 500 row `requestDetails` của provider `commandcode` đã nặng **1.22GB (trung bình 2.44MB/row)** trong ~8 giờ. Chính sách retention hiện tại (tối đa 1000 row) nếu tái diễn dạng payload này cần tới ~2.4GB; kể cả hạ về mặc định code 200 row thì vẫn ~240–480MB cho riêng một bảng. `modelAgentRuns` ngày swarm nặng nhất ~20MB text/ngày × 30 ngày retention ≈ 600MB; `usageHistory` 90 ngày ≈ 150–190MB. Mức retention trong spec tự thân đã không vừa 500MB.

3. **Bulk migration đã dừng không chỉ vì throttle — mà vì đích không chứa được.** Theo `verification.md`: `requestDetails` mới copy ~25/1000, `modelAgentRuns` 0/69.582, `usageHistory` 0/614.792; các bảng nhỏ/vừa đã copy xong. Không có cleanup/VACUUM nào chạy; SQLite vẫn **2.76GB**.

4. **Đang có sự cố live cần xử lý riêng (không phải vấn đề dung lượng):** `DATABASE_URL` đang trỏ tới host direct `db.dglmebbqxgreyxbpzesk.supabase.co` nhưng host này **không phân giải A record** (`ENOTFOUND`); host pooler IPv4 `aws-0-<region>.pooler.supabase.com` thì phân giải được. Các repo counter/inc (`tokenSaver`, `promptInstruction`, `skillPick`, `jevBreaker`...) **chỉ đi Postgres khi `DATABASE_URL` được set, không có fallback REST RPC** (khác với `requestDetailsRepo`/`usageRepo` có pg→REST). Lỗi kết nối/DNS **không** được tính là lỗi cấu hình nên resolver không backoff, cứ ưu tiên pg chết. Hệ quả: **`storage_outbox` đang có 747 row / 11.473 lượt thử và tiếp tục tăng** (tokenSaver 227, promptInstruction 454, skillPick 22, breaker 11). Dữ liệu kế toán **không mất** vì đã ghi song song vào SQLite (durable outbox), nhưng đồng bộ counter lên Supabase đang tắc và outbox phình.

5. **Định hướng đề xuất — "local-first lifecycle + cloud cho phần nhỏ"**:
   - **SQLite vẫn là kho hot/recent**; trị phình bằng retention đúng, **nén payload**, và **VACUUM có kiểm soát**. Ổ đĩa còn trống 99GB nên file SQLite vài GB **không phải sự cố đầy đĩa**; vấn đề là tăng trưởng vô hạn + retention hỏng + offload nửa vời.
   - **Supabase free chỉ giữ dữ liệu quan hệ nhỏ, giá trị dài hạn** (aggregates `usageDaily`/hourly/lifetime, `agent_memories`, `jev_*`, `combo_traces` 100, workflow runs/alerts, recent events) — hiện chỉ cỡ vài chục MB.
   - **Payload quan sát nặng** (`requestDetails`, thân `modelAgentRuns`, `jevLogs` raw, `usageHistory` raw cũ) **không đưa vào Postgres free**; giữ local có giới hạn + nén, hoặc lưu blob nén lên **Cloudflare R2 (10GB free, không phí egress)** / Supabase Storage (1GB) nếu muốn giữ lịch sử đầy đủ.
   - **`memory.sqlite` 2.8GB là vấn đề riêng**, không thuộc 049: đó là LangGraph checkpoints (`checkpoints` 642.070 row / 2.2GB + `writes` 1.556.296 row / 513MB, 20 thread), **không phải** `agent_memories` đã chuyển Supabase. Cần spec/retention riêng.

6. **Mục tiêu SC-002 "<500MB SQLite" vẫn đạt được, nhưng bằng dọn/nén local chứ không phải offload**, và phải trả giá bằng việc rút ngắn lịch sử chi tiết. Nếu muốn giữ toàn bộ lịch sử payload thì không cách nào nằm gọn trong Supabase free — phải chọn blob store hoặc trả phí.

---

## 2. Số liệu đo thực tế trên DB live (read-only, 2026-12-30)

File chính: `~/.9router-dev/db/data.sqlite`

| Chỉ số | Giá trị |
|---|---|
| File size (`health.storage.sqlite.fileBytes`) | 2.756.911.104 B (~**2.57 GiB / 2.76 GB**) |
| `page_count` × `page_size` | 673.074 × 4096 = 2.756.911.104 B |
| `freelist_count` (trang trống chưa trả OS) | 127.371 × 4096 ≈ **521 MB** |
| Dữ liệu đang cấp phát cho object (~file − freelist) | ~**2.24 GB** |
| WAL | ~1.1 MB (nhỏ, không phải nguyên nhân) |
| Ổ đĩa chứa `~/.9router-dev` | 460GB, đã dùng 328GB, **còn trống 99GB** |

Các bảng lớn nhất (`dbstat`, đã gồm overflow pages):

| Bảng | Row | Dung lượng on-disk | Ghi mới sau cutover? | Bản chất / retention spec |
|---|---:|---:|---|---|
| `requestDetails` | 1.000 | **1.293 MB** (JSON `data` = 1.222 MB) | **Không** — frozen từ 2026-12-29 17:31 UTC (0 row mới) | Payload request/response debug; spec: theo `observabilityMaxRecords` |
| `modelAgentRuns` | 69.582 | **488 MB** (text: prompt 115 + requests 235 + output 0.1 + err 3.5 ≈ 354 MB) | Không (legacy frozen; run mới đi remote) | Lịch sử run agent; spec: run kết thúc >30 ngày |
| `usageHistory` (bảng) | 614.820 | 171.5 MB | **Có — dual-write SQLite** (max ts = 2026-12-30 04:22:09 UTC, ~16s trước khi đo) | Ledger token/cost; spec: raw 90 ngày, aggregate dài hạn |
| Index `usageHistory` (6 index) | — | ~159.5 MB (apikey 51, ts 41, conn 29, model 19, provider 12, combo 7.5) | Có | Index đi kèm |
| `agentWorkflowTriggerEvents` | 27.987 | 50.9 MB (+~10 MB index) | Có (đã copy ~28k lên Supabase) | Lịch sử trigger; spec: 14 ngày |
| `jevLogs` | 1.081 | 18.6 MB | Có (mới đi remote) | Raw log; spec: 30 ngày |
| `kv` | 11.093 | 16.6 MB | Có | 9.574 `gemini_thought_signatures` (đa số hết hạn), 1.303 `comboFairness`, còn lại nhỏ |
| `usageDaily` | 193 | 2.7 MB | Có | Aggregate ngày — nhỏ, hợp Supabase |
| `comboTraces` | **100** | nhỏ (đã prune từ 57.260) | Có | Đã sửa xong retention/id NULL; trang cũ nằm trong freelist |
| `storage_outbox` | **747** | nhỏ (payload JSON) | **Đang tăng** | Hàng đợi bù trừ; 11.473 attempts, tất cả lỗi pg |

DB thứ hai: `~/.9router-dev/db/memory.sqlite` = **2.8 GB**, freelist = 0:

| Bảng | Row | Dung lượng |
|---|---:|---:|
| `checkpoints` | 642.070 | 2.206 MB |
| `writes` | 1.556.296 | 513 MB (+188 MB autoindex) |

Đây là checkpoint state của LangGraph (cột `thread_id/checkpoint_ns/checkpoint_id/...`, chỉ **20 thread**), không phải bảng `agent_memories` (538 row đã ở Supabase). **Ngoài phạm vi 049** nhưng là file lớn nhất và đang tăng vô hạn.

Backup trên đĩa (ngoài file DB chính): `db/*.bak-*` ≈ **761 MB** + `db/backups/` ≈ **2.3 GB** → ~**3.1 GB** backup cũ.

### Phân bố đáng chú ý

- **`requestDetails`**: 452/1000 row >1MB; 489 row >500KB; 500 row `commandcode` chiếm **1.220,8 MB** (trung bình **2.44 MB/row**); 500 row `harness:pi` chỉ 1,7 MB. Toàn bộ phần nặng là payload `commandcode` của ngày swarm 29/12.
- **`modelAgentRuns`**: dữ liệu chỉ trải từ 2026-11-27 → 2026-12-29 (~33 ngày); chỉ **140 row >30 ngày** nên retention 30 ngày hiện tại xóa gần như không gì. Ngày 29/12 có 3.995 run / 20,1 MB; các ngày thường 0,1–13,8 MB/ngày.
- **`usageHistory`**: trải 2026-05-30 → 2026-12-30 (~7 tháng); **261.629 row >90 ngày (42,6%)**, 353.191 row trong 90 ngày; phần JSON payload chỉ ~77 MB, phần lớn dung lượng là row overhead + index.
- **Cấu hình observability trong `settings.data`**: `enableObservability=1`; các khóa `observabilityMaxRecords/MaxJsonSize/BatchSize/eventRetentionDays` đều **NULL** (đang dùng default code/env). Default code: `maxRecords=200`, `maxJsonSize=4096 KB` cho **mỗi** field (`request/providerRequest/providerResponse/response`), tức một row có thể tới ~16MB trước khi bị rút gọn; ngưỡng 4MB/field quá rộng nên hầu hết row lớn được giữ nguyên.

---

## 3. Vì sao plan cũ và chỉ tiêu SC-002 cũ không còn đúng

### 3.1. Bài toán dung lượng

Supabase free (số liệu công khai, đối chiếu 2026-12):

- **500 MB database** (bảng + index), **1 GB file storage** tách riêng, 5 GB bandwidth; tối đa 2 project; **project bị pause sau ~7 ngày ít hoạt động**; free **không có backup tự động**.
- Nguồn: [Supabase Pricing](https://supabase.com/pricing), [Free project pausing](https://supabase.com/docs/guides/platform/free-project-pausing), [tổng hợp hạn mức free 2026](https://thenanosoft.com/blog/supabase-free-tier-limits), [đo thực tế "3.7M rows in 500MB"](https://fastero.com/blog/supabase-free-tier) (bài này cũng xác nhận: nhiều row nhỏ thì 500MB chứa được rất nhiều — vấn đề của 049 là **payload lớn**, không phải số row).

Tổng phần dữ liệu 049 định chuyển (đã đo, allocated trên SQLite):

```
requestDetails                 ~1.29 GB
modelAgentRuns                 ~0.49 GB
usageHistory + 6 index         ~0.33 GB
agentWorkflowTriggerEvents     ~0.06 GB
jevLogs + jevBreaker + kv...    ~0.04 GB
------------------------------------------------
tổng nặng                       ~2.2 GB   ≈ 4.4 × 500 MB
```

Con số này **chưa tính** index tương đương trên Postgres (Postgres index thường lớn hơn SQLite), MVCC/bloat, và dữ liệu mới phát sinh. Riêng `requestDetails` đã >2,4× toàn bộ quota.

### 3.2. Ngay cả trạng thái "sau retention" cũng không vừa

Retention spec đề ra, áp lên tốc độ/độ lớn đo được:

- `requestDetails` giữ `observabilityMaxRecords`. Legacy đang là 1000 (trước cutover); code default 200. Với payload kiểu `commandcode` swarm (~2,4 MB/row): 200 row ≈ **480 MB**; 1000 row ≈ **2,4 GB**. Đây là bảng debug, giá trị dài hạn thấp nhưng độ lớn rất cao và **không quan hệ** (chủ yếu đọc theo id/trang).
- `modelAgentRuns` giữ run kết thúc 30 ngày: ngày swarm ~20 MB text, ngày thường vài MB → 30 ngày có thể **200–600 MB** text + index; retention theo tuổi một mình không đủ vì dữ liệu hiện mới chỉ sâu 33 ngày và burst.
- `usageHistory` raw 90 ngày: 353k row × ~0,5KB (gồm index) ≈ **150–190 MB**.
- `agentWorkflowTriggerEvents` 14 ngày + workflow/agent runs + alerts + hourly + jev + memories: thêm vài chục MB.

→ Trong điều kiện vận hành thực của owner (swarm agent qua `commandcode`), trạng thái ổn định theo đúng retention spec vẫn thường xuyên **0,5–1 GB+** và có đỉnh burst lớn; **không có headroom** trong 500MB.

### 3.3. Cơ chế cutover hiện tại để lại "vùng kẹt"

- Sau khi chuyển ghi mới sang remote, **pruner retention trên SQLite không còn được kích hoạt** cho bảng legacy: hàm prune `requestDetails` chỉ chạy trong `writeBatch/writeBatchPg/writeBatchSupa` sau khi chèn. Vì row mới không ghi SQLite nữa, 1000 row legacy bị **đóng băng** và sẽ không tự bị dọn. Tương tự `modelAgentRuns` legacy 69k row.
- Bulk copy thì dừng giữa chừng (xem `verification.md`): các bảng lớn chưa sang, các bảng nhỏ đã sang; đọc đang ở chế độ merge remote+SQLite; `usageHistory` còn **dual-write mirror** nên SQLite vẫn tăng.
- Kết quả: SQLite không nhỏ đi, Supabase thì nhận dòng ghi mới và sẽ đầy dần, còn outbox lỗi — đúng kịch bản "offload nửa vời" mà spec muốn tránh nhưng vì sai giả định dung lượng nên chưa thể kết thúc.

### 3.4. SC-002 cần được hiểu lại

SC-002 cũ: *"SQLite giảm từ 2.6GB xuống <500MB nhờ migration + cleanup + VACUUM, 0 row lịch sử mất"*. Hai vế đó mâu thuẫn với quota đích:

- Nếu **giữ toàn bộ lịch sử payload** (requestDetails đầy đủ, modelAgentRuns 30 ngày, usageHistory raw 90 ngày) thì không nơi nào trong kiến trúc free hiện tại chứa được → không thể vừa offload vừa không mất.
- Chỉ tiêu **SQLite <500MB** vẫn đạt được bằng **dọn/nén/VACUUM cục bộ**, nhưng đòi hỏi **giảm độ sâu lịch sử chi tiết** (hoặc nén, hoặc chuyển payload ra blob store). Cần owner chọn mức đánh đổi.

---

## 4. Sự cố live đang diễn ra (tách khỏi bài toán dung lượng)

Bằng chứng:

- `GET /api/health` lúc ~04:05–04:22 UTC 2026-12-30:
  - `storage.postgres = { enabled: true, healthy: false, error: "getaddrinfo ENOTFOUND db.dglmebbqxgreyxbpzesk.supabase.co" }`.
  - Nhiều entity `healthy=false`, `fallbackCount` tăng theo thời gian; `storage_outbox` trong DB: **747 row, 11.473 attempts**, lần tạo cũ nhất 03:17, cập nhật mới nhất 04:22 (vẫn đang retry).
- DNS: `db.dglmebbqxgreyxbpzesk.supabase.co` → **No answer**; `dglmebbqxgreyxbpzesk.supabase.co` (REST) → Cloudflare IP; host pooler `*.pooler.supabase.com` → AWS ELB IPv4. (Host direct của Supabase các project mới thường chỉ IPv6 / hoặc dùng chuỗi pooler; trên mạng IPv4-only sẽ ENOTFOUND.)
- `isPostgresEnabled()` = `Boolean(process.env.DATABASE_URL)` (`src/lib/db/postgres.js:17`). DATABASE_URL được nạp từ `.env` lúc runtime (dotenv) nên không thấy trong `ps eww`.

Gốc rễ code:

- `src/lib/db/repos/tokenSaverRepo.js` và `promptInstructionRepo.js` (và cùng mẫu ở `skillPick`, `mcpCall`, ...): `sendRemote()` **chỉ nhánh pg khi `DATABASE_URL` set**; nếu `pgQuery` trả null/ném lỗi thì ném `"postgres ... write failed"`. Nhánh REST RPC (`supaRpc(... "_inc")`) chỉ nằm trong `else` khi **không** bật pg → **không bao giờ tới được** khi DATABASE_URL trỏ vào host chết.
- Outbox handler đăng ký chính hàm `sendRemote` đó (`registerOutboxHandler(ENTITY, payload => sendRemote(payload))`) → replay cũng chỉ thử pg → thất bại lặp lại với exponential backoff (tối đa 5 phút/lần). `rowKey` chứa `${Date.now()}-${random}` nên mỗi increment là một row outbox mới, không gộp.
- Khác với `requestDetailsRepo.sendRemoteBatch` (bắt lỗi pg rồi rơi xuống `writeBatchSupa` REST) và `usageRepo` (có RPC `record_usage`), nhóm counter thiếu hẳn fallback pg→REST.
- `markBackendError` chỉ đặt backoff cho **lỗi cấu hình** (`isConfigError`: 404/400/`does not exist`/`relation`...). Lỗi `ENOTFOUND`/kết nối không khớp → **không backoff**; `resolveBackend` tiếp tục chọn `postgres` vì `isPostgresEnabled()` và không bị backoff.

Tác động:

- **Không mất số liệu kế toán**: mỗi increment thất bại vẫn `writeSqlite(...)` + `enqueueOutbox(...)` (durable). Counter trên SQLite vẫn đúng; dashboard khi pg chết sẽ đọc SQLite (các hàm stats có nhánh SQLite).
- Nhưng counter/breaker **không đồng bộ lên Supabase**, outbox và fallbackCount tăng, health báo đỏ; nếu sau này pg hồi phục, worker sẽ replay tối đa 50 row / 2s, mỗi row một increment (an toàn với lỗi ENOTFOUND vì chưa có ghi nào thành công; lưu ý nhỏ: các lỗi kiểu timeout-sau-khi-ghi có thể gây cộng đôi khi replay — nhưng sự cố hiện tại là DNS nên không có rủi ro đó).

Hai cách sửa (có thể làm cả hai):

- **(Ops, owner)** Đổi `DATABASE_URL` trong `.env` sang **chuỗi Supavisor pooler** lấy từ Supabase Dashboard → Project Settings → Database → Connection string (Session mode cổng 5432 hoặc Transaction mode 6543; user dạng `postgres.<project-ref>`; host `aws-0-<region>.pooler.supabase.com`). Tôi không đọc/sửa `.env`. Sau khi đổi + restart đúng cổng 20128 (owner tự restart theo quy trình hiện có), pg sẽ kết nối được và outbox tự drain.
- **(Code, bền vững)** Sửa nhóm counter/inc + outbox replay: (1) khi pg lỗi kết nối, **fallback sang Supabase REST/RPC** như requestDetails/usage; (2) mở rộng backoff cho lỗi kết nối/DNS (ENOTFOUND/ECONNREFUSED/ETIMEDOUT) để resolver không ưu tiên pg chết; (3) để outbox handler dùng được đường REST; (4) thêm dọn/cap outbox và cảnh báo khi outbox tăng. Việc này thuộc 049 (FR-007/FR-009/FR-013) nhưng hiện tasks.md có thể chưa tách thành task sửa sự cố live.

**Không nên chạy bulk migration trong khi pg/outbox đang lỗi.**

---

## 5. Đánh giá từng nhóm dữ liệu và đề xuất phân tầng

Phân loại lại theo **giá trị × độ lớn × tần suất**, thay vì "cứ nặng là đẩy lên Postgres":

| Nhóm | Độ lớn hiện tại | Đề xuất chính | Lý do |
|---|---:|---|---|
| `requestDetails` (payload) | **1.29 GB** | **Ở lại local**, ring ngắn + **nén** + hạ cap; **không** bulk upload; chỉ gửi remote mẫu lỗi/quan trọng nếu cần. Legacy 1.22GB: backup rồi xóa **hoặc** nén tại chỗ. | Debug payload, đọc theo id, không cần quan hệ; quá lớn cho 500MB; burst swarm cực lớn. |
| `modelAgentRuns` (thân prompt/requests/output) | **488 MB** | Giữ local với **cả age-cap lẫn row-cap** + nén các cột text; chỉ đẩy metadata/recent nhỏ lên Supabase nếu muốn. | Lịch sử run; 30 ngày không đủ cắt vì dữ liệu mới 33 ngày; thân run lớn. |
| `usageHistory` raw | **331 MB** (gồm index) | **Raw ledger ở SQLite**, prune 90 ngày sau khi xác nhận aggregate đủ; Supabase giữ `usageDaily`/hourly/lifetime (nhỏ). Ngừng dual-write raw khi đã port xong read. | Kế toán cần truy vấn chi tiết; aggregate dài hạn đã ở remote; raw 614k row không hợp free. |
| `usageDaily`, lifetime, hourly counters | vài MB | **Supabase** (sửa outbox/RPC để ghi thật). | Nhỏ, quan hệ, cộng dồn atomic — đúng việc của Postgres. |
| `agent_memories`, `jev_hourly`, `jev_breaker_events` | nhỏ | **Supabase** (đã hợp nhất snake_case). | Đã làm và phù hợp. |
| `comboTraces` | 100 row | Supabase + SQLite đều được; retention 100 đã đúng. | Nhỏ. |
| `agentWorkflowTriggerEvents/Runs`, `agentRuns`, interventions, `delegationAlerts` | ~55 MB | Supabase cho phần **recent + retention 14/30 ngày**; phần cũ prune/archive; theo dõi dung lượng. | Đã copy ~28k events; có giá trị vận hành, kích thước vừa. |
| `jevLogs` raw | 18.6 MB | Local 30 ngày + nén, hoặc blob; aggregate `jev_hourly` lên Supabase. | Raw log ít truy vấn, lớn hơn aggregate nhiều. |
| `kv` thought signatures | ~16 MB (9,5k hết hạn) | Prune TTL 7 ngày + cap; ở lại SQLite. | Cache ngắn hạn, không cần cloud. |
| Bảng config/transactional (`settings`, `providerConnections`, `combos`, `apiKeys`, `mcp*`, `chatSessions`, workflow definitions...) | nhỏ | **Giữ SQLite** (đúng FR-001). | Nhạy cảm, transactional, không nên phụ thuộc cloud. |
| `memory.sqlite` checkpoints/writes | **2.8 GB** | **Spec riêng**: retention theo thread/age + VACUUM, hoặc đẩy blob nén; không đưa Supabase free. | Ngoài 049; là state chạy agent, không phải memory ngữ nghĩa. |
| Backup cũ `db/*.bak*`, `db/backups/*` | ~3.1 GB disk | Giữ 1–2 bản gần nhất đã xác minh, xóa bản cũ. | Nhanh nhất để thu hồi disk (không làm nhỏ data.sqlite). |

### Ba phương án chiến lược

**P1 — Local-first lifecycle + cloud cho aggregate (KHUYẾN NGHỊ cho free)**
- Supabase chỉ giữ nhóm quan hệ nhỏ/aggregate (đã làm phần lớn).
- SQLite làm kho hot/recent: retention chạy **độc lập theo lịch** (không phụ thuộc đường ghi), **nén JSON payload** (gzip/transparent compress cho `requestDetails.data`, `modelAgentRuns.prompt/requests/output`, `jevLogs`), row-cap + age-cap, rồi VACUUM.
- Sửa sự cố pg/outbox (hoặc bỏ hẳn direct pg, dùng REST RPC).
- Ưu: không hạ tầng mới, không tốn phí, hết khẩn cấp, SQLite có thể về ~400–700MB tùy mức giữ; nhược: lịch sử chi tiết dài hạn nằm trên máy này, không cross-device.

**P2 — Thêm blob store cho payload nặng (nếu muốn giữ toàn bộ lịch sử)**
- Lưu JSON nén của `requestDetails`/thân `modelAgentRuns`/`usageHistory` cũ/`jevLogs` dưới dạng object: **Cloudflare R2 free 10GB, egress miễn phí** (hợp nhất), hoặc Supabase Storage 1GB (đã có sẵn nhưng nhỏ).
- Metadata + khóa object vẫn trong SQLite/Postgres; đọc chi tiết thì fetch blob.
- Ưu: giữ được lịch sử đầy đủ với chi phí 0, không bị 500MB Postgres; nhược: thêm credential + code blob/retrieval/retention; R2 cần Cloudflare account.

**P3 — Remote lớn hơn / trả phí (nếu thực sự muốn mọi thứ trên cloud)**
- **Supabase Pro ~$25/tháng, 8GB** — ít thay đổi code nhất, giữ nguyên kiến trúc 049; nhưng payload swarm vẫn nên nén/retention để không phình.
- **Neon free ~1GB/project** Postgres (tổng 20GB/100 project) nhưng compute **ngủ sau 5 phút**, cold start — không lý tưởng cho hot path accounting mỗi request; 1GB vẫn không chứa trọn legacy.
- **Turso/libSQL** (SQLite-compatible remote) — tiềm năng hợp schema/repo SQLite hiện có nhất; hạn mức free nhiều GB nhưng **cần xác minh lại trang chính thức** tại thời điểm triển khai.
- **Cloudflare D1 free**: mỗi DB tối đa **500MB** (tổng account 5GB) — không giải được cho một DB lớn.
- Nguồn đối chiếu: [Neon/D1/R2 limits](https://developers.cloudflare.com/d1/platform/limits), [R2 pricing](https://developers.cloudflare.com/r2/pricing/), [so sánh free DB 2026](https://free.datumharbor.com/guides/free-database-tiers-compared/).

**Khuyến nghị lộ trình**: làm **P1 ngay** (sửa outbox + retention + nén + dọn + VACUUM) để ổn định và giảm SQLite; **cân nhắc P2** nếu owner cần giữ lại toàn bộ payload lịch sử; chỉ đi **P3** nếu mục tiêu chính là cross-device/backup cloud và chấp nhận trả phí.

---

## 6. Runbook hành động an toàn (thứ tự đề xuất — cần owner duyệt trước khi làm)

> Mọi bước ghi/xóa/VACUUM/restart đều **chưa thực hiện**. Theo rule dự án: không tự kill PID, không mở port mới; service đang chạy trên 20128 thì thao tác bảo trì phải do owner chỉ định cửa sổ và owner restart theo quy trình hiện có.

1. **Đo dung lượng Supabase thật** (hiện chưa đo được vì MCP Supabase cần OAuth và tôi không đọc `.env`): xem Dashboard → Project → Database/Usage, hoặc cấp OAuth cho Supabase MCP để tôi chạy truy vấn size. Xác nhận các bảng `request_details/model_agent_runs/usage_history` đang nhận row lớn tới đâu.
2. **Dừng bulk migration** 3 bảng lớn (`requestDetails`, `modelAgentRuns`, `usageHistory`) cho tới khi chốt hướng; các bảng nhỏ đã copy thì giữ nguyên.
3. **Sửa sự cố outbox/pg** (chọn 1 trong 2 hoặc cả 2):
   - Owner đổi `DATABASE_URL` sang pooler URI trong Dashboard; hoặc
   - Code: pg→REST fallback cho counter/inc + connection-error backoff + outbox replay qua REST + cap/dọn outbox. Theo dõi `storage_outbox` và health về `outboxPending=0`, `fallbackCount` không tăng.
4. **Dọn dữ liệu hết hạn an toàn (có backup trước)**:
   - `kv` scope `gemini_thought_signatures` hết hạn (~9,5k row);
   - Xác nhận `comboTraces` đã ở 100 (xong);
   - Chạy retention `agentWorkflowTriggerEvents` 14 ngày, `jevLogs` 30 ngày trên cả SQLite lẫn remote;
   - **Quan trọng**: bổ sung **scheduled retention độc lập** cho bảng legacy SQLite khi cutover (hiện prune chỉ chạy kèm lúc ghi local, nên bảng legacy bị đóng băng).
5. **Xử lý 3 bảng lớn** theo quyết định của owner:
   - `requestDetails` legacy 1,22GB: (a) backup ra file nén ngoài rồi xóa 1000 row, hoặc (b) nén tại chỗ (migration chuyển `data` sang blob nén) rồi VACUUM; đồng thời hạ `observabilityMaxRecords`/`observabilityMaxJsonSize` cho phù hợp (gợi ý: maxRecords 100–200, maxJsonSize 128–256KB/field, bật nén).
   - `modelAgentRuns`: thêm row-cap (gợi ý giữ ~10–20k run gần nhất) bên cạnh age-cap 30 ngày; nén cột `prompt/requests/output`; prune phần vượt.
   - `usageHistory`: xác nhận `usageDaily`/aggregate đã phủ đủ khoảng dashboard cần; prune raw >90 ngày trên SQLite; hoàn tất read-port để **ngừng dual-write** raw; không bulk-copy 614k row lên free.
6. **Backup rồi VACUUM**: tạo bản backup nhất quán (`sqlite3 data.sqlite ".backup '...'"` hoặc copy khi đã dừng app), xác minh backup mở được; trong cửa sổ bảo trì **dừng service 20128**, chạy `VACUUM` (cần ~1–2× dung lượng trống tạm; ổ còn 99GB là đủ), rồi khởi động lại đúng port 20128. Kỳ vọng: file giảm mạnh; mốc <500MB phụ thuộc mức prune/nén ở bước 5.
7. **Dọn ~3,1GB backup cũ** trong `db/` và `db/backups/` sau khi đã có ít nhất một bản backup tốt gần nhất.
8. **Mở spec riêng cho `memory.sqlite`** (checkpoint retention + VACUUM/blob), không trộn vào 049.

### Lệnh read-only đã dùng để tái kiểm tra

```bash
DB=~/.9router-dev/db/data.sqlite
sqlite3 -readonly "$DB" "PRAGMA page_count; PRAGMA freelist_count;"
sqlite3 -readonly "$DB" "SELECT name, SUM(pgsize) FROM dbstat GROUP BY name ORDER BY 2 DESC LIMIT 25;"
sqlite3 -readonly -header -column "$DB" "SELECT COUNT(*), SUM(LENGTH(data)) FROM requestDetails;"
sqlite3 -readonly -header -column "$DB" "SELECT COUNT(*), SUM(LENGTH(prompt)), SUM(LENGTH(requests)) FROM modelAgentRuns;"
sqlite3 -readonly -header -column "$DB" "SELECT COUNT(*), SUM(substr(timestamp,1,10) < date('now','-90 day')) FROM usageHistory;"
sqlite3 -readonly -header -column "$DB" "SELECT entity, COUNT(*), SUM(attempts) FROM storage_outbox GROUP BY entity;"
curl -s http://localhost:20128/api/health
```

---

## 7. Đề xuất sửa tài liệu 049 khi owner chốt hướng

Khi đã chọn P1/P2/P3, cập nhật nhất quán `spec.md`, `plan.md`, `tasks.md`:

- **Sửa SC-002**: tách thành (a) chỉ tiêu SQLite sau retention+nén+VACUUM (đặt ngưỡng thực tế theo mức giữ lịch sử owner chọn), và (b) chỉ tiêu dung lượng Supabase **không vượt** quota free (có circuit-breaker theo byte/số row, không để ghi tới khi bị từ chối). Bỏ giả định "offload hết thì SQLite <500MB".
- **Phân tầng entity** trong FR-001/FR-002: nhóm **cloud-relational nhỏ** (Supabase), nhóm **local hot/recent + nén/retention**, nhóm **blob archive tùy chọn**. Ba bảng lớn không còn mặc định bắt buộc lên Postgres free.
- **Thêm FR**: (i) fallback pg→REST RPC cho mọi counter/inc + outbox replay; (ii) backoff cho lỗi kết nối/DNS; (iii) retention scheduler chạy độc lập với đường ghi để dọn cả legacy SQLite sau cutover; (iv) nén payload lớn; (v) guard dung lượng/quota và cảnh báo outbox; (vi) không dual-write raw usage vĩnh viễn.
- **Rà lại tasks.md**: chuyển các task bulk-copy `requestDetails/modelAgentRuns/usageHistory` từ "migrate lên Supabase" thành "prune/compress/archive (local hoặc blob)"; giữ và bổ sung task sửa outbox/pg; thêm task VACUUM + dọn backup + spec memory.sqlite.
- **Ghi rõ ràng ràng free tier**: 500MB DB, pause 7 ngày, không backup; và quyết định về `DATABASE_URL` pooler vs REST-only.

---

## 8. Cần owner quyết định

1. **Hướng chính**: **P1** (local-first, khuyến nghị) · **P1+P2** (thêm R2/blob giữ toàn bộ payload) · hay **P3** (Supabase Pro / Neon / Turso)?
2. **Sự cố pg/outbox**: owner tự đổi `DATABASE_URL` sang **pooler** hay để tôi sửa code fallback pg→REST + backoff? (Tôi không đọc `.env`.)
3. **1,22GB `requestDetails` legacy**: xóa sau khi backup ra file nén · nén tại chỗ giữ dữ liệu · hay giữ nguyên?
4. **Mức giữ thực tế**: `requestDetails` maxRecords/maxJsonSize, row-cap/age-cap cho `modelAgentRuns`, tuổi raw `usageHistory` — owner chấp nhận giảm tới đâu?
5. **Cửa sổ bảo trì**: có cho phép chạy prune + `VACUUM` không (cần dừng service 20128 trong chốc lát; owner restart theo quy trình)?
6. **Đo Supabase thật**: owner xem dung lượng trên Dashboard, hoặc cho phép OAuth Supabase MCP để tôi đo và đối chiếu chính xác?
