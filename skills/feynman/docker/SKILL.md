---
name: docker
description: Containerize and run reproducible ML or scientific replication experiments inside isolated Docker environments.
license: MIT
tags: [feynman, research, docker, reproducibility]
---

# Docker Research Environment

Use Docker when a replication or experiment run needs isolated system libraries, pinned CUDA/Python versions, or clean reproducibility.

## Guidelines

1. **Check prerequisites**: Verify `docker info` succeeds before planning container execution; if Docker is unavailable or not running, report the gap and fall back to plan-only or a virtual environment if approved by the user.
2. **Pin dependencies**: Use explicit base image tags and lock dependency versions (`requirements.txt`, `pyproject.toml`, `environment.yml`) rather than floating `latest` installs.
3. **Mount outputs cleanly**: Mount a dedicated results directory outside application source roots:
   ```bash
   docker build -t research-experiment .
   docker run --rm -v "$(pwd)/research-outputs/results":/workspace/results research-experiment
   ```
4. **GPU runs**: Pass `--gpus all` only after confirming NVIDIA container runtime support; capture container logs, random seeds, and exit codes alongside outputs.
5. **Never run unconfirmed training**: Ask the user before building large images or running expensive training/download jobs.
