---
name: paper-code-audit
description: Compare a paper's claims, methods, defaults, and metrics against its public codebase to identify mismatches and reproducibility risks.
license: MIT
tags: [feynman, research, audit, reproducibility]
---

# Paper-Code Audit

Systematically verify whether a paper's public code matches its written claims, hyperparameters, and reported metrics. See `references/workflow.md` for the comparison checklist.

## Output Isolation Rule

Write audit artifacts under `<RESEARCH_DIR>` (default `./research-outputs` or user-specified folder), using a short hyphenated `<slug>` (<= 5 words):
- `<RESEARCH_DIR>/.plans/<slug>.md`
- `<RESEARCH_DIR>/<slug>-audit.md`

## Workflow

1. **Plan**: Write `<RESEARCH_DIR>/.plans/<slug>.md` naming the target paper, repository URL/path, and specific claims/defaults/metrics to verify. Continue immediately unless plan review was requested.
2. **Gather Paper & Code Evidence**:
   - Inspect paper claims using `alpha_get_paper` / `science_database_search` (`arxiv`, `europepmc`, `openalex`, `crossref`) or local PDF tools.
   - Inspect code using `alpha_read_code` (which supports GitHub public Contents API fallback), `hf_repo_files` / `hf_repo_read_file`, or local file tools.
   - Delegate separate paper and code inspection tracks if native subagents are available; otherwise run sequentially.
3. **Compare Claim vs. Code**: Check architecture details, loss functions, default hyperparameters, data preprocessing/splits, evaluation scripts, and random-seed/hardware caveats.
4. **Flag Gaps**: Explicitly call out missing files, silent default mismatches, undocumented tricks, and reproducibility blockers.
5. **Deliver**: Write one audit report to `<RESEARCH_DIR>/<slug>-audit.md` ending with a `Sources` section listing exact paper URLs/DOIs and repository file URLs/paths.
