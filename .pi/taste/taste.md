# Communication
See [communication/taste.md](communication/taste.md)
# Tooling
See [tooling/taste.md](tooling/taste.md)
# UI
See [ui/taste.md](ui/taste.md)
# Domain vocabulary (9router)
- In this project, "agents" means other AI models/providers (agents that run on a different model/provider), NOT CLI tools like Claude Code, Goose or Devin CLI. The user corrected the agent on 2026-11-27: "agents là các models khác, chứ không phải là các cli tools" (m00027). When the user says "spawn agents" / "spawn CLI agent", disambiguate: the CLI-tool concept is a separate thing from the model-agent concept, and a smoke test that only exercises the CLI spawn path has not verified the model-agent feature. If the direction was wrong, say so plainly and re-verify in the correct direction instead of declaring the feature covered. Confidence: 0.55

# Project constraints
See [project-constraints/taste.md](project-constraints/taste.md)
# Git workflow
See [git-workflow/taste.md](git-workflow/taste.md)
