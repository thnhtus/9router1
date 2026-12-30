# Feature Specification: Feynman Research Tools MCP & Self-Contained Skills

**Feature Branch**: `050-feynman-research-mcp-skills`

**Created**: 2026-12-30

**Status**: Draft

**Input**: User description: "Port Feynman scientific research tools into 9Router MCP Hub and adapt Feynman research workflows as self-contained Skills Hub skills"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Scientific Literature & Preprint Search via MCP Hub (Priority: P1)

An AI coding or research client connected to 9Router wants to search primary academic literature, preprints, citations, and retraction/publication metadata without installing a separate research CLI or spawning a nested agent runtime. The user enables the built-in research tool adapter in MCP Hub, and any connected harness can immediately query across open scientific databases using its own active model.

**Why this priority**: Open scientific database search is the core utility behind Feynman's research capability. Exposing it directly as lightweight MCP tools lets every harness connected to 9Router perform grounded paper discovery immediately with zero duplicate agent loops.

**Independent Test**: Enable the research adapter in MCP Hub, connect a test MCP client, invoke literature search queries across multiple supported academic sources (including DOI lookups and preprint queries), and verify structured citations, abstracts, and metadata are returned without invoking an external CLI.

**Acceptance Scenarios**:

1. **Given** the research adapter is enabled in MCP Hub, **When** a client searches by topic, author, or DOI across supported scientific databases (arXiv, OpenAlex, Semantic Scholar, PubMed, Europe PMC, bioRxiv, medRxiv, Crossref), **Then** the adapter returns normalized paper metadata including title, authors, publication date, venue/source, identifiers (DOI/arXiv/PMID), citation counts where available, and abstract or full-text snippets.
2. **Given** a client requests full-text snippet retrieval from supported biomedical archives (such as Europe PMC), **When** matching open-access full text exists, **Then** paragraph boundaries and inline scientific terms are preserved clearly without corrupting technical notation.
3. **Given** an upstream academic database rate-limits or times out on a request, **When** the query fails, **Then** the tool enforces request pacing and returns a clear, actionable degradation message (including retry guidance or alternative source suggestions) rather than hanging indefinitely or crashing the hub.
4. **Given** a client supplies an invalid or empty query, or an unsupported source identifier, **When** the tool is called, **Then** it fails fast with a structured validation error explaining what parameter is invalid.

---

### User Story 2 - Self-Contained Feynman Research Skills in Skills Hub (Priority: P1)

A user wants to use Feynman's structured research workflows (such as deep research, literature review, paper-code audit, replication planning, peer review critique, comparison matrices, ML training recipes, paper drafting, and ELI5 explanations) from any harness synced with 9Router Skills Hub (Claude Code, Codex, Cursor, Hermes, AGY, Pi). Because Feynman's upstream skills act as thin wrappers referencing external slash-command prompt files and custom subagent definitions, Skills Hub adapts them into self-contained skill packages that work standalone across any harness.

**Why this priority**: Without adapting the workflow templates into self-contained skills, importing Feynman's skills produces incomplete instructions that reference unavailable `/deepresearch` or `/lit` commands and missing agent definitions.

**Independent Test**: Import or install the adapted Feynman skill pack into Skills Hub, sync to a target harness, open a conversation asking for a literature review or paper audit, and verify the loaded skill contains the complete step-by-step workflow, provenance requirements, and MCP research tool guidance without broken relative-path or missing slash-command references.

**Acceptance Scenarios**:

1. **Given** a user installs the Feynman research skill pack into Skills Hub, **When** the skills are inspected or read by an agent, **Then** every workflow skill contains complete, self-contained instructions (methodology, verification rules, output structure, and provenance sidecar format) rather than delegating to unavailable slash commands.
2. **Given** a skill originally relied on Feynman-specific multi-agent roles (`researcher`, `verifier`, `reviewer`, `writer`), **When** adapted for 9Router, **Then** the skill explicitly guides the active harness to either delegate those roles using its native subagent mechanism or execute the verification/review phases sequentially in single-agent mode.
3. **Given** a skill originally referenced `feynman alpha` CLI commands, **When** adapted for 9Router, **Then** it instructs the agent to prefer the 9Router research MCP tools first and fall back to standard web retrieval when optional capabilities are unavailable.
4. **Given** upstream Feynman releases updated workflows or skills, **When** the user checks for updates in Skills Hub, **Then** adapted skills remain compatible with Skills Hub's update, profile budgeting, and duplicate-detection workflows.
5. **Given** a user executes a research skill inside a software repository, **When** the skill writes deliverables (briefs, drafts, provenance files, or session logs), **Then** it honors the user's designated output directory or working directory instead of polluting unrelated application source trees unexpectedly.

