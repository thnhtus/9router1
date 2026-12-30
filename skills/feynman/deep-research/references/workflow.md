# Deep Research — Detailed Workflow & Role Guide

Adapted from `Companion-Inc/feynman` (`prompts/deepresearch.md`, `researcher.md`, `verifier.md`, `reviewer.md`, MIT License).

## Role Responsibilities (Multi-Agent or Sequential Single-Agent)

- **Researcher**: Gather primary evidence via `science_database_search` (`semanticscholar`, `openalex`, `arxiv`, `pubmed`, `europepmc`, `biorxiv`, `medrxiv`, `crossref`), `alpha_*`, `hf_*`, and web search/fetch. Record exact queries, identifiers (DOI, arXiv ID, PMID/PMCID, OpenAlex ID), and direct quotes/metrics. Never fabricate unreachable links; mark failed fetches as `blocked`.
- **Verifier**: Anchor every factual claim in `.drafts/<slug>-draft.md` to inline citations `[1]`, `[2]`, verify URLs resolve, check paper DOIs for retractions/corrections on both `crossref` (`isRetracted`, `updatedBy`) and `openalex` (`isRetracted`), and remove or downgrade unsupported numbers/tables.
- **Reviewer**: Verification pass (not peer review) checking for unsupported claims, logical gaps, overstated confidence, and single-source critical findings. Categorize findings as `FATAL`, `MAJOR`, or `MINOR`. All `FATAL` items must be resolved before delivery.

## Provenance Sidecar Template (`<RESEARCH_DIR>/<slug>.provenance.md`)

```markdown
# Provenance: <topic>

- **Date:** <YYYY-MM-DD>
- **Rounds:** <number>
- **Sources consulted:** <count and/or list>
- **Sources accepted:** <count and/or list>
- **Sources rejected:** <dead, retracted, unverifiable, or removed>
- **Verification:** PASS | PASS WITH NOTES | BLOCKED
- **Plan:** <RESEARCH_DIR>/.plans/<slug>.md
- **Research files:** <intermediate draft/note paths>
```
