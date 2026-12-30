# Provider Sniffer Eval Report (current)

- Generated: 2026-12-30T09:23:27.851Z
- Corpus size: 10
- Signal agreement: 100.0% (10/10)
- False-free (predicted yes, expected no): 0 (0.0%)
- False-card (predicted no, expected yes): 0 (0.0%)
- Unknown on decisive cases: 0 (0.0%)
- Table retention: 100.0%
- Decisive evidence coverage: 100.0%

## Per-case Results

| Case | Strata | Expected | Predicted | Pass | Table OK | Decisive OK | Notes |
|---|---|---|---|---|---|---|---|
| truly-free-api | truly_free | yes | yes | PASS | - | YES |  |
| negation-no-card-needed | truly_free, negation | yes | yes | PASS | - | YES |  |
| faq-question-card | truly_free, negation | yes | yes | PASS | - | YES |  |
| card-required-api | credit_card | no | no | PASS | - | YES |  |
| trial-credits-require-card | trial_credits, credit_card | no | no | PASS | - | YES |  |
| playground-free-api-card | playground-vs-api, credit_card | no | no | PASS | - | YES |  |
| pricing-table-free-vs-pro | table, truly_free | yes | yes | PASS | YES | YES |  |
| pricing-table-card-required | table, credit_card | no | no | PASS | YES | YES |  |
| phone-verification-no-card | phone, truly_free | yes | yes | PASS | - | YES |  |
| dynamic-long-page-billing-footer | dynamic, credit_card | no | no | PASS | - | YES |  |
