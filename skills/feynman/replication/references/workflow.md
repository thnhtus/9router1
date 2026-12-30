# Replication — Environment & Gate Reference

Adapted from `Companion-Inc/feynman` (`prompts/replicate.md`, MIT License).

## Pre-Execution Gate Options
- **Local**: Run inside an isolated replication folder in the active directory.
- **Virtual environment**: Create/activate isolated Python venv/conda environment first.
- **Docker**: Containerize dependencies and mount `./results` cleanly.
- **Modal / RunPod**: Only when `modal` or `runpodctl` + credentials are confirmed configured by the user.
- **Plan only**: Deliver runnable plan, dependency manifest, and verification oracles with zero execution.

## Honesty Rule
Distinguish clearly between:
- `Verified` (directly observed in executed command output or inspected file/dataset)
- `Inferred` (estimated compute/defaults not stated explicitly in paper)
- `Missing / Blocked` (unavailable weights, private dataset, hardware mismatch)
