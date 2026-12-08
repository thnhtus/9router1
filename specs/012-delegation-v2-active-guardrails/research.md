# Research & Design Decisions: Delegation v2

**Feature**: `012-delegation-v2-active-guardrails` | **Date**: 2026-12-08

## Decision 1: Moving Passive Scan from `handleSingleModelChat` to `dispatchChat`
- **Problem**: `handleSingleModelChat` runs inside `while (true)` per provider connection. A `429` or transport retry across 3 connections created 3 identical scan entries in `__9routerDelegationScanState`, and `dispatchChat` also couldn't see scan results before `resolveSmartChoice` ran.
- **Choice**: Run `recordAndEmitDelegationRedFlags` once at the top of `dispatchChat` (stored in a `WeakMap` keyed by `request`, with `model: modelStr`), and read the cached `scanEntry` inside `handleSingleModelChat` (for `promptInstructionsText` nudge) and `resolveSmartChoice` (for `forceMinLevel: 4`).
- **Rationale**: Guarantees 1 scan per incoming `/v1/*` request and enables pre-routing escalation without re-scanning.

## Decision 2: Loop-Breaker Nudge via `promptInstructionsText`
- **Choice**: Append a short `[Delegation Loop-Breaker]` paragraph to `promptInstructionsText` inside `handleSingleModelChat` rather than mutating `body.messages`.
- **Rationale**: `promptInstructionsText` is already injected cleanly by `chatCore` across OpenAI, Claude, and Responses formats, leaving `body.messages` untouched for prompt-cache stability and client history fidelity.

## Decision 3: Read-Only vs Write Intent in `assessDelegationRisk`
- **Choice**: First check `DESTRUCTIVE_EXEC_PATTERN` (`drop table`, `alter table`, `truncate`, `production db`, `rm -rf`, `force push`). If absent and a `HIGH_RISK_RULES` keyword matches, check `READ_ONLY_INTENT_PATTERN` (English + Vietnamese: `explain`, `what`, `how`, `status`, `plan`, `review`, `check`, `audit`, `list`, `là gì`, `thế nào`, `còn gì`, `chưa làm`, `kiểm tra`, `giải thích`, `xem`) vs `MUTATING_INTENT_PATTERN` (`modify`, `edit`, `write`, `create`, `delete`, `implement`, `fix`, `migrate`, `run`, `execute`, `deploy`, `sửa`, `thêm`, `xóa`, `chạy`, `triển khai`). Pure read-only queries downgrade to `medium` (`minLevel: 2`); mixed or unclear prompts keep `high`.
- **Rationale**: Cuts false-positive `L4` escalations on Q&A turns without risking under-escalation on real mutations.

## Decision 4: Normalized Error Hashing
- **Choice**: Before hashing the first non-empty error line, strip ISO-8601 timestamps, time-of-day `HH:MM:SS`, UUIDs, `pid=1234`/`[1234]`, hex pointers/hashes (`0x...`, `>= 8` hex chars), `/tmp/...` paths, and `:line:col` suffixes (`:123:45`), collapsing whitespace.
- **Rationale**: Preserves the semantic error signature while preventing volatile runtime numbers from breaking `error-loop` streak detection.
