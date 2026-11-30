# AI OAuth free-tier report → 9router1 gap review

Date: 2026-11-30 · Reviewer: lead
Target report: `outputs/ai-oauth-providers-free-tier.md`

## Verdict: 0 items to add to 9router. Different market.

The report studies two SaaS markets: (A) user-identity/login platforms, (B)
delegated-connection / agent tool-OAuth platforms, (C) OSS self-hosted IdP.
9Router's "OAuth providers" is a third, non-overlapping thing: the AI model
backends you log into as a model source (Claude, Codex, Gemini, GitHub,
Cursor, Kimchi, …). None of the report's vendors are AI model providers, so
none belong in `open-sse/providers/registry`.

## Part A — identity/login platforms (Clerk, Supabase, Stytch, Auth0, WorkOS AuthKit, Logto, Zitadel, Firebase)

Not needed. 9Router ships its own dashboard login and already covers the
enterprise-SSO gap these vendors sell:
- Cookie + password + JWT: `src/proxy.js`, `src/app/api/auth/login/route.js`
- SAML: `src/lib/auth/saml.js`, `src/app/api/auth/saml/`, `docs/images/saml-login-screen.png`
- OIDC: `src/app/api/auth/oidc/{start,callback,test}/route.js`

→ All of Part A: skip.

## Part B — delegated-connection / agent tool platforms (Composio, Arcade, Nango, Pipedream, Paragon, Merge, WorkOS Pipes, Auth0 Token Vault)

Out of core scope. 9Router is a model-gateway, not a "connect user SaaS
accounts + tool calls" platform. It solves the token-refresh problem
internally for AI-provider accounts and does not consume these vendor
products:
- Own token refresh: `open-sse/services/tokenRefresh/` (providers.js etc.)
- Own MCP tool surface (internal, not these platforms): `src/app/api/mcp/[plugin]/`,
  `src/app/api/cli-tools/cowork-mcp-tools/route.js`, `docs/agent-bridge-mcp-status.md`

→ None integrated; none required for the router. Skip.

## Part C — OSS self-hosted IdP (Better Auth, Logto OSS, Zitadel)

N/A. 9Router is itself the self-hosted, local-first OSS app (SQLite in
`~/.9router`). It has no dependency on these IdPs.

## Registry cross-check (evidence)

`open-sse/providers/registry` categories: 101 apikey · 37 freeTier ·
25 oauth · 7 webCookie · 6 free. grep for the report's vendor names across
registry/README/docs finds no AI-provider entry named after any of them.

## Not verified
- Did not re-test current live free-tier caps of the report's vendors (not
  needed for the scope decision — 9Router does not integrate any of them).
