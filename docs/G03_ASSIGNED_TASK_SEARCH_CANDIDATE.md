# G03 exact PostgreSQL assigned-task candidate (unmounted)

Scope: authenticated assigned-only user, explicitly enabled tasks module, one explicitly configured unlinked station, no station-dependent task rule. This is not an alternative to the incumbent for other actors. No central route, package, deployment, schema version, feature flag, or DDL is wired. It depends on the donor launcher search DTO, not present on older #126.

The query uses the incumbent Arabic matcher, canonical read policy, stable tuple order, and a limited DTO. At most 257 candidates per snapshot (256 examined and one lookahead), returning a result only with proved completion or the incumbent first 100 matches. Each RR read binds session, expected actor and logical DB; the owner provides an app generation fence for restore/replacement. The second RR comparison rejects observed changes; a future consumer must also reject stale browser replies and reauthorize on open. Changes after a response remain possible. The 1.2-second result acceptance deadline does not bound pool acquisition or cancellation. Physical SQL work depends on the planner, not merely the row cap.

The SQL expression handles PostgreSQL JSONB vs JavaScript binary64 truthiness including old aliases, falsy deletion values and the exact midpoint for rounding to zero. A simple native assignee key discards legitimate legacy data preserved by transfers and backups. No second table, trigger or application backfill is needed.

## Deployment rehearsal, not a deployment directive

1. Check paired source use on the intended 7.4 draft. Audit approved offline snapshots without exporting identities; compare search after a true isolated restore and legacy import. Measure relation and index bytes, p95/p99 read+write, WAL, free disk and replica lag on a real-sized disposable copy.
2. Inspect search_path and exact disposable target, then use CREATE INDEX CONCURRENTLY outside a transaction. Reserve measured index/WAL headroom, establish acceptable writer p95/p99 and maintenance window. Concurrent builds scan more than once and can wait for transactions; synthetic timings do not determine server sizing.
3. Compare pg_get_indexdef and indisvalid/indisready/indislive with the candidate. Never bless a same-named invalid or divergent index. Recheck owner plus tuple in EXPLAIN after ANALYZE/restart, at first and late seek, with realistic scope skew and no-match. Require independent writer/performance and policy gate reviews; existing index and fallback behavior must remain intact.
4. Rollback uses only schema-qualified DROP INDEX CONCURRENTLY outside a transaction, after preventing any later consumer from using it. Interrupted builds may leave an invalid index; inspect before removal/retry. Never drop the original index or modify archive/task/identity data.

The harness initializes a new, guard-verified, disk-backed, loopback-only disposable PostgreSQL 19 cluster. It is not a production migration runner.

The private native test is intentionally skipped unless its dedicated opt-in variables are supplied together: MADAR_G03_DOMAIN_URL, MADAR_G03_OWNER_NONCE, MADAR_G03_CLUSTER_DIR, MADAR_G03_DISK_ROOT. An unrelated POSTGRES_TEST_URL alone does not opt in. Partial setup fails before any database contact. The harness owns and sets those variables, then production modules stay unmounted.

PG19.0 disposable verification: deparsed actual index definition SHA-256 (only disposable schema qualifier removed) 6575d7110d5ae906f150bf02adafa59f7696733ff60de24961089a18d5bbe6d0. The fixture checks readiness, both trailing ordering keys, C collation, partial predicate and actual planner. This is evidence for that exact server, not a runtime certification of an arbitrary same-named index. Before any future mount a release operator must compare the installed definition and planner to the reviewed candidate; do not assume an index-name matcher alone is sufficient.
