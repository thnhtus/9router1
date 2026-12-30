# Paper Writing — Writer & Verifier Standards

Adapted from `Companion-Inc/feynman` (`prompts/draft.md`, `writer.md`, `verifier.md`, MIT License).

## Structural & Prose Rules
- **Paragraphs & Prose**: Prefer clear, active academic prose in body sections; use tables for structured comparisons rather than bullet-heavy walls.
- **No Unverified Superlatives**: Avoid "state-of-the-art", "proves", "confirmed", or "reproduced" unless directly supported by cited artifacts or executed checks.
- **Equations**: Define every symbol on first use.
- **Citation Integrity**: Every `[N]` inline citation must resolve to a numbered entry in `Sources`, and every `Sources` entry must be cited at least once.
- **Retraction Guard**: Verify DOIs with `science_database_search` (`crossref` + `openalex`) before finalizing `Sources`.
