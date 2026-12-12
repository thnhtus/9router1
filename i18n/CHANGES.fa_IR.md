# تغییرات — قابلیت‌های محلی 9router1

دفترِ پیوستهٔ هر قابلیتی که در این مخزن روی 9Router اصلی ساخته شده است.
یادداشت‌های نسخهٔ upstream در [`CHANGELOG.md`](../CHANGELOG.md) است؛ این فایل فقط کار محلی را ثبت می‌کند.
جدیدترین اول، گروه‌بندی بر اساس تاریخ (از `git log` + `specs/`).

راهنما: `spec` = مشخصات قابلیت در `specs/<NNN>-…/` · `docs` = مستندات طراحی در `docs/`

[English](../CHANGES.md) • [Tiếng Việt](./CHANGES.vi.md) • [中文](./CHANGES.zh-CN.md) • [日本語](./CHANGES.ja-JP.md) • [Português (Brasil)](./CHANGES.pt-BR.md) • [Русский](./CHANGES.ru.md) • [ไทย](./CHANGES.th.md) • [فارسی](./CHANGES.fa_IR.md) • [Indonesia](./CHANGES.id-ID.md) • [Español](./CHANGES.es.md) • [Français](./CHANGES.fr.md)

> نسخهٔ انگلیسی مرجع است. ترجمه‌ها در `i18n/CHANGES.<locale>.md` ممکن است عقب‌تر باشند.

---

## 2026-12-12

- **بهبود کارایی Code Mode** (`spec 028`) — کش رکورد سرور در هر اجرا در `hubManager.ensureConnected`، هم‌زمانی (`MCP_CODE_MODE_MAX_CONCURRENCY`، پیش‌فرض ۴) و نرخ (`MCP_CODE_MODE_RUNS_PER_MIN`، پیش‌فرض ۲۰) قابل تنظیم. تأیید شد که فراخوانی موازی MCP از قبل کار می‌کرد؛ هزینه، خواندن DB در هر فراخوانی بود نه sandbox.
- **انتقال ذخیره‌سازی ترکیبی به Supabase REST** (`spec 027`) — مخزن‌های سنگین (جزئیات درخواست، مصرف، حافظه…) به بک‌اند Supabase REST با بازگشت به SQLite منتقل شدند، سپس مسیر خواندن و بازگشت REST برای مخزن‌های سنگین باقی‌مانده. انتخاب بک‌اند در `src/lib/db/storageBackend.js` (Postgres > Supabase REST > SQLite).
- **فهرست provider** — فهرست provider سمت کلاینت از اندازهٔ صفحهٔ پیش‌فرض ثابت استفاده می‌کند.

## 2026-12-11

- **ارتقای استثنای Combo** (`spec 026`) — استثنا کردن مدل در هر combo؛ نشان شمارش معکوس bench روی کارت‌های combo.
- **مدیریت خطا و مقاومت Combo** (`spec 023`).
- **OAuth متمرکز برای MCP Hub** (`spec 025`) — Hub OAuth اکنون پیش‌فرض برای سرورهای MCP OAuth جدید است و Direct OAuth به‌عنوان حالت اختیاری می‌ماند؛ تست اتصال برای هر سرور.
- **CommandCode** — فهرست/همگام‌سازی مدل‌ها از کاتالوگ عمومی، محدودیت context سطح رایگان ثابت شد، `maxOutput` اعلام‌شده در ۲۰۰k محدود شد (سقف zod در upstream).
- **SSE** — بازکردن آرگومان‌های ابزار بر اساس schema، timeout های keepAlive سرور.
- **Build** — importهای اختیاری `pg` / langgraph با `webpackIgnore` علامت‌گذاری شدند.

## 2026-12-10

