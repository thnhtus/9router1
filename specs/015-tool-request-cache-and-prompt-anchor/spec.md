# Feature Specification: Tool-Schema Request Caching & Prompt Cache Auto-Anchor Control

**Feature Branch**: `015-tool-request-cache-and-prompt-anchor`

**Created**: 2026-12-08

**Status**: Draft

**Input**: User description: "Nâng cấp cho phép cache các request có định nghĩa tools khi response không gọi tool (opt-in), và hiển thị/điều khiển tự động chèn Prompt Cache breakpoints trên ResponseCacheCard"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Opt-In Caching for Requests with Static Tool Schemas (Priority: P1)

As a developer using coding agents (Claude Code, Cursor, OpenCode) that always attach a static `tools` array to every request, I want an opt-in setting (`Cache Tool Requests`) so repeated text-only prompts with `tools` defined can hit Response Cache when the response contains no `tool_calls`, while actual tool-call responses and forced-tool requests remain uncached.

**Why this priority**: Coding agents attach `tools` to 100% of requests even for plain Q&A/summarization turns; allowing safe caching when no `tool_calls` are produced increases cache hit rates without risking stale tool invocations.

**Independent Test**: Enable `allowToolRequests`, send a request containing `tools: [...]` that returns a plain text completion (`finish_reason: "stop"`), repeat the request, and verify the second call returns `x-9router-cache: hit`; send a request that returns `tool_calls` or has `tool_choice: "required"` / `role: "tool"` history and verify it is never cached.

**Acceptance Scenarios**:

1. **Given** `allowToolRequests` is `true`, **When** a request includes `tools` (with `tool_choice` omitted, `"auto"`, or `"none"`) and no `tool`/`tool_result` history messages, and upstream returns a plain text response without `tool_calls`, **Then** the response is cached and identical repeat requests hit cache.
2. **Given** `allowToolRequests` is `true`, **When** upstream returns `tool_calls` (or `stop_reason: "tool_use"`), **Then** the response is NOT cached.
3. **Given** `allowToolRequests` is `true`, **When** the request has `role: "tool"` / `tool_result` messages or forces a tool (`tool_choice: "required"` or `{ type: "function", ... }`), **Then** Response Cache bypasses the request (`reason: "tool_request"`).

---

### User Story 2 - Prompt Cache Auto-Anchor Control on Dashboard (Priority: P2)

As a 9Router user monitoring `/dashboard/usage?tab=cache`, I want a toggle (`Auto Prompt Cache`) on `ResponseCacheCard` controlling automatic injection of `cache_control` breakpoints (Claude/OpenRouter) and `prompt_cache_key` (OpenAI/Codex/Responses), so I can enable or disable upstream prompt cache anchoring directly from the Cache tab.

**Why this priority**: Prompt cache anchoring is already wired in `chatCore.js` but had no UI toggle or runtime setting; exposing it lets users control and observe upstream prompt caching alongside Response Cache v3.

**Independent Test**: Toggle `Auto Prompt Cache` off via `PATCH /api/response-cache`, send a Claude/OpenAI request through `chatCore`, and verify `anchorClaudeCache` / `prompt_cache_key` injection is skipped; toggle it back on and verify anchoring resumes.

**Acceptance Scenarios**:

1. **Given** `autoPromptCache` is `true` (default), **When** requests flow through `chatCore`, **Then** Claude/OpenRouter `cache_control` breakpoints and OpenAI `prompt_cache_key` are injected as before.
2. **Given** the user toggles `Auto Prompt Cache` off in `ResponseCacheCard`, **When** `PATCH /api/response-cache` updates `autoPromptCache: false`, **Then** `chatCore` skips automatic `cache_control` and `prompt_cache_key` injection.

---

### Edge Cases

- What happens when `allowToolRequests` is `false` (default)? Behavior MUST remain identical to before: any request with `tools` is bypassed.
- What happens when `tools` order or properties change slightly? `normalizeBody` continues to include `tools` in the hashed body so different tool definitions never collide.

## Requirements *(mandatory)*

- **FR-001**: `responseCacheConfig.js` MUST add `allowToolRequests` (default `false`, env `RESPONSE_CACHE_TOOLS_ENABLED`, setting `responseCacheToolsEnabled`) and `autoPromptCache` (default `true`, env `RESPONSE_CACHE_AUTO_PROMPT_CACHE`, setting `responseCacheAutoPromptCache`).
- **FR-002**: `requestHasToolSignals(body, { allowToolRequests })` MUST continue bypassing `role: "tool"`, `tool_calls`, `tool_use`, `tool_result` history items and forced `tool_choice` (`"required"`, `"any"`, or object), while allowing static `tools` definitions when `allowToolRequests` is `true`.
- **FR-003**: `chatCore.js` MUST gate `anchorClaudeCache`, `anchorOpenRouterCache`, and `prompt_cache_key` auto-injection on `getResponseCachePolicy().autoPromptCache !== false`.
- **FR-004**: `/api/response-cache`, `/api/settings`, and `ResponseCacheCard.js` MUST expose `allowToolRequests` (`Cache Tool Requests`) and `autoPromptCache` (`Auto Prompt Cache`).

## Success Criteria *(mandatory)*

- **SC-001**: Unit/integration tests verify tool-schema text responses cache when `allowToolRequests: true`, tool-call responses and `tool_result` turns never cache, and `autoPromptCache: false` skips breakpoint injection.
- **SC-002**: `npx eslint` and `npm run build` pass with 0 errors.
