# Catatan perubahan — Fitur lokal 9router1

Catatan berjalan setiap fitur yang dibangun di atas 9Router asli di repositori ini.
Catatan rilis upstream ada di [`CHANGELOG.md`](../CHANGELOG.md); berkas ini hanya mencatat pekerjaan lokal.
Terbaru di atas, dikelompokkan per tanggal (dari `git log` + `specs/`).

Legenda: `spec` = spesifikasi fitur di `specs/<NNN>-…/` · `docs` = dokumen desain di `docs/`

[English](../CHANGES.md) • [Tiếng Việt](./CHANGES.vi.md) • [中文](./CHANGES.zh-CN.md) • [日本語](./CHANGES.ja-JP.md) • [Português (Brasil)](./CHANGES.pt-BR.md) • [Русский](./CHANGES.ru.md) • [ไทย](./CHANGES.th.md) • [فارسی](./CHANGES.fa_IR.md) • [Indonesia](./CHANGES.id-ID.md) • [Español](./CHANGES.es.md) • [Français](./CHANGES.fr.md)

> Versi bahasa Inggris adalah acuan. Terjemahan di `i18n/CHANGES.<locale>.md` bisa tertinggal.

---

## 2026-12-12

- **Peningkatan performa Code Mode** (`spec 028`) — cache record server per run di `hubManager.ensureConnected`, konkurensi (`MCP_CODE_MODE_MAX_CONCURRENCY`, default 4) dan laju (`MCP_CODE_MODE_RUNS_PER_MIN`, default 20) yang bisa dikonfigurasi. Terbukti panggilan MCP paralel memang sudah bekerja; biayanya ada di pembacaan DB tiap panggilan, bukan sandbox.
- **Offload penyimpanan hibrida ke Supabase REST** (`spec 027`) — repo berat (detail request, usage, memory…) dipindah ke backend Supabase REST dengan fallback SQLite, lalu ditambah jalur baca dan REST fallback untuk repo berat sisanya. Backend dipilih di `src/lib/db/storageBackend.js` (Postgres > Supabase REST > SQLite).
- **Daftar provider** — daftar provider di sisi klien memakai ukuran halaman default yang tetap.

## 2026-12-11

- **Peningkatan pengecualian Combo** (`spec 026`) — kecualikan model per combo; badge hitung mundur bench di kartu combo.
- **Penanganan error dan ketahanan Combo** (`spec 023`).
- **OAuth terpusat untuk MCP Hub** (`spec 025`) — Hub OAuth kini default untuk server MCP OAuth baru, Direct OAuth tetap sebagai mode opsional; uji koneksi per server.
- **CommandCode** — daftar/sinkron model dari katalog publik, batas konteks free tier dipatok, `maxOutput` yang diumumkan dibatasi 200k (plafon zod upstream).
- **SSE** — pembukaan argumen tool berbasis schema, timeout keepAlive di server.
- **Build** — import opsional `pg` / langgraph ditandai `webpackIgnore`.

## 2026-12-10

- **Strategi Combo Plan–Execute** (`spec 020`) — mode auto merencanakan dengan model brain lalu mengeksekusi dengan worker; response cache dilewati untuk giliran planner/worker internal dan `reasoning_content` diekstrak.
- **Persistensi dual-store** (`spec 022`) — state stateless disimpan ke DB, routing opsional ke Postgres data-plane lewat `DATABASE_URL`.
- **Sinkron model provider** (`spec 024`) — tombol "Sync models" per provider.
- **Provider OpenTyphoon** dengan model free tier.
- **Perbaikan live queue** — rekursi workflow-selector dihentikan, run pending/agent basi dibersihkan.

## 2026-12-09

- **Otomasi workflow dari chat** (`spec 021`) — workflow tampil sebagai virtual model dan dipicu dari pesan chat.
- **CLI Agents** (`spec 020`) — runner `pi` dan pipeline multi-langkah model + CLI.
- **Pra-cek batas konteks Combo** (`spec 018`) — cek batas konteks sebelum dispatch, batas dipelajari dari error 400.
- **Keamanan semantic cache** (`spec 019`) — cache diisolasi per `systemHash`, perbaikan false hit setelah "hi" yang tak terkait.
- **Perbaikan diri SSE** — melanjutkan otomatis respons terpotong/rusak dan tool call bocor; deteksi daftar berkas telanjang, teks berselang-seling, loop; lebih banyak hop kelanjutan.
- **Providers** — tambah Zro, refresh katalog Ollama, sinkron daftar OpenCode Free dengan katalog live, perbaiki transport Vertex AI Express, fallback env `pi` untuk child process.
- **UI usage** — integrasi dan poles tab agents dashboard; layout Recent Requests distabilkan.
- **Embeddings** — `encoding_format: float` default dihilangkan untuk Voyage AI.

## 2026-12-08

