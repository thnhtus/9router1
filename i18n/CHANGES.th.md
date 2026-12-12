# บันทึกการเปลี่ยนแปลง — ฟีเจอร์ท้องถิ่นของ 9router1

บันทึกต่อเนื่องของทุกฟีเจอร์ที่สร้างเพิ่มบน 9Router ต้นฉบับใน repository นี้
บันทึกการปล่อยเวอร์ชันของ upstream อยู่ใน [`CHANGELOG.md`](../CHANGELOG.md) ไฟล์นี้บันทึกเฉพาะงานท้องถิ่น
ใหม่สุดก่อน จัดกลุ่มตามวันที่ (จาก `git log` + `specs/`)

คำอธิบาย: `spec` = สเปกฟีเจอร์ใน `specs/<NNN>-…/` · `docs` = เอกสารออกแบบใน `docs/`

[English](../CHANGES.md) • [Tiếng Việt](./CHANGES.vi.md) • [中文](./CHANGES.zh-CN.md) • [日本語](./CHANGES.ja-JP.md) • [Português (Brasil)](./CHANGES.pt-BR.md) • [Русский](./CHANGES.ru.md) • [ไทย](./CHANGES.th.md) • [فارسی](./CHANGES.fa_IR.md) • [Indonesia](./CHANGES.id-ID.md) • [Español](./CHANGES.es.md) • [Français](./CHANGES.fr.md)

> ไฟล์ภาษาอังกฤษเป็นฉบับหลัก คำแปลใน `i18n/CHANGES.<locale>.md` เป็นสำเนาที่อาจล่าช้าได้

---

## 2026-12-12

- **ปรับปรุงประสิทธิภาพ Code Mode** (`spec 028`) — แคช server record ต่อการรันใน `hubManager.ensureConnected`, ตั้งค่าความขนาน (`MCP_CODE_MODE_MAX_CONCURRENCY`, ค่าเริ่มต้น 4) และอัตรา (`MCP_CODE_MODE_RUNS_PER_MIN`, ค่าเริ่มต้น 20) ได้ ตรวจสอบแล้วว่าการเรียก MCP แบบขนานทำงานอยู่แล้ว ต้นทุนอยู่ที่การอ่าน DB ทุกครั้งที่เรียก ไม่ใช่ sandbox
- **ย้ายที่จัดเก็บแบบไฮบริดไป Supabase REST** (`spec 027`) — repo หนัก (รายละเอียดคำขอ, การใช้งาน, ความจำ…) ย้ายไป backend Supabase REST พร้อม fallback SQLite จากนั้นเพิ่ม read path และ REST fallback ให้ repo หนักที่เหลือ เลือก backend ที่ `src/lib/db/storageBackend.js` (Postgres > Supabase REST > SQLite)
- **รายการ provider** — รายการ provider ฝั่ง client ใช้ page size ค่าเริ่มต้นคงที่

## 2026-12-11

- **อัปเกรดการยกเว้น Combo** (`spec 026`) — ยกเว้นโมเดลต่อ combo; ป้ายนับถอยหลัง bench บนการ์ด combo
- **การจัดการข้อผิดพลาดและความทนทานของ Combo** (`spec 023`)
- **OAuth รวมศูนย์สำหรับ MCP Hub** (`spec 025`) — Hub OAuth เป็นค่าเริ่มต้นสำหรับเซิร์ฟเวอร์ MCP OAuth ใหม่, Direct OAuth ยังใช้ได้แบบเลือกเปิด; ทดสอบการเชื่อมต่อต่อเซิร์ฟเวอร์
- **CommandCode** — แสดง/ซิงค์โมเดลจากแค็ตตาล็อกสาธารณะ ตรึงขีดจำกัด context ของ free tier จำกัด `maxOutput` ที่ประกาศไว้ที่ 200k (เพดาน zod ของ upstream)
- **SSE** — แกะอาร์กิวเมนต์ของ tool ตาม schema, keepAlive timeout ฝั่งเซิร์ฟเวอร์
- **Build** — import `pg` / langgraph แบบไม่บังคับถูกทำเครื่องหมาย `webpackIgnore`

## 2026-12-10

