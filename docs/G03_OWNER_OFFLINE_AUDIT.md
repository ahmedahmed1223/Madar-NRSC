# G03 offline owner and archive-marker inventory

Run on a separately approved **synthetic or already authorized isolated export** only:
`node tools/g03-owner-audit.mjs < snapshot.ndjson`. No network, database client, write, or serving-path preflight. The tool never declares a snapshot eligible. Redirect stdout only if an aggregate report is wanted. Raw frames can contain private task data; do not share or commit them.

## Export and integrity contract

One immutable, authoritative snapshot of **all task rows**, including tombstones. Order the export by entity ID ascending under binary/C collation, one record per ID, with no filter for assigned/deleted status. An exporter should read using a snapshot transaction and ensure exact keyset completion before writing a trailer. This tool does not create that export, does not certify provenance, and does not inspect live stores. It validates framing and a caller-provided exact count and checksum, not completeness compared with any external database.

* UTF-8, LF-terminated records, no blank lines; one exact run with O(one record) memory. A record exceeding 1 MiB or an invalid export is reported as incomplete with no counts. No automatic truncation, resumption, or inference from partial counts.
* Header: `{"type":"header","format":"madar-g03-task-audit-v1","rowCount":1}`.
* Row: `{"type":"task","id":"synthetic-1","deleted":0,"data":"{\"assigneeId\":\"synthetic-person\"}"}`. Pass stored JSON as a string to retain actual legacy/falsy behavior, rather than reserializing a model-derived owner.
* Trailer: `{"type":"trailer","rowCount":1,"sha256":"…"}`. Hash exact task-record bytes including their LF, but not the header/trailer.
* Output is fixed-order aggregate JSON. Existing-index skip counts only active rows with a valid canonical JS owner missed by the old key/predicate shape. It is not an attempt to count access, SQL planner work, or false positives. Malformed owner shapes are separate. Relational tombstones are counted before business soft trash; visible falsy archive markers (false, 0, empty, null) are not silently treated as deleted.

## Writer inventory and next product decision

* `db.ts:writeRow` normalizes ordinary task JSON at the shared producer boundary using `canonicalTaskPayload`. `syncMutation.ts` additionally normalizes authenticated sync mutations. Direct producer families (bulk spreadsheet import, bulletin imports, graphics/work-log, scheduler/command workers, task automation, and restore actions that use this API) must be proven through their actual call paths, not inferred from actor scope. Keep fixture tests for legacy alias priority, relational tombstone, business `deletedAt`, numeric/boolean/string marker variants, and reassignment.
* `db.ts:restoreBackup`, database engine transfer and PostgreSQL snapshot helpers transfer storage directly. PostgreSQL schema upgrade and SQLite schema migrations also use engine-specific SQL; existing files, older worker versions and restore contents cannot be assumed to pass through the normalizer. Capture separately initialized, imported and restored snapshots for each engine in a disposable rehearsal and compare aggregates without retaining raw exports.
* `postgres/schema.ts` current assignee index filters using the canonical key and its own deleted marker predicate. A count of zero discrepancies in one export does not establish an enforced writer contract, permission scope, current-role cache safety, or absence of data loss. Do not mount search, introduce a required integrity preflight, or install DDL based on this tool. Next real gate: prove legitimate producer paths and a current supported single-station, assigned-only snapshot before deciding if the indexed query can be promoted.
