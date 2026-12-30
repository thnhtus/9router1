---
name: eli5
description: Explain research, papers, or technical ideas in plain English with minimal jargon, concrete analogies, and clear takeaways.
license: MIT
tags: [feynman, research, explanation, eli5]
---

# ELI5

Explain dense research papers or technical ideas clearly without losing factual accuracy.

## Retrieval

- When the user names a paper, arXiv ID, DOI, or paper URL, look it up first with `alpha_get_paper` or `science_database_search` (`arxiv`, `openalex`, `semanticscholar`, `crossref`).
- If the user gives only a topic, identify 1–3 representative papers via `science_database_search` (or web search if `9router-research` is disabled) and anchor the explanation around the clearest primary source.

## Output Structure

- `One-Sentence Summary`
- `Big Idea`
- `How It Works`
- `Why It Matters`
- `What To Be Skeptical Of`
- `If You Remember 3 Things`

## Guidelines

- Use short sentences and concrete words; define any unavoidable jargon immediately.
- Prefer one accurate analogy over several weak ones.
- Separate what the paper actually shows from speculation or interpretation.
- Keep the explanation inline unless the user explicitly asks to save it as a file.
