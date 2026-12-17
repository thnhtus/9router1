# Quickstart: Combo Failover Latency Reduction

1. Enable fast-fail and skip-benched for a combo.
2. Send a request where the first member fails; verify a healthy member responds within the fast-fail budget.
3. Send repeated failing requests; verify benched members are skipped first and dead members are removed after threshold.
4. Enable parallel probing for a large combo; verify reduced time-to-first-success and cancellation of outstanding probes.