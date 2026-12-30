---
name: ml-training-recipe
description: Find ranked, implementable ML training recipes grounded in papers, Hugging Face datasets, configs, and code with provenance.
license: MIT
tags: [feynman, research, ml, huggingface, recipe]
---

# ML Training Recipe

Identify ranked, implementable ML training or fine-tuning recipes backed by papers, datasets, official docs, and real code. Detailed report template is in `references/workflow.md`.

## Output Isolation Rule

Write artifacts under `<RESEARCH_DIR>` (default `./research-outputs` or user-specified folder), using a short hyphenated `<slug>` (<= 5 words):
- `<RESEARCH_DIR>/.plans/<slug>-recipe.md`
- `<RESEARCH_DIR>/.drafts/<slug>-recipe-research.md`
- `<RESEARCH_DIR>/<slug>-recipe.md`
- `<RESEARCH_DIR>/<slug>-recipe.provenance.md`

## Workflow

1. **Plan**: Write `<RESEARCH_DIR>/.plans/<slug>-recipe.md` with target task, metric/behavior, constraints (VRAM, budget, license), and task ledger. Continue automatically.
2. **Research**: Gather evidence from papers (`science_database_search`, `alpha_*`) and official repos/docs (`alpha_read_code`, web search/fetch). Link each promising method to concrete benchmark results rather than toy scripts alone.
3. **Validate Datasets**: Use `hf_search` and `hf_dataset_info` to check dataset availability, license/gated status, splits, and feature columns. Mark unchecked schemas explicitly as `unverified`.
4. **Inspect Code & Configs**: Use `hf_repo_files` and `hf_repo_read_file` (never reading binary weight files) or `alpha_read_code` to verify hyperparameters, model configs, and training entrypoints. Record exact file paths and commands.
5. **Synthesize & Verify**: Write working notes to `.drafts/<slug>-recipe-research.md`, verify key URLs/datasets/code for the top recommendation, and produce `<RESEARCH_DIR>/<slug>-recipe.md` + `<RESEARCH_DIR>/<slug>-recipe.provenance.md`.

Label claims strictly as `verified`, `unverified`, `blocked`, or `inferred`.
