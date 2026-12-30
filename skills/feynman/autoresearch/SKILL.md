---
name: autoresearch
description: Bounded experiment optimization loop that tests hypotheses against a benchmark metric, keeps improvements, and reverts regressions.
license: MIT
tags: [feynman, research, experiments, benchmark]
---

# Autoresearch Loop

Run a bounded, evidence-logged optimization loop against a concrete benchmark metric. Full loop rules and logging shapes are in `references/workflow.md`.

## Output Isolation Rule

Keep experiment state (`autoresearch.md`, `autoresearch.jsonl`, `autoresearch.sh`, and experiment logs) inside a dedicated experiment directory (`<RESEARCH_DIR>/experiments/<slug>` or user-chosen path) so application source trees stay clean unless the user explicitly targets a repo branch.

## Workflow

1. **Gather & Resume Check**:
   - Check if `autoresearch.md` and `autoresearch.jsonl` already exist in the target directory; if so, read recent `CHANGELOG.md` entries and ask whether to resume or start fresh.
   - Otherwise collect: optimization target, benchmark command, metric name/unit/direction (higher/lower is better), files in scope, and `maxIterations` (default: 20).
2. **Choose Environment**: Ask the user where to execute (**Local**, **New git branch**, **Virtual environment**, **Docker**, **Modal**, or **RunPod**) before running any code.
3. **Confirm Plan**: Present optimization target, benchmark command, scope, environment, and `maxIterations`, and wait for explicit approval before starting.
4. **Run Loop**:
   - Initialize `autoresearch.md`, `autoresearch.jsonl`, and `autoresearch.sh`, measure the baseline, and record it.
   - Repeat up to `maxIterations`: form hypothesis → edit files in scope → run benchmark → log metric/evidence/decision → keep improvement or revert regression → append milestone entry to `CHANGELOG.md`.
5. **Report Honestly**: Report every tried configuration (kept, reverted, failed) from `autoresearch.jsonl` rather than cherry-picking only the best run.