- **استراتژی Combo Plan–Execute** (`spec 020`) — حالت auto ابتدا با مدل brain برنامه می‌ریزد و سپس worker اجرا می‌کند؛ کش پاسخ برای نوبت‌های داخلی planner/worker دور زده می‌شود و `reasoning_content` استخراج می‌شود.
- **ذخیره‌سازی دوگانه** (`spec 022`) — وضعیتِ بی‌وضعیت در DB ذخیره می‌شود، مسیریابی اختیاری به Postgres data-plane با `DATABASE_URL`.
- **همگام‌سازی مدل‌های provider** (`spec 024`) — دکمهٔ «Sync models» برای هر provider.
- **provider جدید OpenTyphoon** با مدل‌های سطح رایگان.
- **رفع live queue** — توقف بازگشت workflow-selector، پاک‌سازی اجراهای pending/agent قدیمی.

## 2026-12-09

- **اتوماسیون workflow از چت** (`spec 021`) — workflow ها به‌عنوان مدل مجازی نمایش داده می‌شوند و از پیام چت فعال می‌شوند.
- **CLI Agents** (`spec 020`) — runner `pi` و خط لولهٔ چندمرحله‌ای model + CLI.
- **پیش‌بررسی context limit در Combo** (`spec 018`) — بررسی محدودیت context قبل از dispatch، یادگیری محدودیت‌ها از خطاهای 400.
- **امنیت semantic cache** (`spec 019`) — جداسازی کش با `systemHash`، رفع hit اشتباه بعد از یک «hi» نامربوط.
- **بازسازی خودکار SSE** — ادامهٔ خودکار پاسخ‌های ناقص/خراب و tool call های نشت‌کرده؛ تشخیص فهرست سادهٔ فایل، متن درهم، حلقه‌ها؛ افزایش تعداد hop های ادامه.
- **Providerها** — افزودن Zro، تازه‌سازی کاتالوگ Ollama، همگام‌سازی فهرست OpenCode Free با کاتالوگ زنده، رفع transport در Vertex AI Express، بازگشت به env `pi` برای فرآیندهای فرزند.
- **UI مصرف** — ادغام و پرداخت تب‌های داشبورد agents؛ تثبیت چیدمان Recent Requests.
- **Embeddings** — حذف `encoding_format: float` پیش‌فرض برای Voyage AI.

## 2026-12-08

- **Response Cache v3/v4** (`spec 013`–`016`) — تحلیل صرفه‌جویی prompt cache، دامنهٔ cross-provider و global، کش معنایی، Redis L2، قواعد مسیر، پوشاندن الگوها.
- **Delegation v2** (`spec 012`) — محافظ‌های فعال (loop-breaker nudge، auto-escalation)، بررسی دستورهای shell، هش خطای نرمال‌شده، دسته‌بندی مبتنی بر نیت.
- **ادغام Model Agents + Delegation** (`spec 011`) — همبستگی در سطح اجرا، نماهای جزئیات، UI تب‌دار، جدول اسکن و ردگیری ابزار با `callId`/mode/action/`errorHash`.
- **گسترش Quota tracker** (`spec 006`–`009`) — پیگیری quota fallback، بودجه بر اساس اتصال، مشخصات گسترش منابع.
- **BytePlus** — endpoint `/api/v3` و کاتالوگ زندهٔ مدل.

## 2026-12-07

- **Response Cache v2** (`spec 005`) — پخش مجدد streaming، SQLite L2، singleflight، هدرهای کنترل کش، آمار توکن/هزینهٔ صرفه‌جویی‌شده، پایداری prompt cache.
- **پیام خطا** — بازکردن پیام JSON escape شدهٔ upstream با `extractUpstreamMessage`.
- **Kado** `safety_identifier` ثابت برای کلیدهای تجاری.

## 2026-12-06

- **کش پاسخ** (`spec 003`) — اختیاری، fail-open، همراه مجموعهٔ تست Vitest.
- **Auto-block Combo** (`spec 002`) — bench اعضای ناموفق بر اساس نوع خطا، ترتیب fallbackPool، بازیابی سلامت با یک کلیک، رویدادهای audit ۳۰ روزه.
- **کلاینت OAuth 2.1 برای MCP Hub** (`spec 004`) برای Code Mode.
- **Code Mode** اولیه: sandbox QuickJS WASM در فرآیند فرزند با پشتیبانی TypeScript.
- **مقاومت Combo** — failover مدل‌های deprecated (410 `ModelDeprecated`)، حذف system-reminder های نشت‌کرده، failover هنگام بازتاب context هارنس.

