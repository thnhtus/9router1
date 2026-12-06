---
description: "Task list for Built-in MCP Hub OAuth Client (004-mcp-hub-oauth-client)"
---

# Tasks: Built-in MCP Hub OAuth Client

**Input**: Design documents from `specs/004-mcp-hub-oauth-client/`  
**Prerequisites**: `plan.md`, `spec.md`, `research.md`, `data-model.md`, `contracts/api-contracts.md`

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: `US1` (Hub OAuth + Code Mode MVP), `US2` (Auto-Refresh & `needs_auth`), `US3` (Manual Client), `US4` (Direct OAuth Coexistence & Disconnect)

---

## Phase 1: Setup & Schema

**Purpose**: Database schema v11 and shared encryption helpers.

- [x] T001 Bump `SCHEMA_VERSION` to `11` and add `mcpOAuthTokens` and `mcpOAuthStates` table definitions + indexes in `src/lib/db/schema.js`
- [x] T002 [P] Export `encryptJsonBlob(obj)` and `decryptJsonBlob(blob)` helpers reusing `deriveKey()` in `src/lib/mcp/secretStore.js`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Core OAuth repository, SDK `OAuthClientProvider`, SSRF fetch export, and callback guard exemption.

**⚠️ CRITICAL**: No user story work begins until this phase is complete.

- [x] T003 Create `src/lib/db/repos/mcpOAuthRepo.js` with `getOAuthRecord`, `saveOAuthCredentials`, `updateOAuthStatus`, `clearOAuthTokens`, `deleteOAuthRecord`, `createOAuthState`, `consumeOAuthState` (atomic single-use + TTL purge), and `maskOAuthMeta`
- [x] T004 [P] Add `resolveServerAuthMode(config)` helper and attach `oauthMeta` on server reads + cascade delete in `src/lib/db/repos/mcpServersRepo.js`
- [x] T005 [P] Export `createSsrfCheckedFetch` from `src/lib/mcp/upstreamClient.js` for reuse by OAuth discovery/token fetch
- [x] T006 [P] Exempt exact path `/api/mcp-hub/oauth/callback` from `LOCAL_ONLY_PATHS` and `PROTECTED_API_PATHS` in `src/dashboardGuard.js` (keeping `/start`, `/status`, `/disconnect` protected)
- [x] T007 Implement `src/lib/mcp/oauthProvider.js` (`HubOAuthProvider` supporting `mode: "interactive"` and `mode: "background"`, `McpOAuthRequiredError`, `resolveOAuthRedirectUri(request)`, `getOAuthRedactionValues(serverId)`, and per-server single-flight refresh lock)

**Checkpoint**: Foundation ready — user story implementation can now begin.

---

## Phase 3: User Story 1 - Hub OAuth Connect (DCR + PKCE) + Code Mode Execution (Priority: P1) 🎯 MVP

**Goal**: Authenticate a `hub_oauth` MCP server via Dashboard popup (DCR + PKCE S256) and execute its tools inside Code Mode with full secret redaction.

**Independent Test**: `npx vitest run -c tests/vitest.config.js tests/unit/mcp-oauth-repo.test.js tests/unit/mcp-oauth-codemode-e2e.test.js`

### Tests for User Story 1

- [x] T008 [P] [US1] Write unit tests for `mcpOAuthRepo` (encryption round-trip, single-use state consumption, expired state rejection, `maskOAuthMeta`) in `tests/unit/mcp-oauth-repo.test.js`
- [x] T009 [P] [US1] Write E2E unit test with local mock OAuth 2.1 (DCR + PKCE) + MCP HTTP server → `9router__get_code_api` + `9router__run_code` + token redaction in `tests/unit/mcp-oauth-codemode-e2e.test.js`

### Implementation for User Story 1

- [x] T010 [P] [US1] Implement `POST /api/mcp-hub/servers/[id]/oauth/start` in `src/app/api/mcp-hub/servers/[id]/oauth/start/route.js`
- [x] T011 [P] [US1] Implement `GET /api/mcp-hub/oauth/callback` (code exchange, HTML-escaped self-closing popup with same-origin `postMessage`, `BroadcastChannel`, `localStorage`) in `src/app/api/mcp-hub/oauth/callback/route.js`
- [x] T012 [P] [US1] Implement `GET /api/mcp-hub/servers/[id]/oauth/status` in `src/app/api/mcp-hub/servers/[id]/oauth/status/route.js`
- [x] T013 [US1] Wire `HubOAuthProvider` (`mode: "background"`) and OAuth redaction values into `StreamableHTTPClientTransport` / `SSEClientTransport` and `appendStderr` in `src/lib/mcp/upstreamClient.js`
- [x] T014 [US1] Update `hubManager.js` (`ensureConnected`, `profileSecrets`, `getProfileAggregatedTools`) and `src/lib/mcp/codeMode/index.js` (`createProfileBridge`) to support `hub_oauth` and scrub OAuth `access_token` / `refresh_token` / `client_secret`
- [x] T015 [US1] Add **Connect OAuth** popup flow, popup-blocked fallback, and `postMessage`/`BroadcastChannel`/`localStorage` listener in `src/app/(dashboard)/dashboard/mcp-hub/McpHubClient.js` and `src/app/(dashboard)/dashboard/mcp-hub/components/ServerDetailDrawer.js`

**Checkpoint**: User Story 1 works end-to-end — OAuth MCP servers can log in via popup and run in Code Mode.

---

## Phase 4: User Story 2 - Silent Token Auto-Refresh & Graceful `needs_auth` Degradation (Priority: P1)