- **Response Cache v3/v4** (`spec 013`–`016`) — analitik penghematan prompt cache, scope cross-provider dan global, cache semantik, Redis L2, aturan rute, masking pola.
- **Delegation v2** (`spec 012`) — guardrail aktif (loop-breaker nudge, auto-escalation), inspeksi perintah shell, hash error ternormalisasi, triase berbasis niat.
- **Model Agents + Delegation disatukan** (`spec 011`) — korelasi per run, tampilan detail, UI bertab, tabel pemindaian dan jejak tool dengan `callId`/mode/action/`errorHash`.
- **Ekspansi Quota tracker** (`spec 006`–`009`) — pelacakan quota fallback, anggaran per koneksi, spesifikasi perluasan sumber.
- **BytePlus** — endpoint `/api/v3` dan katalog model live.

## 2026-12-07

- **Response Cache v2** (`spec 005`) — replay streaming, SQLite L2, singleflight, header kontrol cache, statistik token/biaya hemat, stabilitas prompt cache.
- **Pesan error** — pesan JSON ter-escape dari upstream dibuka lewat `extractUpstreamMessage`.
- **Kado** diberi `safety_identifier` stabil untuk key komersial.

## 2026-12-06

- **Cache respons** (`spec 003`) — opt-in, fail-open, dengan suite Vitest.
- **Auto-block Combo** (`spec 002`) — bench anggota gagal berdasarkan jenis error, urutan fallbackPool, pemulihan health sekali klik, audit event 30 hari.
- **Klien OAuth 2.1 MCP Hub** (`spec 004`) untuk Code Mode.
- **Code Mode** awal: sandbox QuickJS WASM di child process dengan dukungan TypeScript.
- **Ketahanan Combo** — failover model deprecated (410 `ModelDeprecated`), system-reminder bocor dibuang, failover saat konteks harness dipantulkan.

## 2026-12-03 → 2026-12-05

- **Skills Hub** (`docs/skills-hub/`) — hub terpusat, `~/.agents/skills` sebagai satu-satunya toko kanonis, sinkron symlink ke semua harness, profil, deteksi skill duplikat, adaptor MCP `9router-skills`.
- **Code Mode M2** (`docs/code-mode/`) — `run_code` di sandbox, auth upstream terdelegasi, pelaporan resource dan API surface, SDK `@9router/code-mode-client`.
- **Peran otomatis untuk orchestration** (`spec 001`) — role model diturunkan dari statistik lalu ditugaskan ke orchestration combo.

## 2026-11-28 → 2026-12-02

- **Model Agents** pelacakan real-time per request di agent graph, pelacakan otomatis chat request nyata.
- **Prompt Instructions** halaman manajemen tersendiri dengan atribusi request per instruksi.
- **Web Fetch & Search** provider di dashboard; audit balasan web mirror.
- **Gemini Web** provider dengan penanganan respons native, konverter format, browser lewat proxy, rantai fallback konteks + judge.
- **Copilot** daftar model live dibatasi oleh entitlement akun.
- **Token saver** melipat giliran riwayat lama saat prompt melewati anggaran konteks.
- **Open-SSE services** diperbarui (deteksi dan normalisasi wall, quota fallback, failover respons kosong).
- Perbaikan: anggaran key-limit dibaca dari key yang dipakai, id model null dijaga di `/v1/models`, `function_call_output` yatim dibuang, balasan satu model yang terpotong dilanjutkan, sesi H2 OpenCode yang rusak diulang.

---

## Indeks spesifikasi fitur

Setiap spec bernomor di `specs/` memetakan ke satu entri di atas:

| Spec | Fitur |
| --- | --- |
| 001 | Auto-role orchestration |
| 002 | Auto-block model Combo yang gagal |
| 003 | Cache respons otomatis |
| 004 | Klien OAuth bawaan MCP Hub |
| 005 | Upgrade Cache v2 |
| 006 | Ekspansi Quota tracker |
| 007 | Delegasi agent terbatas |
| 008 | Pelacakan quota fallback |
| 009 | Ekspansi sumber quota |
| 010 | Implementasi i18n penuh |
| 011 | Model Agents dan Delegation disatukan |
| 012 | Guardrail aktif Delegation v2 |
| 013 | Tab Cache dan Response Cache v3 |
| 014 | Scope cache cross-provider dan global |
| 015 | Cache request dengan tools dan prompt anchor |
| 016 | Cache v4 (semantik, aturan rute, masking, Redis L2) |
| 017 | Refresh model OpenCode |
| 018 | Pra-cek batas konteks Combo |
| 019 | Keamanan semantic cache |
| 020 | Pipeline workflow agent |
| 021 | Otomasi workflow dari chat |
| 022 | Persistensi dual-store |
| 023 | Penanganan error dan ketahanan Combo |
| 024 | Sinkron model provider otomatis |
| 025 | OAuth terpusat MCP Hub |
| 026 | Peningkatan pengecualian Combo |
| 027 | Offload penyimpanan hibrida |
| 028 | Peningkatan performa Code Mode |

---

Terjemahan: [`i18n/CHANGES.*.md`](./) — untuk menambah bahasa, salin `CHANGES.md` ke
`i18n/CHANGES.<locale>.md`, terjemahkan, lalu tambahkan ke pemilih di atas.
