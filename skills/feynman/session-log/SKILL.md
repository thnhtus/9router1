---
name: session-log
description: Write a durable markdown session log capturing completed research work, findings, open questions, and next steps.
license: MIT
tags: [feynman, research, session-log, notes]
---

# Session Log

Write a durable research diary entry so future sessions can resume cleanly without repeating work. Template is in `references/workflow.md`.

## Output Isolation Rule

Save the log inside `<RESEARCH_DIR>/notes/` (default `./research-outputs/notes/` or user-specified folder) using a date-oriented filename such as `YYYY-MM-DD-<slug>.md`.

## Requirements

- Summarize what was researched, audited, or tested in this session.
- Capture key findings, verified facts, and architectural/methodological decisions.
- List open questions, blocked checks, unresolved risks, and concrete next steps.
- Link exact paths to generated artifacts (`<RESEARCH_DIR>/*.md`, `.provenance.md`, experiment logs).
- Include direct source URLs/DOIs for any external claims referenced.