- **กลยุทธ์ Combo Plan–Execute** (`spec 020`) — โหมด auto ให้โมเดล brain วางแผนก่อน worker ลงมือ; ข้าม response cache สำหรับเทิร์น planner/worker ภายใน และดึง `reasoning_content`
- **การจัดเก็บ dual-store** (`spec 022`) — state ที่ไม่คงอยู่ถูกบันทึกใน DB, เส้นทางไป Postgres data-plane ผ่าน `DATABASE_URL` แบบเลือกได้
- **ซิงค์โมเดลของ provider** (`spec 024`) — ปุ่ม "Sync models" ต่อ provider
- **Provider OpenTyphoon** พร้อมโมเดล free tier
- **แก้ live queue** — หยุดการเรียกซ้ำของ workflow-selector, กวาด run pending/agent ที่ค้าง

## 2026-12-09

- **ระบบอัตโนมัติของ workflow จากแชท** (`spec 021`) — workflow ถูกเปิดเผยเป็น virtual model และเรียกจากข้อความแชท
- **CLI Agents** (`spec 020`) — runner `pi` และไปป์ไลน์หลายขั้น model + CLI
- **ตรวจ context limit ล่วงหน้าของ Combo** (`spec 018`) — ตรวจขีดจำกัด context ก่อน dispatch และเรียนรู้ขีดจำกัดจากข้อผิดพลาด 400
- **ความปลอดภัยของ semantic cache** (`spec 019`) — แยกแคชตาม `systemHash` แก้เคส hit ผิดหลังคำว่า "hi" ที่ไม่เกี่ยวข้อง
- **SSE ซ่อมตัวเอง** — ต่อคำตอบที่ถูกตัด/เสียหายและ tool call ที่หลุดโดยอัตโนมัติ; ตรวจรายการไฟล์เปล่า ข้อความสลับ และลูป; เพิ่มจำนวน hop ที่ต่อได้
- **Providers** — เพิ่ม Zro, รีเฟรชแค็ตตาล็อก Ollama, ซิงค์รายการ OpenCode Free กับแค็ตตาล็อกสด, ซ่อม transport ของ Vertex AI Express, fallback env `pi` สำหรับ child process
- **UI การใช้งาน** — รวมและขัดเกลาแท็บ agents dashboard; ทำให้ layout Recent Requests นิ่ง
- **Embeddings** — ไม่ส่ง `encoding_format: float` ค่าเริ่มต้นสำหรับ Voyage AI

## 2026-12-08

- **Response Cache v3/v4** (`spec 013`–`016`) — วิเคราะห์การประหยัด prompt cache, ขอบเขต cross-provider และ global, semantic cache, Redis L2, route rules, การมาสก์รูปแบบ
- **Delegation v2** (`spec 012`) — guardrail ที่ทำงานจริง (loop-breaker nudge, auto-escalation), ตรวจคำสั่ง shell, แฮชข้อผิดพลาดแบบ normalize, คัดแยกตามเจตนา
- **รวม Model Agents + Delegation** (`spec 011`) — เชื่อมโยงตามการรัน, หน้ารายละเอียด, UI แบบแท็บ, ตารางสแกนและ tool trace พร้อม `callId`/mode/action/`errorHash`
- **ขยาย Quota tracker** (`spec 006`–`009`) — ติดตาม quota fallback, งบประมาณต่อ connection, สเปกการขยายแหล่งข้อมูล
- **BytePlus** — endpoint `/api/v3` และแค็ตตาล็อกโมเดลสด

## 2026-12-07

- **Response Cache v2** (`spec 005`) — เล่นซ้ำแบบสตรีม, SQLite L2, singleflight, header ควบคุมแคช, สถิติ token/ค่าใช้จ่ายที่ประหยัด, ความเสถียรของ prompt cache
- **ข้อความข้อผิดพลาด** — แกะข้อความ JSON ที่ escape จาก upstream ผ่าน `extractUpstreamMessage`
- **Kado** ตั้ง `safety_identifier` ที่คงที่สำหรับคีย์เชิงพาณิชย์

## 2026-12-06

- **แคชคำตอบ** (`spec 003`) — เลือกเปิดได้, fail-open, พร้อมชุดทดสอบ Vitest
- **Combo auto-block** (`spec 002`) — bench สมาชิกที่ล้มเหลวตามชนิดข้อผิดพลาด, เรียงลำดับ fallbackPool, กู้สุขภาพในคลิกเดียว, เหตุการณ์ audit 30 วัน
- **OAuth 2.1 client ของ MCP Hub** (`spec 004`) สำหรับ Code Mode
- **Code Mode** เริ่มแรก: sandbox QuickJS WASM ใน child process รองรับ TypeScript
- **ความทนทานของ Combo** — failover โมเดลที่เลิกใช้ (410 `ModelDeprecated`), ลบ system-reminder ที่หลุด, failover เมื่อ harness context ถูกสะท้อนกลับ