---

### User Story 3 - Hugging Face Artifact & Metadata Discovery via MCP (Priority: P2)

A researcher or ML engineer using a connected harness wants to discover models, datasets, and Spaces on Hugging Face, inspect model cards, configurations, and dataset metadata, and read small repository text files to evaluate ML recipes without accidentally downloading multi-gigabyte weight files.

**Why this priority**: ML recipe and replication workflows depend heavily on checking real Hugging Face models, datasets, and training configs, yet bulk binary downloads would stall or exhaust local disk/memory.

**Independent Test**: Enable the research adapter, query Hugging Face models/datasets/Spaces, inspect a repository file list and README/config file, and verify that large binary weight formats are blocked from download with a clear explanation.

**Acceptance Scenarios**:

1. **Given** a client searches Hugging Face for models, datasets, or Spaces, **When** results return, **Then** structured metadata (identifiers, downloads/likes, tags, licensing/card summaries) is provided concisely.
2. **Given** a client requests a file from a Hugging Face repository, **When** the file is a readable text/config/documentation file within safe size limits, **Then** its contents are returned; **When** the file is a binary checkpoint or archive format (e.g., safetensors, gguf, pt, bin, zip, parquet), **Then** retrieval is blocked immediately with a clear message.
3. **Given** Hugging Face applies rate limiting (`429`), **When** a request is throttled, **Then** the adapter performs bounded retry/backoff and fails gracefully with clear status if still rate-limited.

---

### User Story 4 - Optional alphaXiv Paper Intelligence with Graceful Fallback (Priority: P2)

A user who has an alphaXiv token or account wants deeper paper intelligence (semantic/agentic paper search, AI paper reports, section extraction, PDF Q&A, and paper-linked code inspection). Users without alphaXiv credentials should still get useful results via automatic fallback to open academic sources.

**Why this priority**: alphaXiv enriches paper reading and code auditing, but requiring an external account for basic usage would break out-of-the-box usability for most users.

**Independent Test**: Test alphaXiv-backed tools both with valid credentials configured and without credentials; verify authenticated calls succeed when reachable, and unauthenticated or failing calls degrade seamlessly to open academic search (OpenAlex/arXiv/Semantic Scholar) with an explicit fallback notice.

**Acceptance Scenarios**:

1. **Given** valid alphaXiv credentials are configured for the research adapter, **When** a client queries paper search, paper report, section extraction, or paper Q&A, **Then** alphaXiv results are returned cleanly.
2. **Given** alphaXiv credentials are absent, expired, or the alphaXiv service fails, **When** a client invokes a paper search or paper retrieval tool, **Then** the adapter automatically falls back to open academic search/retrieval where applicable and annotates the response noting that fallback data was used.
3. **Given** a client attempts an alphaXiv-only action (such as persistent cloud annotations) without authentication, **When** called, **Then** the tool returns a clear, non-fatal error explaining how to configure authentication instead of crashing the MCP server.

---

### User Story 5 - Opt-In Activation, Credential Hygiene & Provenance Attribution (Priority: P3)

A 9Router administrator wants full control over whether research tools are exposed to clients, how optional API keys (OpenAlex, Semantic Scholar, PubMed/NCBI, Hugging Face, alphaXiv) are supplied, and wants upstream open-source attribution preserved cleanly.

**Why this priority**: Keeping external research tools opt-in, secrets protected, and licensing compliant ensures the integration stays safe for production and team deployments.

**Independent Test**: Verify the research adapter can be enabled/disabled cleanly without affecting existing MCP adapters or routing, optional keys are accepted via secure configuration without appearing in error outputs or logs, and attribution metadata is present.

