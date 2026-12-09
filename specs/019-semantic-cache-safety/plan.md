# Implementation Plan: Semantic Cache Safety & Accuracy

**Branch**: `019-semantic-cache-safety` | **Date**: 2026-12-09 | **Spec**: [spec.md](./spec.md)

## Summary

Eliminate false-positive semantic cache hits (such as Pi `"hi"` matching a `skill selector` `"[]"` entry) by:
1. Isolating semantic matching by `systemHash` (SHA-256 of normalized system prompt) across L1 and L2.
2. Changing `extractPromptText(body)` to extract only non-system messages (prioritizing the tail / latest user prompt within 8,000 chars).
3. Upgrading `computeTextEmbedding` from `SEMANTIC_DIMS = 128` (with char 3-grams) to `SEMANTIC_DIMS = 2048` (word unigrams + bigrams only, no char 3-grams).
4. Gating `isSemanticEligible` to reject requests with tool signals (regardless of `allowToolRequests`) and multi-turn requests (`nonSystemMessages.length > 2`).
5. Recording `semanticScore` and `matchedCacheKey` in `requestDetails` on semantic hits.

## Technical Context

- **Runtime**: Node.js ESM (`open-sse/` + Next.js App Router `src/`), SQLite via `better-sqlite3`.
- **Testing**: Vitest (`pnpm --dir tests exec vitest run ...`).
- **Key Files**:
  - `open-sse/services/responseCache.js` — `SEMANTIC_DIMS`, `computeTextEmbedding`, `extractPromptText`, `extractSystemHash`, `isSemanticEligible`, `matchesSemanticScope`, `getCachedResponseAsync`, `recordCachedResponse`
  - `open-sse/handlers/chatCore.js` — pass `systemHash` into `getCachedResponseAsync`, record `semanticScore` and `matchedCacheKey` in `saveRequestDetail`
  - `open-sse/handlers/chatCore/nonStreamingHandler.js`, `streamingHandler.js`, `sseToJsonHandler.js` — pass `systemHash` to `recordCachedResponse` (or derive from `cacheSystemHash` passed in or `promptText` / `systemHash`)
  - `src/lib/db/migrations/009-semantic-cache-safety.js` & `src/lib/db/migrations/index.js` & `src/lib/db/schema.js` — add `systemHash TEXT DEFAULT NULL` column to `responseCache`
  - `src/lib/db/repos/responseCacheRepo.js` — persist and return `systemHash` in `getL2CachedResponse`, `setL2CachedResponse`, `listL2SemanticCandidates`
  - `tests/unit/response-cache-semantic-safety.test.js` — unit tests for all 5 fixes and incident replay

## Project Structure

```text
open-sse/
  services/responseCache.js
  handlers/chatCore.js
  handlers/chatCore/nonStreamingHandler.js
  handlers/chatCore/streamingHandler.js
  handlers/chatCore/sseToJsonHandler.js
src/lib/db/
  migrations/009-semantic-cache-safety.js
  migrations/index.js
  schema.js
  repos/responseCacheRepo.js
tests/unit/
  response-cache-semantic-safety.test.js
```

## Design Decisions

1. **System Prompt Isolation (`systemHash`)**:
   - Helper `extractSystemHash(body)` collects `body.system` (string or array of text blocks) and any `messages` with `role === "system"` or `role === "developer"`, normalizes whitespace, and returns `""` if empty or `sha256` hex otherwise.
   - `matchesSemanticScope(entry, ctx, policy)` checks `(entry.systemHash || "") === (ctx.systemHash || "")` before any scope bypass (`global`, `cross-provider`, etc.).
   - Old L2 rows have `systemHash = NULL` (treated as `""`). If `ctx.systemHash` is non-empty, they will never match.
2. **User-Focused `extractPromptText(body)`**:
   - Excludes `body.system` and `role === "system" | "developer"` messages (already captured by `systemHash`).
   - Joins remaining messages and takes the **last** 8,000 chars (`slice(-8000)`) so the latest user turn is always preserved.
3. **2048-dim Embedding without Char 3-grams**:
   - `SEMANTIC_DIMS = 2048`, word weight `2.0`, bigram weight `1.5`, char 3-grams removed.
   - Old 128-dim embeddings in L2 fail `a.length !== b.length` in `cosineSimilarity` and return `0`, safely invalidating stale 128-dim vectors without needing a destructive migration.
4. **Strict Semantic Eligibility**:
   - `isSemanticEligible(body, policy)` checks `requestHasToolSignals(body, { allowToolRequests: false })` (never allow tool requests into semantic lookup, even when `policy.allowToolRequests` is true for exact cache).
   - Also checks `countNonSystemTurns(body) <= 2` (single user turn or 1 assistant + 1 user).
5. **Observability**:
   - In `getCachedResponseAsync`, attach `key: bestKey` to the returned semantic hit object.
   - In `chatCore.js`, include `semanticScore: cached.semanticScore ?? null` and `matchedCacheKey: cached.key ?? null` in `saveRequestDetail` response metadata when `cached.layer === "semantic"`.
