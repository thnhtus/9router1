---
name: research-review
description: Run a tough, constructive peer-style critique of a paper or research draft with severity ratings and reproducibility checks.
license: MIT
tags: [feynman, research, review, critique]
---

# Research Review

Deliver a thorough, evidence-backed critique of a paper, draft, or research artifact. Full section checklist is in `references/workflow.md`.

## Output Isolation Rule

Write artifacts under `<RESEARCH_DIR>` (default `./research-outputs` or user-specified folder), using `<slug>`:
- `<RESEARCH_DIR>/.plans/<slug>-review-plan.md`
- `<RESEARCH_DIR>/.drafts/<slug>-review-evidence.md`
- `<RESEARCH_DIR>/<slug>-review.md`

## Workflow

1. **Plan**: Create `<RESEARCH_DIR>/.plans/<slug>-review-plan.md` recording artifact source type and review criteria (novelty, empirical rigor, baselines, reproducibility, claims validity, figures/tables, metrics, related work, clarity). Continue immediately unless plan review was requested.
2. **Gather Evidence**:
   - Inspect local files directly, or fetch arXiv/URL papers via `alpha_get_paper` / `science_database_search` (`arxiv`, `europepmc`, `openalex`, `crossref`).
   - Check linked code/datasets (`alpha_read_code`, `hf_dataset_info`) and check cited paper DOIs for retractions (`crossref` + `openalex`).
   - Write quoted claims, observed methods, metrics, and inspected URLs/paths to `.drafts/<slug>-review-evidence.md`.
3. **Critique**: Evaluate claims vs. evidence. Use native reviewer/researcher subagents if helpful and available; otherwise perform the critique sequentially yourself.
4. **Deliver**: Write `<RESEARCH_DIR>/<slug>-review.md` containing:
   - Summary Assessment, Strengths, **Critical Issues**, **Major Issues**, **Minor Issues**, Reproducibility & Verification, Inline Annotations, Recommendation, and `Sources`.
   - If any evidence/PDF cannot be parsed, still write the review artifact and mark affected checks `Verification: BLOCKED` rather than inventing scores.
