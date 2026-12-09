# Feature Specification: Combo Context Limit Pre-Check & Adaptive Limit Learning

**Feature Branch**: `018-combo-context-limit-precheck`

**Created**: 2026-12-09

**Status**: Draft

**Input**: User description: "bổ sung bước lọc/pre-check context limit theo model trước khi dispatch trong combo, giữ nguyên các model context nhỏ trong combo (như gh/gpt-3.5-turbo-0613, gh/gpt-4o-mini)"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Pre-check & Skip/Demote Oversized Prompts Before Dispatch (Priority: P1)

When a combo (e.g., `worker`) contains both small-context models (such as `gh/gpt-3.5-turbo-0613` or `gh/gpt-4o-mini` with a 12,288-token prompt limit) and large-context models (128K–1M tokens), incoming requests with large prompts (e.g., ~38K tokens from coding agents with large system prompts and tool schemas) MUST automatically skip or demote models whose known prompt token limit cannot accommodate the request, routing directly to capable candidates without wasting an upstream 400 round-trip.

**Why this priority**: Eliminates avoidable 400 `prompt token count exceeds the limit` errors, reduces fallback latency, and avoids polluting combo health/failure counters on small-context models when handling large agentic prompts.

**Independent Test**: Call `handleComboChat` with a combo containing a 12K-limit model ahead of a 128K-limit model and a ~38K-token payload; verify `handleSingleModel` is never invoked for the 12K model and succeeds on the 128K model on the first attempt.

**Acceptance Scenarios**:

1. **Given** a combo `[gh/gpt-3.5-turbo-0613, oc/big-pickle]` where `gh/gpt-3.5-turbo-0613` has a known prompt limit of 12,288 tokens and a request payload estimates ~38,000 tokens, **When** `handleComboChat` dispatches the request, **Then** `gh/gpt-3.5-turbo-0613` is skipped and `oc/big-pickle` is tried first.
2. **Given** the same combo and a small request (~2,000 tokens), **When** `handleComboChat` dispatches the request, **Then** `gh/gpt-3.5-turbo-0613` is NOT skipped and remains eligible in its normal order.
3. **Given** a request whose estimated tokens are near a model's limit (ambiguous zone, e.g., 85%–125% of limit), **When** `handleComboChat` orders candidates, **Then** the model is demoted behind larger-context candidates rather than hard-dropped.

---

### User Story 2 - Provider-Aware Limits & Learn-on-400 (Priority: P1)

Provider-specific prompt limits (like GitHub Copilot's 12,288-token cap on `gpt-4o-mini` and `gpt-3.5-turbo-0613`, which differs from OpenAI's native 128K context window) MUST be tracked per `(provider, model)` rather than relying solely on global model-name defaults (`200000`). Additionally, whenever any upstream returns a 400 error stating a numeric prompt token limit (e.g., `prompt token count of 37997 exceeds the limit of 12288`), the router MUST learn and cache that limit for `(provider, model)` so subsequent requests avoid repeating the same 400.

**Why this priority**: Static capability tables cannot keep up with per-provider policy caps (especially GitHub Copilot utility/mini model caps or retired model IDs not present in `/models`). Learning from live 400 responses guarantees accuracy even for uncatalogued models.

**Independent Test**: Dispatch a large prompt to a model with no prior known limit, simulate an upstream 400 `"prompt token count of 37997 exceeds the limit of 12288"`, then dispatch a second large prompt in the same combo; verify the second request skips that model without calling `handleSingleModel`.

**Acceptance Scenarios**:

1. **Given** GitHub Copilot `/models` catalog returns `capabilities.limits.max_prompt_tokens` for a model, **When** the catalog is expanded/cached, **Then** that per-provider prompt limit is registered in the runtime prompt-limit store.
2. **Given** an uncatalogued model `(github, gpt-3.5-turbo-0613)` returns HTTP 400 with `"prompt token count of 37997 exceeds the limit of 12288"`, **When** `handleComboChat` processes the 400 error, **Then** it extracts `12288` and stores it for `(github, gpt-3.5-turbo-0613)` so subsequent requests pre-skip it.

