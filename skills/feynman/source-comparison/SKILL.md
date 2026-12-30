---
name: source-comparison
description: Compare multiple papers, methods, or tools on a topic and produce a grounded comparison matrix with confidence levels.
license: MIT
tags: [feynman, research, comparison, matrix]
---

# Source Comparison

Compare multiple sources on a topic into an evidence-grounded matrix distinguishing agreement, disagreement, and uncertainty. See `references/workflow.md` for matrix templates.

## Output Isolation Rule

Write artifacts under `<RESEARCH_DIR>` (default `./research-outputs` or user-specified folder), using a short hyphenated `<slug>` (<= 5 words).

## Workflow

1. **Plan**: Write `<RESEARCH_DIR>/.plans/<slug>.md` naming the sources/candidates to compare, evaluation dimensions, and output structure. Continue immediately unless plan review was requested.
2. **Gather**: Collect primary evidence for each source using `9router-research` MCP tools (`science_database_search`, `alpha_get_paper`, `hf_dataset_info`, `hf_repo_read_file`) and web search/fetch fallback as needed. Delegate parallel source tracks via native subagents when broad, or execute sequentially.
3. **Compare**: Build a comparison matrix covering **Source**, **Key Claim / Method**, **Evidence Type**, **Caveats / Limitations**, and **Confidence** (`High | Medium | Low`). Include Markdown tables for quantitative metrics and Mermaid diagrams for architectural differences when source-supported.
4. **Verify**: Check every cited DOI/URL (`science_database_search` on `crossref` + `openalex` for retractions) and explicitly separate verified consensus from conflicting claims or missing benchmarks.
5. **Deliver**: Save exactly one comparison report to `<RESEARCH_DIR>/<slug>-comparison.md` ending with a `Sources` section of direct URLs.
