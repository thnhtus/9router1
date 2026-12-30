# Contract: Self-Contained Feynman Research Skills Pack

**Pack ID**: `feynman-research`  
**Source Directory**: `skills/feynman/<slug>/`  
**Upstream Attribution**: `Companion-Inc/feynman` (MIT License)

---

## 1. Skills Included (16)

| Slug | Adapted From | Workflow / Role Instructions Bundled |
| --- | --- | --- |
| `alpha-research` | `skills/alpha-research/SKILL.md` | Uses `alpha_*` & `science_database_search` MCP tools; fallback to web search |
| `autoresearch` | `skills/autoresearch/SKILL.md` + `prompts/autoresearch.md` | Bounded experiment loop against benchmark |
| `deep-research` | `skills/deep-research/SKILL.md` + `prompts/deepresearch.md` + `researcher`/`verifier`/`reviewer` roles | Full multi-stage investigation + `.provenance.md` |
| `docker` | `skills/docker/SKILL.md` | Containerized experiment execution guidelines |
| `eli5` | `skills/eli5/SKILL.md` | Plain-English explanation + `science_database_search`/`alpha_*` lookup |
| `literature-review` | `skills/literature-review/SKILL.md` + `prompts/lit.md` + `researcher`/`verifier`/`reviewer` roles | Consensus, disagreements, open questions + `.provenance.md` |
| `ml-training-recipe` | `skills/ml-training-recipe/SKILL.md` + `prompts/recipe.md` + `researcher`/`verifier` roles | Ranked recipes + `hf_*` verification + `.provenance.md` |
| `paper-code-audit` | `skills/paper-code-audit/SKILL.md` + `prompts/audit.md` + `researcher`/`verifier` roles | Paper claims vs repo code audit |
| `paper-writing` | `skills/paper-writing/SKILL.md` + `prompts/draft.md` + `writer`/`verifier` roles | Structured draft with verified citations |
| `pdf-explore` | `skills/pdf-explore/SKILL.md` | Multi-page PDF extraction & cross-checking |
| `preview` | `skills/preview/SKILL.md` | Optional `pandoc` HTML/PDF preview; Markdown stays canonical |
| `replication` | `skills/replication/SKILL.md` + `prompts/replicate.md` + `researcher` role | Plan-first replication; explicit environment confirmation |
| `research-review` | `skills/research-review/SKILL.md` + `prompts/review.md` + `researcher`/`reviewer` roles | Severity-graded research critique + revision plan |
| `session-log` | `skills/session-log/SKILL.md` + `prompts/log.md` | Durable research session log format |
| `session-search` | `skills/session-search/SKILL.md` | Search prior research logs/artifacts + 9Router memory tools |
| `source-comparison` | `skills/source-comparison/SKILL.md` + `prompts/compare.md` + `researcher`/`verifier` roles | Grounded source comparison matrix |

---

## 2. Mandatory Adaptation Rules per `SKILL.md`

1. **Zero broken slash-command stubs**: Remove `"Run the /<cmd> workflow. The slash command expands..."` stubs and embed full workflow steps directly in `SKILL.md` (keeping core `SKILL.md` concise `<= 5,500` chars so proxy auto-inject `maxBytes = 6000` never truncates core rules, and placing extended templates/checklists in `references/workflow.md` while staying well within `MAX_FILES = 40` and `MAX_TOTAL_BYTES = 5MB`).
2. **Harness-agnostic role execution**: Replace Feynman-only `/run <agent>` references with guidance to use the active harness's native subagent tool when available, or execute `Researcher → Verifier → Reviewer/Writer` phases sequentially in single-agent mode.
3. **MCP-first tool guidance**: Reference `science_database_search`, `hf_search`, `hf_dataset_info`, `hf_repo_files`, `hf_repo_read_file`, and `alpha_*` tools first, with explicit fallback to web search/fetch (`9router-web-search`, `9router-web-fetch`, or client native tools) when `9router-research` is disabled.
4. **Workspace output isolation**: Require explicit target output paths (`./research-outputs/<slug>/` or user-specified directory) and warn against writing research artifacts into unrelated application source roots.
5. **Valid Skills Hub frontmatter**: Include `name`, `description` (≤ 200 chars), `license: MIT`, `tags: [feynman, research, ...]`.

---

## 3. Import API Contract (`POST /api/skills-hub/import`)

Extend existing `mode: "builtin"` request body without breaking existing callers:
```json
{
  "mode": "builtin",
  "pack": "core" | "feynman-research" | "all",
  "ids": ["deep-research", "literature-review"],
  "overwrite": false
}
```
- When `pack` is omitted and `ids` is omitted: preserves existing behavior (installs only `core` 8 `SKILLS`).
- When `pack: "feynman-research"`: installs from `FEYNMAN_RESEARCH_SKILLS` (filtered by `ids` if provided).
- When `pack: "all"`: installs both `core` and `feynman-research` (or explicit `ids` across both).
