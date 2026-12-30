---
name: literature-review
description: Run a primary-source literature review mapping consensus, disagreements, research trajectories, and open questions with provenance tracking.
license: MIT
tags: [feynman, research, literature-review, survey]
---

# Literature Review

Produce a structured primary-source literature review (topic sweep or lab/PI/author publication-corpus review). Detailed checklists are in `references/workflow.md`.

## Output Isolation Rule

Write all artifacts under `<RESEARCH_DIR>` (default `./research-outputs` or user-specified folder; never scatter into unrelated source trees). Use a short hyphenated `<slug>` (<= 5 words).

## Workflow

1. **Plan**: Write `<RESEARCH_DIR>/.plans/<slug>.md` with key questions, source types, time window, expected sections, and task/verification ledger. Continue immediately unless the user requested plan review first.
2. **Gather**:
   - Prefer `9router-research` MCP tools (`science_database_search` on `semanticscholar`, `openalex`, `arxiv`, `pubmed`, `europepmc`, `biorxiv`, `medrxiv`, `crossref`, plus `alpha_search` / `alpha_get_paper`). Fall back to web search/fetch if disabled.
   - **Lab / PI / Author corpus mode**: Resolve author/lab identity first (`openalex_search_authors` / `openalex_get_author` / lab page), write `<RESEARCH_DIR>/notes/<slug>-publications.md` with reachable titles, years, venues, DOIs/URLs, and gaps before synthesizing trajectories.
   - Use native subagents for wide multi-theme sweeps when available; otherwise execute tracks sequentially.
3. **Synthesize**: Separate **consensus**, **disagreements**, and **open questions**. For corpus reviews, identify 3–5 research trajectories and the 3–5 inflection papers ranked by originality and methodological strength. Use Mermaid diagrams only when source-supported and decision-relevant.
4. **Cite & Verify**: Anchor claims with inline citations `[N]`, verify URLs, and check DOIs on `crossref` and `openalex` for retraction/correction notices.
5. **Review**: Audit against `<RESEARCH_DIR>/.drafts/` notes for unsupported claims, zombie sections, or single-source critical findings; fix any `FATAL` issues.
6. **Deliver**: Write final `<RESEARCH_DIR>/<slug>.md` and `<RESEARCH_DIR>/<slug>.provenance.md` (including sources consulted/accepted/rejected, verification status, and corpus gaps if applicable).
