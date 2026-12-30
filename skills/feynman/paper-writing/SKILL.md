---
name: paper-writing
description: Turn verified research findings into a polished paper-style draft with sections, equations, tables, and verified citations.
license: MIT
tags: [feynman, research, paper-writing, draft]
---

# Paper Writing

Produce a structured, citation-grounded paper draft from collected research notes. Extended drafting rules are in `references/workflow.md`.

## Output Isolation Rule

Write outlines to `<RESEARCH_DIR>/.plans/<slug>.md` and the final draft to `<RESEARCH_DIR>/papers/<slug>.md` (default `<RESEARCH_DIR>` = `./research-outputs` or user-specified folder).

## Workflow

1. **Outline**: Write `<RESEARCH_DIR>/.plans/<slug>.md` containing proposed title, section list, key claims, source material paths, and a verification log for critical claims, figures, and calculations. Continue immediately unless outline confirmation was requested.
2. **Draft**: Write clean Markdown (with LaTeX equations where they materially clarify mechanics) covering at minimum:
   - Title & Abstract
   - Problem Statement
   - Related Work
   - Method / Synthesis
   - Evidence / Experiments
   - Limitations & Conclusion
   - `Sources` appendix with direct primary URLs/DOIs
3. **Provenance & Honesty Rules**:
   - Every quantitative table, benchmark, chart, or figure must map to a verified source URL, raw artifact, or script output saved next to the draft.
   - If experimental evidence does not exist yet, insert a clearly labeled `TODO` or proposed experiment plan — never fabricate outcomes or "illustrative" numbers.
   - Use Markdown tables for quantitative comparisons and Mermaid for source-supported architectures/pipelines.
4. **Verify**: Sweep the draft to soften or remove any claim stronger than its underlying source; check cited DOIs via `science_database_search` (`crossref` + `openalex`) for retractions/corrections and confirm every `[N]` matches `Sources`.
5. **Deliver**: Save the verified draft to `<RESEARCH_DIR>/papers/<slug>.md` and confirm it exists on disk.
