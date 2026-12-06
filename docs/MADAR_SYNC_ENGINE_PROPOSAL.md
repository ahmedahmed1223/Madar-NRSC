# Madar Sync Engine — RFC

## Baseline
Main package.json declares BullMQ 6.7.12. docs/AUDIT_6.8_FOLLOWUP.md documents existing IndexedDB account/database-scoped offline queue, tab coordination, revision checks, two-hour PostgreSQL acknowledgements, independent business executor, post-commit notifications and separate maintenance executor in 6.9.0. Preserve these. Dependency presence does not establish deployed worker coverage: inventory existing queues, Redis configuration, producers, consumers and tests before implementation.

## Architecture
Keep synchronous user-facing acknowledgement after durable PostgreSQL commit, not after enqueue. Extend existing transaction to insert durable outbox events with stable IDs. Relay claims bounded batches using leases / SKIP LOCKED; publish to existing BullMQ queues with stable job IDs; reconcile stranded events. A crash between enqueue and marking dispatched must be safe. Consumers must be idempotent using durable effect receipts or downstream idempotency keys; BullMQ deduplication alone is insufficient. For external providers without idempotency, reconcile uncertain outcomes before retrying. PostgreSQL remains authoritative. Redis outage must not lose committed events or block ordinary editorial saves. Monitor backlog and apply explicit capacity limits. Configure Redis persistence, noeviction, authentication, network isolation and graceful worker shutdown.

## Work packages
- P0: audit existing functionality and reuse current offline queue, business worker and BullMQ infrastructure; map every mutation, authorization boundary and event.
- P0: durable scoped operation IDs, payload hash and revision checks. Align acknowledgement retention with maximum supported offline window; expired or uncertain requests require reconciliation, never blind replay. Recheck permissions on replay; prevent cross-account/station/database leakage.
- P0: transactional outbox, idempotent consumers, bounded exponential backoff with jitter, permanent-error classification, failed-job review and audited redrive. Keep event ordering per aggregate via version checks and sequencing; avoid starvation.
- P0: preserve live broadcast controls on their authorized low-latency path; never replay stale commands. Require expiry, explicit acknowledgement and sequence validation. Offline drafts must not automatically publish or approve sensitive content.
- P1: extend existing IndexedDB queue only where gaps exist; autosave drafts, clear local/server/pending/conflict states, quota failure handling, account isolation and shared-device retention policy. Avoid sensitive content in logs or Redis payloads; use references where feasible.
- P1: optimistic concurrency with base revision and field-aware merge only for independent changes; same-field conflict comparison, explicit resolution, audited privileged override; validate workflow transitions on server.
- P1: reuse existing realtime transport; add cursor-based delta recovery, authorization-filtered events and full refresh on cursor expiry.
- P1: BullMQ queues for notifications, reminders, indexing, archive integration and other retryable background effects. Isolate urgent editorial effects from bulk work; cap concurrency against PostgreSQL pool budget. Preserve existing maintenance scheduling until equivalence is proven.
- P1: admin health dashboard: queue age/depth, failed/stalled jobs, outbox lag, save latency percentiles, conflicts, reconnect recovery, Redis and DB health; redact sensitive payloads. Scoped permissions and audit for redrive.
- P2: extend to news, assignments, rundowns, programs, field crews, shifts and archive integration incrementally, behind feature flags. Preserve SQLite compatibility or explicitly document unsupported modes.

## Acceptance and rollout
Use existing bench:newsroom, bench:gate, PostgreSQL CI and browser suites. Establish baseline then target 100 active users, stress 200, 72h soak, p95 save <500ms and p99 <1s under documented workload and network conditions; zero lost acknowledged mutations and zero duplicate logical effects. Test lost response after commit, duplicate delivery, worker crash before/after effect, Redis outage/restart, database failover, multi-tab reconnect, expired auth, changed permissions, conflicting edits, deleted entities, queue saturation, stale on-air commands, migration and rollback. Measure realtime delivery target <1s in normal conditions. Add metrics/alerts before rollout. Deploy by module with feature flags and additive migrations; rollback must retain pending operations and avoid double processing. Do not merge or deploy until review and test evidence.

## Scope of this PR
Design proposal only. No runtime changes, migrations or performance claims. Implementation PRs should reference this RFC and document which existing capabilities were reused.
