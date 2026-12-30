# Provider Sniffer Eval Report (legacy)

- Generated: 2026-12-30T09:20:36.408Z
- Corpus size: 10
- Signal agreement: 60.0% (6/10)
- False-free (predicted yes, expected no): 0 (0.0%)
- False-card (predicted no, expected yes): 2 (20.0%)
- Unknown on decisive cases: 2 (20.0%)
- Table retention: 0.0%
- Decisive evidence coverage: 90.0%

## Per-case Results

| Case | Strata | Expected | Predicted | Pass | Table OK | Decisive OK | Notes |
|---|---|---|---|---|---|---|---|
| truly-free-api | truly_free | yes | yes | PASS | - | YES |  |
| negation-no-card-needed | truly_free, negation | yes | no | FAIL | - | YES | forced-no-on-negation |
| faq-question-card | truly_free, negation | yes | no | FAIL | - | YES | forced-no-on-negation |
| card-required-api | credit_card | no | no | PASS | - | YES |  |
| trial-credits-require-card | trial_credits, credit_card | no | unknown | FAIL | - | YES |  |
| playground-free-api-card | playground-vs-api, credit_card | no | no | PASS | - | YES |  |
| pricing-table-free-vs-pro | table, truly_free | yes | yes | PASS | NO | YES |  |
| pricing-table-card-required | table, credit_card | no | no | PASS | NO | YES |  |
| phone-verification-no-card | phone, truly_free | yes | yes | PASS | - | YES |  |
| dynamic-long-page-billing-footer | dynamic, credit_card | no | unknown | FAIL | - | NO |  |
