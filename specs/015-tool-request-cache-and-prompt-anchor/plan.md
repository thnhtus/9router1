# Implementation Plan: Tool-Schema Request Caching & Prompt Cache Auto-Anchor Control

**Branch**: `015-tool-request-cache-and-prompt-anchor` | **Date**: 2026-12-08 | **Spec**: [spec.md](file:///Users/thanhtu1/persona/9router1/specs/015-tool-request-cache-and-prompt-anchor/spec.md)

## Summary

1. Add `allowToolRequests` (default `false`) to `responseCacheConfig.js` and update `requestHasToolSignals` in `responseCache.js` so static `tools` schemas can be cached when `allowToolRequests` is enabled (while still bypassing `tool_result`/`role: "tool"` history and forced `tool_choice`, and never caching responses containing `tool_calls`).
2. Add `autoPromptCache` (default `true`) to `responseCacheConfig.js` and gate `anchorClaudeCache` / `anchorOpenRouterCache` / `prompt_cache_key` in `chatCore.js`.
3. Expose both toggles in `/api/response-cache`, `/api/settings`, and `ResponseCacheCard.js`.

## Constitution Check

- **I. Provider-Agnostic Engine**: PASS — All changes in `open-sse/` stay decoupled from `src/`.
- **II. Format Fidelity**: PASS — `tools` remain in normalized cache key; `sourceFormat` preserved.
- **III. Fail-Open**: PASS — Tool-call responses are still rejected by `responseHasToolCalls` on write.
- **IV. Config-Driven**: PASS — Both flags driven by env vars, settings DB, and runtime overrides.
- **V. Evidence-Verified**: PASS — Verified with Vitest, ESLint, and `npm run build`.