## 2026-12-03 → 2026-12-05

- **Skills Hub** (`docs/skills-hub/`) — hub متمرکز، `~/.agents/skills` به‌عنوان تنها مخزن مرجع، همگام‌سازی symlink با همهٔ هارنس‌ها، profileها، تشخیص skill تکراری، آداپتور MCP `9router-skills`.
- **Code Mode M2** (`docs/code-mode/`) — `run_code` در sandbox، auth وکالتی upstream، گزارش منابع و API surface، SDK `@9router/code-mode-client`.
- **نقش‌های خودکار orchestration** (`spec 001`) — نقش مدل‌ها از آمار استخراج و به orchestration combo تخصیص می‌یابد.

## 2026-11-28 → 2026-12-02

- **Model Agents** ردیابی لحظه‌ای هر درخواست روی گراف agent، ردیابی خودکار درخواست‌های واقعی چت.
- **Prompt Instructions** صفحهٔ مدیریت مستقل با انتساب درخواست به هر instruction.
- **Web Fetch & Search** به‌عنوان provider در داشبورد؛ بازبینی پاسخ‌های web mirror.
- **Gemini Web** provider با پردازش پاسخ بومی، مبدل‌های قالب، مرورگر از طریق proxy، زنجیرهٔ fallback context + judge.
- **Copilot** فهرست زندهٔ مدل بر اساس حق دسترسی حساب محدود شد.
- **Token saver** نوبت‌های قدیمی تاریخچه را وقتی prompt از بودجهٔ context فراتر رود جمع می‌کند.
- **Open-SSE services** به‌روزرسانی شد (تشخیص و نرمال‌سازی wall، quota fallback، failover پاسخ خالی).
- رفع: خواندن بودجهٔ key-limit از کلید در حال استفاده، محافظت از id مدل null در `/v1/models`، حذف `function_call_output` یتیم، ادامهٔ خودکار پاسخ بریده‌شدهٔ تک‌مدل، تلاش مجدد نشست‌های H2 خراب OpenCode.

---

## فهرست مشخصات قابلیت‌ها

هر spec شماره‌دار در `specs/` به یکی از موارد بالا نگاشت می‌شود:

| Spec | قابلیت |
| --- | --- |
| 001 | نقش‌های خودکار orchestration |
| 002 | مسدودسازی خودکار مدل‌های ناموفق Combo |
| 003 | کش پاسخ خودکار |
| 004 | کلاینت OAuth داخلی MCP Hub |
| 005 | ارتقای Cache v2 |
| 006 | گسترش Quota tracker |
| 007 | واگذاری کران‌دار agent |
| 008 | پیگیری quota fallback |
| 009 | گسترش منابع quota |
| 010 | پیاده‌سازی کامل i18n |
| 011 | ادغام Model Agents و Delegation |
| 012 | محافظ‌های فعال Delegation v2 |
| 013 | تب Cache و Response Cache v3 |
| 014 | دامنهٔ کش cross-provider و global |
| 015 | کش درخواست دارای tools و لنگر prompt |
| 016 | Cache v4 (معنایی، قواعد مسیر، پوشاندن، Redis L2) |
| 017 | تازه‌سازی مدل‌های OpenCode |
| 018 | پیش‌بررسی context limit در Combo |
| 019 | امنیت semantic cache |
| 020 | خط لولهٔ workflow عامل |
| 021 | اتوماسیون workflow از چت |
| 022 | ذخیره‌سازی دوگانه |
| 023 | مدیریت خطا و مقاومت Combo |
| 024 | همگام‌سازی خودکار مدل‌های provider |
| 025 | OAuth متمرکز MCP Hub |
| 026 | ارتقای استثنای Combo |
| 027 | انتقال ذخیره‌سازی ترکیبی |
| 028 | بهبود کارایی Code Mode |

---

ترجمه‌ها: [`i18n/CHANGES.*.md`](./) — برای افزودن زبان، `CHANGES.md` را به
`i18n/CHANGES.<locale>.md` کپی کنید، ترجمه کنید و به انتخاب‌گر بالا اضافه کنید.