---

### User Story 3 - Safe Fallback Guard When All Models Appear Small (Priority: P2)

Because token estimation without a full model-specific tokenizer is approximate, if every candidate in a combo exceeds its estimated threshold, the router MUST NOT reject the entire combo before trying; instead, it MUST fall back to trying the candidates with the largest known limits.

**Why this priority**: Prevents false-positive rejections caused by conservative character-to-token heuristics.

**Independent Test**: Call `handleComboChat` with a combo where every member has a 12K limit and a ~14K estimated prompt; verify `handleComboChat` still attempts at least the best candidate instead of returning a synthetic pre-flight error.

**Acceptance Scenarios**:

1. **Given** all combo members are above the skip threshold for a request, **When** `handleComboChat` prepares the candidate list, **Then** it retains the highest-limit candidates so the request still has a chance to succeed upstream.

### Edge Cases

- **Payload shapes**: Requests may use OpenAI `messages`, Responses API `input`, Anthropic `system` + `messages`, or Gemini `contents`, plus `tools` / `functions` schemas. Token estimation MUST include `system`, `messages`/`input`/`contents`, and `tools`.
- **Same model name across providers**: `openai/gpt-4o-mini` (128K) vs `github/gpt-4o-mini` (12,288) MUST be keyed by `(provider, model)` so learning `12288` on `github` does not penalize `openai`.
- **Missing or unknown limit**: Models with no known prompt limit or only global default (`200000`) MUST NOT be falsely skipped.
- **Combo trace & observability**: Skipped candidates in `handleComboChat` MUST be recorded in `trace.failed(...)` with a clear reason (e.g., `skipped: estimated ~38000 tokens > limit 12288`) without counting as a provider health failure.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST provide a fast, dependency-free prompt token estimator covering `messages`, `input`, `contents`, `system`, and `tools` in a request body.
- **FR-002**: System MUST maintain a provider-scoped prompt-limit registry `(provider, model) -> maxPromptTokens`, populated from:
  - Live provider catalog metadata (e.g. GitHub Copilot `capabilities.limits.max_prompt_tokens` in `copilotModels.js`),
  - Explicit known provider-model overrides/caps where `capabilities.js` global defaults are too high (e.g., `github` legacy/mini 12K caps), and
  - Dynamic learning from upstream 400 error messages matching prompt-limit overflow patterns (`exceeds the limit of <N>`, `maximum context length is <N> tokens`, etc.).
- **FR-003**: Before dispatching candidates in `handleComboChat`, the system MUST evaluate each candidate's `effectivePromptLimit`:
  - Skip candidates where `estimatedTokens > limit * 1.25` (hard-skip margin to avoid false positives from heuristic estimation).
  - Demote candidates in the ambiguous band (`limit * 0.85 <= estimatedTokens <= limit * 1.25`) behind candidates with ample headroom.
- **FR-004**: If all candidates in a combo would be hard-skipped, the system MUST retain at least the highest-limit candidate(s) rather than failing pre-flight.
- **FR-005**: Skipped candidates MUST be recorded in `comboTrace` without incrementing combo member failure/health penalties.

### Key Entities

- **PromptLimitEntry**: `{ maxPromptTokens: number, source: "catalog" | "learned" | "capabilities", updatedAt: number }` keyed by `provider/model`.
- **ContextFitClassification**: `"fit"` | `"tight"` (demote) | `"oversized"` (skip).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Requests >= 16K estimated tokens targeting a combo containing `gh/gpt-3.5-turbo-0613` or `gh/gpt-4o-mini` skip those 12K-capped models on dispatch without issuing a failing upstream HTTP request (after seed/catalog or 1 learned 400).
- **SC-002**: Requests <= 8K estimated tokens preserve the exact existing combo order and continue to utilize `gh/gpt-3.5-turbo-0613` / `gh/gpt-4o-mini`.
- **SC-003**: All new and existing combo unit tests pass under `vitest`.
