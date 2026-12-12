# 变更日志 — 9router1 本地功能

记录本仓库在上游 9Router 之上构建的每一个功能。上游发行说明见 [`CHANGELOG.md`](../CHANGELOG.md)，本文件只记录本地工作。
最新在前，按日期分组（来自 `git log` + `specs/`）。

图例：`spec` = `specs/<NNN>-…/` 下的功能规格 · `docs` = `docs/` 下的设计文档

[English](../CHANGES.md) • [Tiếng Việt](./CHANGES.vi.md) • [中文](./CHANGES.zh-CN.md) • [日本語](./CHANGES.ja-JP.md) • [Português (Brasil)](./CHANGES.pt-BR.md) • [Русский](./CHANGES.ru.md) • [ไทย](./CHANGES.th.md) • [فارسی](./CHANGES.fa_IR.md) • [Indonesia](./CHANGES.id-ID.md) • [Español](./CHANGES.es.md) • [Français](./CHANGES.fr.md)

> 英文版是权威版本。翻译是 `i18n/CHANGES.<locale>.md` 下的尽力镜像，可能落后于原文。

---

## 2026-12-12

- **Code Mode 性能升级** (`spec 028`) —— `hubManager.ensureConnected` 增加按 run 缓存的 server record，可配置并发（`MCP_CODE_MODE_MAX_CONCURRENCY`，默认 4）和速率（`MCP_CODE_MODE_RUNS_PER_MIN`，默认 20）。已验证并行 MCP 调用本来就能工作；瓶颈是每次调用都读数据库，而不是沙箱开销。
- **混合存储卸载到 Supabase REST** (`spec 027`) —— 重型 repo（请求详情、用量、记忆……）迁到 Supabase REST 后端并保留 SQLite 回退，随后为剩余重型 repo 增加读取路径和 REST 回退。由 `src/lib/db/storageBackend.js` 选择后端（Postgres > Supabase REST > SQLite）。
- **Provider 列表** —— 客户端 provider 列表使用固定的默认分页大小。

## 2026-12-11

- **Combo 排除升级** (`spec 026`) —— 按 combo 排除模型；combo 卡片显示 bench 倒计时徽标。
- **Combo 错误处理与韧性** (`spec 023`)。
- **MCP Hub 集中 OAuth** (`spec 025`) —— 新建 OAuth MCP 服务器默认使用 Hub OAuth，Direct OAuth 保留为可选模式；支持逐服务器连接测试。
- **CommandCode** —— 从公开目录同步/列出模型，固定免费层上下文限制，将对外公布的 `maxOutput` 限制在 200k（上游 zod 上限）。
- **SSE** —— 按 schema 解包工具参数，服务器 keepAlive 超时。
- **构建** —— 可选的 `pg` / langgraph 导入标记为 `webpackIgnore`。

## 2026-12-10

- **Combo Plan–Execute 策略** (`spec 020`) —— auto 模式先用 brain 模型规划，再由 worker 执行；内部 planner/worker 轮次绕过响应缓存并提取 `reasoning_content`。
- **双存储持久化** (`spec 022`) —— 无状态状态写入数据库，通过 `DATABASE_URL` 可选路由到 Postgres 数据面。
- **Provider 模型同步** (`spec 024`) —— 每个 provider 的“同步模型”按钮。
- **OpenTyphoon** provider 及免费层模型。
- **修复 live queue** —— 停止 workflow-selector 递归，清理陈旧的 pending/agent 运行。

## 2026-12-09

- **聊天驱动的 workflow 自动化** (`spec 021`) —— workflow 作为虚拟模型暴露，并可由聊天消息触发。
- **CLI Agents** (`spec 020`) —— `pi` runner 及多步 model + CLI 工作流管线。
- **Combo 上下文预检** (`spec 018`) —— 分发前检查上下文上限，从 400 错误中学习限制。
- **语义缓存安全** (`spec 019`) —— 按 `systemHash` 隔离缓存，修复“hi”误命中之后的 false-hit。
- **SSE 自修复** —— 自动续写被截断/损坏的响应和泄漏的 tool call；检测纯文件列表、交错文本、循环；增加续写次数。
- **Providers** —— 新增 Zro，刷新 Ollama 目录，OpenCode Free 列表与实时目录同步，修复 Vertex AI Express 传输，为子进程提供 `pi` 环境回退。
- **用量界面** —— 集成并打磨 agents 仪表盘标签；稳定 Recent Requests 布局。
- **Embeddings** —— Voyage AI 省略默认 `encoding_format: float`。

## 2026-12-08

