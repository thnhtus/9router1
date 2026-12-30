---
name: replication
description: Plan a paper or benchmark replication thoroughly and execute experiments only after explicit user confirmation of the environment.
license: MIT
tags: [feynman, research, replication, experiments]
---

# Paper Replication

Design a grounded replication plan for a paper, claim, or benchmark, and execute only after the user explicitly selects an environment. Detailed checklists are in `references/workflow.md`.

## Output Isolation Rule

Store replication plans, scripts, logs, and raw outputs under `<RESEARCH_DIR>/replication/<slug>/` (default `./research-outputs/replication/<slug>/` or user-specified folder) so code repositories stay clean.

## Workflow

1. **Extract Details**: Use `alpha_get_paper`, `science_database_search`, `alpha_read_code`, `hf_dataset_info`, and `hf_repo_read_file` to extract exact code, datasets, hyperparameters, compute assumptions, and evaluation metrics. Read `CHANGELOG.md` if resuming prior work.
2. **Recipe & Schema Pass**: Link each claimed metric to the exact dataset split, method, hyperparameters, and code path. Mark unchecked datasets or missing hyperparameters explicitly as `unverified`.
3. **Build Plan**: Document what is `verified`, `inferred`, or `missing`, plus concrete pass/fail verification oracles.
4. **Confirm Environment (Mandatory Gate)**: Before installing packages, downloading data, or running training, ask the user to choose:
   - **Local** | **Virtual environment** | **Docker** | **Modal** | **RunPod** | **Plan only**
5. **Execute (if approved)**: Run reproducible scripts, save raw logs/outputs and `CHANGELOG.md` milestones. Never report a result as "replicated" unless the planned checks actually passed.
6. **Report**: End with `Sources` containing exact paper, dataset, docs, and repo URLs.
