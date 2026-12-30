# Paper-Code Audit — Verification Checklist

Adapted from `Companion-Inc/feynman` (`prompts/audit.md`, MIT License).

## Audit Dimensions
1. **Model & Architecture**: Layers, activations, normalization, parameter counts vs. paper description.
2. **Training Defaults**: Optimizer, learning rate, schedule, batch size, epochs/steps, weight decay.
3. **Data & Splits**: Dataset versions, filtering/cleaning, train/val/test leakage checks.
4. **Evaluation & Metrics**: Exact metric formula, prompt/decoding templates, checkpoint selection.
5. **Missing / Unimplemented Components**: Claims in text with no matching implementation or disabled flags.

## Output Sections (`<RESEARCH_DIR>/<slug>-audit.md`)
- Summary Verdict (`Consistent` / `Partial Mismatch` / `Major Mismatch` / `Blocked`)
- Claim-by-Claim Matrix (`Claim | Paper Location | Code Location | Status | Notes`)
- Reproducibility Risks & Missing Code
- Sources
