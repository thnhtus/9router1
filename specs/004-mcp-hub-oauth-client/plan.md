# Implementation Plan: Built-in MCP Hub OAuth Client

**Branch**: `004-mcp-hub-oauth-client` | **Date**: 2026-12-06 | **Spec**: [spec.md](./spec.md)  
**Input**: Feature specification from `specs/004-mcp-hub-oauth-client/spec.md`

## Summary

Add a built-in OAuth 2.1 client (`Hub OAuth`) to 9Router's MCP Hub using `@modelcontextprotocol/sdk`'s `OAuthClientProvider` (`auth()`, `StreamableHTTPClientTransport`, `SSEClientTransport`), enabling remote OAuth MCP servers to authenticate once via a Dashboard popup and execute seamlessly inside **Code Mode** (and across all connected harnesses) without `mcp-remote`. Supports automatic RFC 7591 DCR + PKCE S256, optional manual pre-registered client credentials, single-flight silent token refresh, fail-open `needs_auth` degradation, and full coexistence with legacy `Direct OAuth` and `Delegated Auth`.

## Technical Context

**Language/Version**: JavaScript (ESM) on Node.js ≥ 22.5, React 19, Next.js 16.5 (App Router + Webpack standalone)  
**Primary Dependencies**: `@modelcontextprotocol/sdk` (`^1.32.2` — already installed; zero new npm dependencies), `node:crypto` (AES-256-GCM via `secretStore.js`)  
**Storage**: SQLite via `src/lib/db/driver.js` (`bun:sqlite` → `better-sqlite3` → `node:sqlite` → `sql.js`), `SCHEMA_VERSION = 11` (`mcpOAuthTokens`, `mcpOAuthStates`)  
**Testing**: Vitest (`npx vitest run -c tests/vitest.config.js ...`) with local in-process mock OAuth 2.1 + MCP HTTP server  
**Target Platform**: Cross-platform (`9router-app` Next.js standalone & `9router` CLI on macOS, Linux, Windows)  
**Project Type**: Full-stack Next.js web dashboard + MCP Hub gateway  
**Performance Goals**: Single-flight token refresh under concurrent Code Mode calls; < 5ms DB lookup for cached credentials  
**Constraints**: All OAuth HTTP requests MUST pass `createSsrfCheckedFetch({ allowLocalNetwork })`; OAuth tokens/secrets MUST never enter the QuickJS/isolated-vm sandbox or unredacted logs; callback route MUST work on localhost, custom ports, and HTTPS tunnels  
**Scale/Scope**: Per-server Hub OAuth credentials for dozens of MCP servers and concurrent Code Mode sessions

## Constitution Check

*GATE: Checked pre-Phase 0 and post-Phase 1 against `.specify/memory/constitution.md`.*

| Principle / Constraint | Compliance | Notes |
| --- | --- | --- |
| **I. Provider-Agnostic Engine** | ✅ Pass | Feature lives in `src/lib/mcp/`, `src/lib/db/`, `src/app/api/mcp-hub/`, and `src/app/(dashboard)/dashboard/mcp-hub/`; does not touch or couple `open-sse/`. |
| **II. Format Fidelity Through Translators** | ✅ N/A | Does not modify LLM provider translators. |
| **III. Fail-Open, Degrade Gracefully** | ✅ Pass | If token refresh fails, only the affected server transitions to `needs_auth`; other servers in the same profile continue working in Code Mode and MCP sessions. |
| **IV. Config-Driven, Never Hardcoded** | ✅ Pass | Zero new dependencies; `authMode` and manual OAuth settings are config-driven per server in SQLite. |
| **V. Evidence-Verified Change** | ✅ Pass | Plan & tasks specify exact `vitest`, `eslint`, `npm run build`, and live `:20128` verification commands. |
| **Platform & Data Constraints** | ✅ Pass | Uses `@/lib/db/driver.js` + `src/lib/db/repos/*` + `SCHEMA_VERSION = 11`; AES-256-GCM via `secretStore.js`; `/api/mcp-hub/oauth/callback` exempted via single-use 256-bit `state` while `/start`, `/status`, `/disconnect` keep dashboard + local-only guard. |