**Goal**: Automatically refresh expired tokens with single-flight locking, and degrade gracefully to `needs_auth` without breaking other servers in the profile when refresh fails.

**Independent Test**: `npx vitest run -c tests/vitest.config.js tests/unit/mcp-oauth-provider.test.js`

### Tests for User Story 2

- [x] T016 [P] [US2] Write tests for concurrent single-flight refresh, rotating refresh tokens, and 401/`invalid_grant` → `needs_auth` fail-open isolation in `tests/unit/mcp-oauth-provider.test.js`

### Implementation for User Story 2

- [x] T017 [US2] Handle `UnauthorizedError` / refresh failure in `src/lib/mcp/oauthProvider.js` and `src/lib/mcp/hubManager.js` (transition to `needs_auth`, clear invalid tokens while keeping `clientInfo`/`manualClient`, emit actionable reconnect error without failing sibling servers)
- [x] T018 [US2] Surface `Needs auth` status badge and 1-click **Reconnect OAuth** button in `src/app/(dashboard)/dashboard/mcp-hub/McpHubClient.js` and `src/app/(dashboard)/dashboard/mcp-hub/components/ServerDetailDrawer.js`

**Checkpoint**: Expired tokens refresh silently; revoked tokens isolate cleanly to `needs_auth`.

---

## Phase 5: User Story 3 - Manual Pre-Registered OAuth Client (`clientId` / `clientSecret` / `scopes`) (Priority: P2)

**Goal**: Support providers without DCR by allowing optional pre-registered client credentials and custom scopes.

### Implementation for User Story 3

- [x] T019 [US3] Support `oauthManualClient` (`clientId`, `clientSecret`, `scopes`) in `src/app/api/mcp-hub/servers/route.js` and `src/app/api/mcp-hub/servers/[id]/route.js` (plus validation rejecting `hub_oauth` + `delegatedAuth.enabled`)
- [x] T020 [US3] Wire `manualClient` into `HubOAuthProvider.clientInformation()`, `clientMetadata.scope`, and `getOAuthRedactionValues()` in `src/lib/mcp/oauthProvider.js`
- [x] T021 [US3] Add collapsible **OAuth Client Credentials (optional)** fields (`Client ID`, `Client Secret`, `Scopes`) to `src/app/(dashboard)/dashboard/mcp-hub/components/ServerModal.js`
- [x] T022 [US3] Add manual-client test cases (skipping DCR, sending `client_secret` & `scope`, masking in `oauthMeta`) to `tests/unit/mcp-oauth-provider.test.js`

**Checkpoint**: Non-DCR OAuth providers work with manual credentials and masked secrets.

---

## Phase 6: User Story 4 - Direct OAuth Coexistence, Mode Switching & Disconnect (Priority: P2)

**Goal**: Keep `Direct OAuth` backward-compatible, default new OAuth servers to `Hub OAuth`, allow switching modes, and support **Disconnect OAuth**.

### Implementation for User Story 4

- [x] T023 [P] [US4] Implement `POST /api/mcp-hub/servers/[id]/oauth/disconnect` in `src/app/api/mcp-hub/servers/[id]/oauth/disconnect/route.js`
- [x] T024 [P] [US4] Update `src/lib/mcp/harnessSync.js` so only `resolveServerAuthMode(srv.config) === "direct_oauth"` servers are included in `directOAuthServers`
- [x] T025 [US4] Update `ServerModal.js` (3-way Auth Mode selector: `Standard`, `Hub OAuth (recommended for Code Mode)`, `Direct OAuth (harness-side)`), `AiAddServerModal.js` (default detected OAuth servers to `hub_oauth`), `ServerDetailDrawer.js` (**Disconnect OAuth** button), and `McpHubClient.js` (status badges & filters)
- [x] T026 [US4] Add coexistence & disconnect tests (legacy `directOAuth: true`, `hub_oauth` excluded from `directOAuthServers`, `/oauth/disconnect` cleanup) in `tests/unit/mcp-oauth-provider.test.js`

**Checkpoint**: Both `Hub OAuth` and `Direct OAuth` coexist cleanly with 0 regressions.

---

## Phase 7: Polish, Security Hardening & Verification

**Purpose**: Final cross-cutting verification against Constitution Principle V.

- [x] T027 Run full OAuth + Code Mode Vitest suites: `npx vitest run -c tests/vitest.config.js tests/unit/mcp-oauth-*.test.js tests/unit/code-mode-*.test.js`
- [x] T028 Run ESLint on all touched paths: `npx eslint src/lib/mcp/ src/lib/db/ src/dashboardGuard.js src/app/api/mcp-hub/ src/app/\(dashboard\)/dashboard/mcp-hub/ tests/unit/mcp-oauth-*.test.js`
- [x] T029 Run `npm run build` and verify zero build/trace errors
- [x] T030 Execute live verification checklist from `specs/004-mcp-hub-oauth-client/quickstart.md` against running server on `:20128` (unauthenticated callback exemption, `oauthMeta` in `/api/mcp-hub/servers`, `/dashboard/mcp-hub` 200, DCR+PKCE `/oauth/start` -> `/oauth/callback` -> `/mcp` `tools/list`, `/oauth/disconnect`, mutual-exclusion 400)

---

## Dependencies & Execution Order

- **Phase 1 (Setup & Schema)** → **Phase 2 (Foundational)** blocks all user stories (`US1`–`US4`).
- **Phase 3 (`US1`)** is the MVP and must complete before `US2`–`US4` UI wiring, though `US3` repo/API validation and `US4` `harnessSync.js` can proceed in parallel once Phase 2 is done.
- **Phase 7 (Verification)** runs after all desired stories are complete.
