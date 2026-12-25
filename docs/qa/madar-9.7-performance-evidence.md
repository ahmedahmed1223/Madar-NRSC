# Madar 9.7 — isolated performance and regression evidence (candidate, not release acceptance)

Pinned released comparator: `v9.6.0` / `05a8eff7b8b26ad03d29d58730ef0de09b66efec`, tree `02baf8766884c926365deff08977096aa43476ae`. All samples use synthetic records or local demo accounts. No production workload and no real mobile hardware or broadcasting acceptance. Do not extrapolate isolated microbenchmarks as a claim of live website latency.

## In-memory synchronisation

`DataStore.replaceLocal` previously copied the complete immutable list for every accepted remote row; a test of 100 existing-row updates observed 100 full list copies. It now makes one copy for a normal synchronous batch and uses a first-match ID index only after several accepted writes in the same collection and a sufficiently large list. No listener is called midway through ordinary remote application. Independent review found two edge cases: a re-entrant getter observing a working snapshot, and a malformed late row causing the eager index to throw before an earlier valid match. Added both RED tests and fixed them. Observable arrays are invalidated for mutation, row cloning precedes selection of a mutable list, malformed IDs fall back to the original linear short-circuit, and metadata cannot advance before the replacement succeeds. No cross-batch/account cache. Targeted regression: 28/28 across six files. Tests check order, duplicate/stale updates, delete, pending edits, unchanged collection identity, offline and shared-device behavior.

Two alternating baseline/candidate runs of `node --import tsx scripts/bench-client-sync.ts`, after independent review hardening, 9 measured samples per operation/size (two warmups):

| Synthetic case | run | baseline p50 ms | candidate p50 ms | baseline p95 ms | candidate p95 ms |
|---|---:|---:|---:|---:|---:|
| 30k tasks, 1k pull updates | 1 | 191.198 | 5.710 | 260.119 | 9.671 |
| 30k tasks, 1k pull updates | 2 | 167.279 | 6.177 | 357.660 | 10.884 |
| 30k tasks, 1k merge updates | 1 | 110.748 | 7.821 | 139.054 | 138.929 |
| 30k tasks, 1k merge updates | 2 | 102.003 | 7.510 | 262.451 | 13.048 |
| 10k tasks, 500 pull updates | 1 | 34.793 | 2.991 | 42.989 | 5.688 |
| 10k tasks, 500 pull updates | 2 | 31.039 | 3.153 | 36.484 | 4.123 |
| 5k tasks, 100 merge updates | 1 | 2.954 | 0.753 | 4.110 | 1.081 |
| 5k tasks, 100 merge updates | 2 | 3.175 | 0.793 | 4.204 | 1.163 |

One merge candidate p95 retains a large outlier; one-row timings are tiny and noisy. These are development measurements on shared cloud, not a universal speed claim, nor a substitute for the 50-session or search gates. Full output retained in test runner logs, not user records.

## News list and Arabic sorting

Avoid station/device date conversion when both date bounds are empty, avoid aliases when search is empty, and construct a fixed Arabic `Intl.Collator` once instead of `localeCompare('ar', …)` for every comparison. Do not cache a user's list or permission/date state. Independent agent's five alternating samples with exact output parity (3,000 synthetic rows): blank date filter median 168.379→0.066ms; title sort median 100.641→5.335ms. Active date filter remains the same live path (167.086→186.738ms, shared cloud variability, no acceleration claimed). Instrumented count on 100 rows: unused updatedAt reads 200→0; 512-title Arabic sort localeCompare invocations 3,569→0. 25 targeted tests and one Chromium journey (desktop/mobile, title sort both directions, date bounds, clear filters, own news, fresh reporter account).

## Other isolated regression results

- AI: verified citations integrated in rich formatter preserving headings, table, code, plain clipboard and only authorized citation links. Compact optional tools; primary search/consent/compose/send visible. Actual desktop reply pane 248→487px (+96%), 768×844 388px, both 390×844 and 320×844 268px. Simulated 390×420 focused composer and Send. 36 components, 16 browser cases across seven specs; no paid model calls. This does not claim better model quality or network speed.
- Media folders: one synthetic Istanbul-shaped folder with only a trashed linked PNG can go to trash; file-first restoration correctly blocked, restore original folder and file with identical bytes, URL and ID. Active children/files protected, name/parent/station/owner/version constraints, races restore-vs-delete/reassign-vs-delete only one wins in SQLite. No purge or retention deletion for folders. Three browser cases, seven API cases; 26 combined targeted PostgreSQL 19 tests with native+folder changes. No live assets touched.
- Night sidebar: Midone-only `#101217`, white day and editorial palette retained. 32 palette/theme/width cells and six browser cases including unchanged Modern/Classic and air. Minimum contrast dark 6.90 and light 5.55; mobile layouts included. Not a claim of field readability on physical devices.
- Roster: verified existing head scope individual/group/overnight/recurrence and delegated planning without publish; fixed restricted manager's station picker to honor explicit station binding. 20 server and two real Chromium cases.
- PWA: verified complete prior cache exact keyset/fingerprint and marker; borrow only hashed immutable JS/CSS/WOFF2 paths. Fresh shell/theme, no API/auth caching, incomplete/unknown caches not donors. Actual regression seeded three shared real hashed assets (58,623 raw bytes): three requests baseline versus no such requests candidate, exact bytes; new asset fetched; prior cache retained. Exact 9.5→9.6 manifest overlap 61/262 assets, 651,800 of 8,661,045 raw bytes (7.53% potential reused payload, not measured network/wire savings); 12 unit and 6 browser including offline air, mobile reminder and exactly-once offline task sync.

## Write-side audit and rollback

The earlier native search diagnostic found tail-only writer variance, with no overlapping candidate indexed reads during failing saves. The narrow audit change removes an unnecessary settings decode for non-user operations; it is not asserted to fix the p95 gate. A real isolated database test verified five previously unused settings reads → zero, with one fresh context read for a user audit and matching task/role/broadcast/user audit entries. 17/17 targeted regressions passed. The complete combined SQLite suite before the final notes/audit/rollback amendments passed 3,071 (80 skipped; no failures).

The rollback fixture exercised actual HTTP with exact pinned 9.6 source and the folder-patched candidate, down to 9.6 read-only and back. Raw 1,523-byte SQLite metadata was identical at all three checkpoints; the same PNG digest and URL/folder ID were retained through sequential restoration, with the file denied while trashed. This is isolated SQLite evidence, not the final PostgreSQL container gate; Docker unavailable on the local cloud. The official container workflow now pins the exact released 9.6 commit and verifies this sequence without older media mutations or pre-upgrade snapshot overwrite.

## Pending release gates

Run complete application comparisons (cold login, first/repeat navigation, resources and long tasks on 390/1440, 50 authenticated concurrent sessions on SQLite and PostgreSQL) at same load, exact release candidate source. Advanced PostgreSQL search restored in the candidate only, default remains off, no activation until acceptance. Preserve all eight original 10k/50k/100k/500k × experimental/actual production serving, two seeds × 300 rounds × 50 readers, no wrong/unavailable, P95 ≤500/P99 ≤1000ms, save P95 overhead ≤10%, primary-only catalog proof, unchanged durability. Report actual failing gates, not selective reruns. Prior 44f5 tails were elevated while indexed reads did not overlap the observed save; the diagnosis is not a confirmed storage bottleneck. No evidence to loosen admission/authority/lease constraints. Do not publish before the complete final run and exact pinned rollback rehearsal.