**Acceptance Scenarios**:

1. **Given** a fresh 9Router installation, **When** the administrator inspects MCP Hub, **Then** the research adapter can be toggled on or off on demand without requiring restarts of unrelated adapters or LLM routing pipelines.
2. **Given** optional academic API keys are configured to raise rate limits, **When** a request fails or returns diagnostics, **Then** API keys and auth tokens are never echoed in tool outputs, error messages, or logs.
3. **Given** the adapted tools and skills originate from an MIT-licensed upstream project (`Companion-Inc/feynman`), **When** inspected in Skills Hub or documentation, **Then** the upstream MIT license and source attribution are preserved accurately.

---

### Edge Cases

- **Upstream API downtime or partial outage:** When one academic source (e.g., Semantic Scholar) returns 5xx or 429 while others remain healthy, tools targeting a single source return a clear error without affecting subsequent calls to other sources; fallback paths do not hang past bounded request timeouts.
- **Oversized responses or long abstracts/full text:** Very large XML/JSON payloads, long paper full texts, or huge Hugging Face READMEs are truncated cleanly with an indicator so client context windows are not overwhelmed.
- **Special characters in DOIs, arXiv IDs, and URLs:** Percent-encoded DOIs, versioned arXiv identifiers (e.g., `2106.09685v2`), and trailing punctuation copied from prose are normalized before querying upstream APIs.
- **Context budget overflow in Skills Hub:** Adding all 16 Feynman skills into a single default profile could inflate prompt injection size; skills include concise descriptions and metadata so profile budgeting and on-demand skill loading keep context usage controlled.
- **Missing optional tools on host:** Skills that mention optional local utilities (such as `pandoc` for document preview or `docker` for experiment execution) gracefully treat them as optional and keep Markdown deliverables as the canonical output when those utilities are absent.
- **Local-only / offline environments:** When external internet access is unavailable, tool calls fail quickly within timeout limits and return clear offline/network diagnostics without blocking 9Router startup or routing.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST provide an opt-in research tool adapter inside MCP Hub exposing scientific literature search, paper metadata retrieval, and ML artifact discovery without requiring a separate Feynman CLI installation or nested agent runtime.
- **FR-002**: The research MCP adapter MUST support querying at least the eight core scientific databases supported by Feynman: arXiv, OpenAlex, Semantic Scholar, PubMed, Europe PMC (including open-access full-text snippet search), bioRxiv, medRxiv, and Crossref.
- **FR-003**: The research MCP adapter MUST enforce per-source request timeouts, basic rate-limit pacing (e.g., polite delays for Crossref/NCBI/Semantic Scholar), and retry/backoff only on transient rate-limit responses within bounded wait limits.
- **FR-004**: The research MCP adapter MUST support Hugging Face model, dataset, and Space search/inspection and text file reading while strictly blocking binary weight/archive downloads and oversized files.
- **FR-005**: The research MCP adapter MUST support optional alphaXiv integration when credentials are provided and MUST degrade gracefully to open academic sources (such as OpenAlex/arXiv) or actionable guidance when unauthenticated or unreachable.
- **FR-006**: System MUST validate all incoming tool arguments (non-empty queries, bounded result limits, valid repository/identifier formats) and return structured, non-crashing tool errors on invalid input.
- **FR-007**: System MUST provide an adapted, self-contained Feynman skill collection installable into Skills Hub covering the 16 Feynman skills (`alpha-research`, `autoresearch`, `deep-research`, `docker`, `eli5`, `literature-review`, `ml-training-recipe`, `paper-code-audit`, `paper-writing`, `pdf-explore`, `preview`, `replication`, `research-review`, `session-log`, `session-search`, `source-comparison`).
- **FR-008**: Adapted workflow skills MUST embed or bundle the corresponding workflow instructions (from Feynman's prompt templates and agent role guidance) directly inside each skill package so they execute without requiring Feynman slash commands (`/deepresearch`, `/lit`, etc.) or external `~/.feynman/` directories.
- **FR-009**: Adapted skills MUST reference 9Router's research MCP tools as their primary paper/ML-artifact retrieval path and include clear fallback behavior (e.g., web search/fetch) if the research MCP adapter is disabled.
- **FR-010**: Adapted skills MUST specify safe artifact output rules so generated research briefs, drafts, and provenance sidecars are written to a user-specified or dedicated workspace output folder rather than unexpectedly overwriting repository code files.
- **FR-011**: System MUST allow optional upstream API keys (for OpenAlex, Semantic Scholar, NCBI/PubMed, Hugging Face, and alphaXiv) to be configured via 9Router's existing secret/environment configuration and MUST redact or omit any credentials from tool responses, error messages, and logs.
- **FR-012**: System MUST preserve upstream MIT license attribution (`Companion-Inc/feynman`) for all ported tool logic and adapted skill content.
- **FR-013**: Enabling, disabling, or invoking the research MCP adapter or skills MUST NOT interfere with 9Router's core LLM request routing pipeline or existing MCP adapters.

### Key Entities

- **Research MCP Adapter**: A toggleable built-in MCP tool provider registered in MCP Hub that exposes academic database search, Hugging Face inspection, and optional alphaXiv tools to connected clients.
- **Scientific Paper Record**: Normalized metadata entity returned across academic sources, containing canonical identifiers (DOI, arXiv ID, PMID/PMCID), title, authors, publication date, venue/source, citation count, open-access/PDF link, abstract or full-text snippet, and provenance notes.
- **ML Artifact Record**: Metadata summary for a Hugging Face model, dataset, or Space, including repository ID, type, tags, popularity metrics, and safe-text file listings.
- **Self-Contained Research Skill**: A Skills Hub skill package containing YAML frontmatter, complete workflow steps, role/verification instructions (single-agent and multi-agent compatible), tool usage guidance, and output/provenance conventions.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Users can enable the research MCP adapter and execute successful searches against open scientific databases (arXiv, OpenAlex, Semantic Scholar, PubMed, Europe PMC, bioRxiv/medRxiv, Crossref) and Hugging Face from any connected MCP client in under 30 seconds of setup, with zero external CLI installation required.
- **SC-002**: 100% of the 16 Feynman skills are installable in Skills Hub, pass Skills Hub inspection without broken references to unavailable slash commands, and remain within Skills Hub file/size limits.
- **SC-003**: When optional credentials (alphaXiv, Semantic Scholar, OpenAlex, Hugging Face) are omitted, 100% of non-account-only research tools still operate against public endpoints or fall back cleanly without uncaught errors.
- **SC-004**: Under simulated upstream failures (HTTP 429, 5xx, timeout, or binary Hugging Face file request), 100% of tool calls return structured error/fallback responses within bounded timeouts without leaking credentials or crashing the MCP Hub process.
- **SC-005**: Enabling the research adapter and skills causes zero regressions in existing 9Router LLM routing, Skills Hub operations, and existing MCP Hub adapters.

## Assumptions

- **Target Deployment Scope**: Porting targets 9Router's MCP Hub and Skills Hub ecosystem for use by external harnesses (Claude Code, Codex, Cursor, Hermes, AGY, Pi) and internal agents; 9Router will not bundle Feynman's interactive terminal UI (TUI) or duplicate Feynman's full CLI process manager.
- **Default Activation State**: The research MCP adapter is opt-in (users enable it from MCP Hub like the `9router-skills` adapter), and adapted Feynman skills are installable as an optional bundle/pack rather than forced into every user's default active context budget.
- **Optional Credentials**: Public endpoints for arXiv, OpenAlex, Crossref, PubMed, Europe PMC, bioRxiv/medRxiv, and public Hugging Face repos work without keys; optional API keys only improve rate limits or unlock alphaXiv-specific features.
- **Local Document Parsing**: Reading local PDF/DOCX files remains outside v1 MCP adapter scope and continues to be handled by the connected harness's existing file/document tools, rather than bundling heavy native PDF/LibreOffice binaries into 9Router.
- **Upstream Attribution**: All ported tool behavior and adapted skill/prompt content derive from `Companion-Inc/feynman` (MIT License) and retain attribution notices.
