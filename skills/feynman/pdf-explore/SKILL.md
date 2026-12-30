---
name: pdf-explore
description: Read, extract, and cross-check content across multi-page scientific PDFs including methods, figures, tables, accessions, and citations.
license: MIT
tags: [feynman, research, pdf, verification]
---

# PDF Explore

Use this skill whenever answering from a scientific PDF depends on more than a single page or section.

## Workflow

1. **Map structure first**: Inspect title, abstract, section headings, methods, figures, tables, supplement references, and bibliography before drawing conclusions.
2. **Locate exact support**: Extract the specific pages, tables, figures, and quoted snippets that directly support the answer.
3. **Preserve identifiers**: Keep table values, figure labels, accession IDs (GEO, SRA, PDB, GenBank, etc.), DOIs, and page numbers attached to each claim.
4. **Cross-check claims**: Verify abstract/discussion claims against the actual methods, figure captions, tables, and supplement notes; if Europe PMC open-access full text is available, cross-check via `science_database_search` (`source: "europepmc"`, `query: "fulltext:<PMCID>"`).
5. **Save safely**: If saving notes or extracted provenance to disk, write only to the user's designated research output directory (e.g. `./research-outputs/`), never polluting unrelated repository source directories.

Do not answer from a single visible page when the question spans methods, figures, or supplements.
