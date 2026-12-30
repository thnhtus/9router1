---
name: deep-research
description: Run a thorough, source-heavy investigation on a topic and produce a cited research brief with verification and provenance sidecar.
license: MIT
tags: [feynman, research, deep-research, provenance]
---

# Deep Research

Execute a structured multi-stage investigation producing a cited brief and provenance sidecar. Full artifact templates and subagent-role checklists are in `references/workflow.md` (read via `read_skill` or file read if needed).

## Output Isolation Rule

Write all files under a dedicated research output root (`RESEARCH_DIR`, default `./research-outputs` or user-specified path — **never** scatter drafts into unrelated application source directories). Derive a short hyphenated `<slug>` (<= 5 words).

Required artifacts under `<RESEARCH_DIR>`:
- `.plans/<slug>.md` (plan, key questions, scale decision, task/verification logs)
- `.drafts/<slug>-draft.md` and `.drafts/<slug>-cited.md`
- `<slug>.md` (final brief) and `<slug>.provenance.md` (provenance sidecar)

## Workflow

1. **Plan**: Write `<RESEARCH_DIR>/.plans/<slug>.md` immediately with key questions, evidence needed, scale decision, and task ledger. Continue immediately unless the user asked to review the plan first.
2. **Scale**:
   - *Direct mode* (narrow question, "what is X", or 3–10 calls): skip subagent spawning; run >= 3 distinct queries yourself.
   - *Multi-angle mode* (comparisons, broad surveys, multi-domain): delegate parallel research tracks using your harness's native subagent tool when available, or run the tracks sequentially yourself.
3. **Gather Evidence**: Prefer `9router-research` MCP tools (`science_database_search`, `alpha_search`, `alpha_get_paper`, `hf_*`) for scholarly/ML sources and `9router-web-search` / `9router-web-fetch` (or native web tools) for docs/releases. Fall back gracefully if any tool is disabled or rate-limited.
4. **Draft**: Synthesize directly (executive summary, themed findings, caveats/disagreements, open questions). Never invent sources, benchmarks, figures, or tables; mark inferences explicitly.
5. **Cite & Verify**: Anchor every factual claim to `[N]` sources. For cited papers with DOIs, cross-check retraction/correction notices via `science_database_search` on `crossref` and `openalex`. Strip or downgrade unsupported claims.
6. **Review**: Run an independent verification pass (using native reviewer/verifier subagent if available, or self-audit against `references/workflow.md`), flagging `FATAL` / `MAJOR` / `MINOR` issues. Fix all `FATAL` issues before final delivery.
7. **Deliver**: Write final `<RESEARCH_DIR>/<slug>.md` and `<RESEARCH_DIR>/<slug>.provenance.md` (recording date, sources consulted/accepted/rejected, and `Verification: PASS | PASS WITH NOTES | BLOCKED`). Verify both exist on disk before replying.