## 2026-12-03 → 2026-12-05

- **Skills Hub** (`docs/skills-hub/`) — hub รวมศูนย์, `~/.agents/skills` เป็นที่เก็บหลักเดียว, ซิงค์ symlink ไปทุก harness, profiles, ตรวจจับ skill ซ้ำ, อะแดปเตอร์ MCP `9router-skills`
- **Code Mode M2** (`docs/code-mode/`) — `run_code` ใน sandbox, auth upstream แบบมอบหมาย, รายงาน resource และ API surface, SDK `@9router/code-mode-client`
- **บทรollell อัตโนมัติสำหรับ orchestration** (`spec 001`) — บทบาทโมเดลได้มาจากสถิติแล้วมอบให้ orchestration ของ combo

## 2026-11-28 → 2026-12-02

- **Model Agents** ติดตามแต่ละคำขอแบบเรียลไทม์บน agent graph, ติดตามคำขอแชทจริงโดยอัตโนมัติ
- **Prompt Instructions** หน้าการจัดการแยก พร้อมระบุที่มาของคำขอต่อคำสั่ง
- **Web Fetch & Search** provider บนแดชบอร์ด; ตรวจสอบคำตอบของ web mirror
- **Gemini Web** provider จัดการคำตอบแบบ native, ตัวแปลงรูปแบบ, เบราว์เซอร์ผ่าน proxy, ห่วงโซ่ fallback ของ context + judge
- **Copilot** รายการโมเดลสดถูกจำกัดตามสิทธิ์ของบัญชี
- **Token saver** พับเทิร์นประวัติเก่าเมื่อ prompt เกินงบ context
- **Open-SSE services** อัปเดต (ตรวจและปรับ wall, quota fallback, failover คำตอบว่าง)
- แก้ไข: งบประมาณ key-limit อ่านจาก key ที่ใช้อยู่, กัน null model id ใน `/v1/models`, ลบ `function_call_output` ที่กำพร้า, ต่อคำตอบที่ถูกตัดของโมเดลเดียว, ลองใหม่ session H2 ที่เสียของ OpenCode

---

## ดัชนีสเปกฟีเจอร์

ทุก spec ที่มีหมายเลขใน `specs/` ตรงกับรายการด้านบน:

| Spec | ฟีเจอร์ |
| --- | --- |
| 001 | บทบาทอัตโนมัติสำหรับ orchestration |
| 002 | บล็อกโมเดล Combo ที่ล้มเหลวอัตโนมัติ |
| 003 | แคชคำตอบอัตโนมัติ |
| 004 | OAuth client ของ MCP Hub ที่มีในตัว |
| 005 | อัปเกรด Cache v2 |
| 006 | ขยาย Quota tracker |
| 007 | การมอบหมาย agent แบบมีขอบเขต |
| 008 | ติดตาม quota fallback |
| 009 | ขยายแหล่งข้อมูล quota |
| 010 | การทำ i18n ครบถ้วน |
| 011 | รวม Model Agents และ Delegation |
| 012 | Guardrail ที่ทำงานของ Delegation v2 |
| 013 | แท็บ Cache และ Response Cache v3 |
| 014 | ขอบเขตแคช cross-provider และ global |
| 015 | แคชคำขอที่มี tools และ prompt anchor |
| 016 | Cache v4 (semantic, route rules, การมาสก์, Redis L2) |
| 017 | รีเฟรชโมเดล OpenCode |
| 018 | ตรวจ context limit ล่วงหน้าของ Combo |
| 019 | ความปลอดภัยของ semantic cache |
| 020 | ไปป์ไลน์ workflow ของ agent |
| 021 | ระบบอัตโนมัติของ workflow จากแชท |
| 022 | การจัดเก็บ dual-store |
| 023 | การจัดการข้อผิดพลาดและความทนทานของ Combo |
| 024 | ซิงค์โมเดล provider อัตโนมัติ |
| 025 | OAuth รวมศูนย์ของ MCP Hub |
| 026 | อัปเกรดการยกเว้น Combo |
| 027 | ย้ายที่จัดเก็บแบบไฮบริด |
| 028 | ปรับปรุงประสิทธิภาพ Code Mode |

---

คำแปล: [`i18n/CHANGES.*.md`](./) — ถ้าต้องการเพิ่มภาษา ให้คัดลอก `CHANGES.md` เป็น
`i18n/CHANGES.<locale>.md` แปล แล้วเพิ่มในตัวเลือกด้านบน
