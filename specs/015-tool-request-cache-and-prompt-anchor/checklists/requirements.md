# Specification Quality Checklist: Tool-Schema Request Caching & Prompt Cache Auto-Anchor Control

- [x] Opt-in safety: `allowToolRequests` defaults to `false` and never caches `tool_calls` responses or `tool_result` turns
- [x] Prompt Cache auto-anchoring defaults to `true` (backward compatible) and is controllable from UI
- [x] All requirements testable and bounded