- **Response Cache v3/v4** (`spec 013`–`016`) —— prompt cache 节省分析、跨 provider 与全局作用域、语义缓存、Redis L2、路由规则、模式脱敏。
- **Delegation v2** (`spec 012`) —— 主动防护（loop-breaker 提示、自动升级）、shell 命令检查、规范化错误哈希、意图感知分类。
- **Model Agents + Delegation 合并** (`spec 011`) —— run 级关联、详情视图、标签页界面、带 `callId`/mode/action/`errorHash` 的扫描表和工具轨迹。
- **Quota tracker 扩展** (`spec 006`–`009`) —— 配额回退跟踪、按连接预算、数据源扩展规格。
- **BytePlus** —— `/api/v3` 端点与实时模型目录。

## 2026-12-07

- **Response Cache v2** (`spec 005`) —— 流式重放、SQLite L2、singleflight、缓存控制头、节省的 token/成本统计、prompt cache 稳定性。
- **错误信息** —— 通过 `extractUpstreamMessage` 解包被转义的上游 JSON 错误消息。
- **Kado** 为商业密钥设置稳定的 `safety_identifier`。

## 2026-12-06

- **响应缓存** (`spec 003`) —— 可选、fail-open，附带 Vitest 测试套件。
- **Combo 自动屏蔽** (`spec 002`) —— 按错误类型 bench 失败成员、fallbackPool 排序、一键恢复健康度、30 天审计事件。
- **MCP Hub OAuth 2.1 客户端** (`spec 004`)，服务于 Code Mode。
- **Code Mode** 初版：在子进程中运行 QuickJS WASM 沙箱，支持 TypeScript。
- **Combo 韧性** —— 已弃用模型（410 `ModelDeprecated`）故障转移、清除泄漏的 system-reminder、harness 上下文回显时故障转移。

## 2026-12-03 → 2026-12-05

- **Skills Hub** (`docs/skills-hub/`) —— 集中式 hub、`~/.agents/skills` 作为唯一权威存储、向所有 harness 同步符号链接、profiles、重复技能检测、`9router-skills` MCP 适配器。
- **Code Mode M2** (`docs/code-mode/`) —— 沙箱 `run_code`、委托上游鉴权、资源上报与 API 接口、`@9router/code-mode-client` SDK。
- **编排自动角色** (`spec 001`) —— 从统计数据自动推导模型角色并分配给 combo 编排。

## 2026-11-28 → 2026-12-02

- **Model Agents** 在 agent 图中实时跟踪每个请求，自动跟踪真实聊天请求。
- **Prompt Instructions** 独立管理页面，按指令归因请求。
- **Web Fetch & Search** 仪表盘 provider；审计 web mirror 回复。
- **Gemini Web** provider：原生响应处理、格式转换器、浏览器走代理、上下文 + 判官回退链。
- **Copilot** 实时模型列表按账号权益进行限制。
- **Token saver** 在提示超出上下文预算时折叠较早的历史轮次。
- **Open-SSE services** 更新（wall 检测与规范化、配额回退、空响应故障转移）。
- 修复：key-limit 预算从正在使用的 key 读取、防护 `/v1/models` 中的空模型 id、清理孤立 `function_call_output`、自动续写被截断的单模型回复、重试 OpenCode 中毒的 H2 会话。

---

## 功能规格索引

`specs/` 中每个编号规格对应上述一个条目：

| Spec | 功能 |
| --- | --- |
| 001 | 编排自动角色 |
| 002 | Combo 自动屏蔽失败模型 |
| 003 | 自动响应缓存 |
| 004 | 内置 MCP Hub OAuth 客户端 |
| 005 | 缓存 v2 升级 |
| 006 | Quota tracker 扩展 |
| 007 | 有界 agent 委托 |
| 008 | 配额回退跟踪 |
| 009 | 配额数据源扩展 |
| 010 | 完整 i18n 实现 |
| 011 | 统一 Model Agents 与 Delegation |
| 012 | Delegation v2 主动防护 |
| 013 | 缓存标签页与响应缓存 v3 |
| 014 | 跨 provider 与全局缓存作用域 |
| 015 | 工具请求缓存与提示锚点 |
| 016 | 缓存 v4（语义、路由规则、脱敏、Redis L2） |
| 017 | OpenCode 模型刷新 |
| 018 | Combo 上下文上限预检 |
| 019 | 语义缓存安全 |
| 020 | Agent 工作流管线 |
| 021 | 聊天驱动的工作流自动化 |
| 022 | 双存储持久化 |
| 023 | Combo 错误处理与韧性 |
| 024 | Provider 模型自动同步 |
| 025 | MCP Hub 集中 OAuth |
| 026 | Combo 排除升级 |
| 027 | 混合存储卸载 |
| 028 | Code Mode 性能升级 |

---

翻译：[`i18n/CHANGES.*.md`](./) —— 要添加语言，把 `CHANGES.md` 复制为
`i18n/CHANGES.<locale>.md`，翻译它，然后加入上方的切换器。
