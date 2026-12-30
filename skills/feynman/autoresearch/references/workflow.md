# Autoresearch Loop — Logging & Control Reference

Adapted from `Companion-Inc/feynman` (`prompts/autoresearch.md`, MIT License).

## `autoresearch.jsonl` Entry Shape
Each iteration logs a single JSON line:
```json
{"iteration": 1, "hypothesis": "...", "changeSummary": "...", "metric": 0.842, "baseline": 0.810, "decision": "keep", "command": "..."}
```

## Stop & Reset Modes
- **Pause/Stop**: Stop looping immediately and preserve `autoresearch.md`, `autoresearch.jsonl`, and `CHANGELOG.md`.
- **Reset**: Only clear previous state files when the user explicitly requests starting fresh.
- **Honesty Rule**: Always state variance across seeds/runs when observed; never generalize from a single favorable run.
