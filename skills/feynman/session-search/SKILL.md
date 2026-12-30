---
name: session-search
description: Search prior research session logs, saved outputs, and 9Router memory before starting overlapping research work.
license: MIT
tags: [feynman, research, memory, search]
---

# Session Search

Check prior research notes, logs, and saved artifacts before repeating literature sweeps or experiments.

## Search Order

1. **9Router Memory MCP (`9router-memory`)**: If enabled, call `search_memory` or `get_memory_context` for prior findings and approved research decisions.
2. **Workspace research artifacts**: Search the active research folder (e.g., `./research-outputs/`, `./notes/`, or user-specified directory) using file search/grep tools for matching slugs, DOIs, or arXiv IDs.
3. **Legacy Feynman sessions (if present on disk)**: If `~/.feynman/sessions/` exists locally, inspect matching JSONL transcripts with `grep -ril "<topic>" ~/.feynman/sessions/`.

## Output

Summarize what was found (artifact paths, dates, key conclusions, unresolved gaps) and cite exact file paths so the user can resume or verify prior work.