## Project Structure

### Documentation (this feature)

```text
specs/004-mcp-hub-oauth-client/
├── spec.md
├── research.md
├── data-model.md
├── quickstart.md
├── plan.md
├── tasks.md
└── contracts/
    └── api-contracts.md
```

### Source Code (repository root)

```text
src/
├── dashboardGuard.js                                          # Exempt GET /api/mcp-hub/oauth/callback only
├── lib/
│   ├── db/
│   │   ├── schema.js                                          # SCHEMA_VERSION = 11 + mcpOAuthTokens, mcpOAuthStates
│   │   └── repos/
│   │       ├── mcpOAuthRepo.js                                # NEW: encrypted OAuth token/state CRUD + masked DTO
│   │       └── mcpServersRepo.js                              # authMode normalization, oauthMeta join, manualClient patch
│   └── mcp/
│       ├── secretStore.js                                     # Generic encryptJsonBlob / decryptJsonBlob helpers
│       ├── oauthProvider.js                                   # NEW: HubOAuthProvider (interactive + background), single-flight refresh, redirectUri resolver
│       ├── upstreamClient.js                                  # Export createSsrfCheckedFetch, attach authProvider, OAuth secret redaction
│       ├── hubManager.js                                      # Allow hub_oauth connect, needs_auth isolation, OAuth secret redaction
│       ├── harnessSync.js                                     # Push only direct_oauth to directOAuthServers
│       └── codeMode/index.js                                  # Include OAuth secrets in createProfileBridge() redaction
├── app/
│   ├── api/mcp-hub/
│   │   ├── oauth/callback/route.js                            # NEW: GET OAuth callback -> token exchange -> popup HTML
│   │   └── servers/
│   │       ├── route.js                                       # Accept authMode / oauthManualClient, reject hub_oauth + delegatedAuth
│   │       └── [id]/
│   │           ├── route.js                                   # Same on PATCH + cascade delete cleanup
│   │           └── oauth/
│   │               ├── start/route.js                         # NEW: POST start PKCE/DCR flow
│   │               ├── status/route.js                        # NEW: GET masked OAuth status
│   │               └── disconnect/route.js                    # NEW: POST clear tokens & close client
│   └── (dashboard)/dashboard/mcp-hub/
│       ├── McpHubClient.js                                    # OAuth status badges, Connect/Reconnect popup listener, Direct vs Hub OAuth
│       └── components/
│           ├── ServerModal.js                                 # Auth mode selector (None / Hub OAuth / Direct OAuth) + manual client inputs
│           ├── ServerDetailDrawer.js                          # OAuth status card, Connect/Reconnect/Disconnect buttons
│           └── AiAddServerModal.js                            # Default detected OAuth servers to hub_oauth
tests/unit/
├── mcp-oauth-repo.test.js                                     # NEW: DB encryption, state TTL/single-use, masking
├── mcp-oauth-provider.test.js                                 # NEW: DCR + PKCE + manual client + single-flight refresh + 401 needs_auth
└── mcp-oauth-codemode-e2e.test.js                             # NEW: Local mock OAuth+MCP server -> Code Mode run + secret redaction
```

**Structure Decision**: Extends the existing Next.js App Router + `src/lib/mcp/` + `src/lib/db/repos/` architecture directly, keeping zero new dependencies and matching existing `mcpProfiles` / `codeModeRuns` conventions.

## Complexity Tracking

No constitution violations. Dedicated `mcpOAuthTokens` / `mcpOAuthStates` tables are simpler and safer than overloading `mcpServers.secretsEncrypted` because background token refresh and user header edits never race.
