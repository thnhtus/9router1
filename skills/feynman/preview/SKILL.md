---
name: preview
description: Render Markdown or LaTeX research artifacts to HTML or PDF previews with pandoc while keeping Markdown canonical.
license: MIT
tags: [feynman, research, pandoc, preview]
---

# Preview

Render finished Markdown or LaTeX research briefs into readable HTML or PDF previews via `pandoc` when installed.

## Commands

```bash
pandoc <output-dir>/<slug>.md -s -o <output-dir>/<slug>.html   # HTML preview
pandoc <output-dir>/<slug>.md -o <output-dir>/<slug>.pdf       # PDF preview (requires LaTeX engine)
```

## Rules

- Keep the Markdown file as the canonical source of truth; HTML and PDF files are derived previews.
- Check `command -v pandoc` first. If `pandoc` or a LaTeX engine (`xelatex`, `pdflatex`, `lualatex`) is missing, report clearly what is missing and deliver the Markdown artifact as-is without failing the task.
- Write preview files next to the source artifact in the user's chosen research output directory.
