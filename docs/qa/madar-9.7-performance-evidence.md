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

## Whole-application comparison (first pass; synthetic)

Exact 9.6 versus the 9.7 code in candidate b8c16df: 130 measurements per arm, five runs in each viewport, fresh local demo server per arm, Chromium 390 and 1440 CSS px, service worker blocked. First/repeat navigation within each session, cold authenticated dashboard. This is not a physical phone, live latency, or PWA transfer benchmark. P95 over five samples is the maximum observed sample, so tails are noisy.

| Width / journey | P50 ms 9.6 → 9.7 | observed P95 ms | median transfer B | median max long task ms |
|---|---:|---:|---:|---:|
| 390 login-dashboard cold | 1357.0 -> 1300.4 | 1663.8 -> 1542.4 | 1088322.0 -> 1089658.0 | 225.0 -> 223.0 |
| 390 /news first | 849.6 -> 847.6 | 943.4 -> 946.4 | 62134.0 -> 62135.0 | 124.0 -> 132.0 |
| 390 /news repeat | 647.8 -> 614.2 | 761.5 -> 664.8 | 311.0 -> 311.0 | 146.0 -> 146.0 |
| 390 /tasks first | 914.4 -> 831.3 | 930.4 -> 880.3 | 96116.0 -> 96114.0 | 128.0 -> 120.0 |
| 390 /tasks repeat | 599.7 -> 564.1 | 661.8 -> 596.0 | 0.0 -> 0.0 | 131.0 -> 120.0 |
| 390 /roster first | 830.2 -> 829.0 | 847.0 -> 864.0 | 16109.0 -> 16137.0 | 98.0 -> 102.0 |
| 390 /roster repeat | 616.7 -> 581.0 | 664.1 -> 646.6 | 1136.0 -> 1136.0 | 132.0 -> 120.0 |
| 390 /media first | 1413.1 -> 1414.1 | 1498.2 -> 1448.6 | 70481.0 -> 70463.0 | 123.0 -> 143.0 |
| 390 /media repeat | 630.9 -> 614.3 | 647.4 -> 697.8 | 1105.0 -> 1105.0 | 149.0 -> 150.0 |
| 390 /reports first | 884.1 -> 883.1 | 948.2 -> 947.8 | 95928.0 -> 95846.0 | 111.0 -> 118.0 |
| 390 /reports repeat | 664.5 -> 614.9 | 698.3 -> 684.7 | 1499.0 -> 1499.0 | 125.0 -> 121.0 |
| 390 /settings first | 864.4 -> 897.2 | 881.1 -> 915.0 | 306439.0 -> 306802.0 | 126.0 -> 129.0 |
| 390 /settings repeat | 597.8 -> 597.9 | 615.1 -> 664.6 | 1391.0 -> 1391.0 | 120.0 -> 118.0 |
| 1440 login-dashboard cold | 1312.8 -> 1228.8 | 1384.9 -> 1346.3 | 1088390.0 -> 1089714.0 | 211.0 -> 212.0 |
| 1440 /news first | 496.9 -> 497.4 | 508.3 -> 512.9 | 62134.0 -> 62135.0 | 116.0 -> 119.0 |
| 1440 /news repeat | 282.3 -> 283.1 | 297.0 -> 416.2 | 311.0 -> 311.0 | 164.0 -> 181.0 |
| 1440 /tasks first | 482.5 -> 482.3 | 525.4 -> 482.5 | 96116.0 -> 96114.0 | 111.0 -> 110.0 |
| 1440 /tasks repeat | 182.3 -> 215.6 | 215.6 -> 282.3 | 0.0 -> 0.0 | 112.0 -> 115.0 |
| 1440 /roster first | 465.5 -> 466.6 | 515.4 -> 499.1 | 16109.0 -> 16137.0 | 96.0 -> 93.0 |
| 1440 /roster repeat | 232.5 -> 249.6 | 249.3 -> 334.4 | 1136.0 -> 1136.0 | 117.0 -> 139.0 |
| 1440 /media first | 1098.4 -> 1035.5 | 1134.0 -> 1082.9 | 70481.0 -> 70463.0 | 107.0 -> 144.0 |
| 1440 /media repeat | 266.6 -> 266.1 | 337.5 -> 349.2 | 1105.0 -> 1105.0 | 146.0 -> 144.0 |
| 1440 /reports first | 499.1 -> 504.4 | 535.2 -> 545.5 | 95928.0 -> 95846.0 | 110.0 -> 115.0 |
| 1440 /reports repeat | 298.3 -> 282.0 | 299.4 -> 282.4 | 1499.0 -> 1499.0 | 130.0 -> 122.0 |
| 1440 /settings first | 515.7 -> 499.3 | 533.2 -> 515.7 | 306439.0 -> 306476.0 | 115.0 -> 115.0 |
| 1440 /settings repeat | 232.0 -> 216.4 | 249.0 -> 231.8 | 1391.0 -> 1391.0 | 122.0 -> 120.0 |

Login and several mobile repeats improved, whereas desktop repeat news/tasks/roster tail and some mobile paths regressed. Median transfer stayed similar. There is no evidence that every page is faster; reverse-order replication is needed for the regressions.

### 50 authenticated sessions and writes on isolated SQLite WAL and PostgreSQL 19

Each arm used identical synthetic data (5,000 archived news, 500 tasks, 200 bookings, 50 users, four stations), all 50 acknowledged distinct writes verified persisted, same fixed gate passed. PostgreSQL fsync, full_page_writes and synchronous_commit remained on. No production traffic.

| Engine / operation | P50 ms 9.6 → 9.7 | P95 ms | Payload KB |
|---|---:|---:|---:|
| sqlite / Session bootstrap (GET /api/v1/data) | 8.76 → 7.84 | 11.27 → 16.57 | 183.7 → 183.7 |
| sqlite / Sync write batch (10 ops) | 19.72 → 17.38 | 22.53 → 19.70 | 4.8 → 4.8 |
| sqlite / Booking conflict check (indexed resource) | 2.37 → 2.18 | 7.70 → 5.71 | 0.2 → 0.2 |
| sqlite / Archive Arabic search (GET /api/v1/archive/news) | 23.49 → 24.60 | 55.49 → 46.78 | 13.4 → 13.4 |
| sqlite / Reference rename (no dependent row rewrites) | 2.97 → 3.01 | 4.55 → 31.90 | 0.3 → 0.3 |
| sqlite / 50 concurrent users: bootstrap | 730.49 → 805.67 | 901.52 → 1003.07 | 221.2 → 221.2 |
| sqlite / 50 concurrent users: personal task write | 34.83 → 44.43 | 57.59 → 64.32 | 0.4 → 0.4 |
| pg / Session bootstrap (GET /api/v1/data) | 16.89 → 15.73 | 19.89 → 25.57 | 183.7 → 183.7 |
| pg / Sync write batch (10 ops) | 155.57 → 110.44 | 181.66 → 130.99 | 4.8 → 4.8 |
| pg / Booking conflict check (indexed resource) | 13.80 → 12.55 | 22.87 → 13.57 | 0.2 → 0.2 |
| pg / Archive Arabic search (GET /api/v1/archive/news) | 169.54 → 188.18 | 187.73 → 218.19 | 13.4 → 13.4 |
| pg / Reference rename (no dependent row rewrites) | 12.19 → 10.31 | 22.98 → 17.02 | 0.3 → 0.3 |
| pg / 50 concurrent users: bootstrap | 1114.15 → 924.63 | 1472.41 → 1239.91 | 221.2 → 221.2 |
| pg / 50 concurrent users: personal task write | 120.70 → 133.80 | 391.68 → 278.39 | 0.4 → 0.4 |

PostgreSQL P95 10-op sync 181.66→130.99 ms, 50-session bootstrap 1472.41→1239.91 ms, 50 concurrent writes 391.68→278.39 ms. Archive Arabic search P95 increased 187.73→218.19 ms; SQLite concurrent bootstrap/writes also increased. Payloads unchanged. These are single paired runs, not proof of a universal performance gain. Repeat in reverse order to distinguish code regressions from shared-runner variance.

### First official native search run (exact b8c16df, incomplete acceptance)

[Workflow 51840442252](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/51840442252) completed 6/8 jobs (four production-serving jobs passed; two experimental jobs failed). 14/16 seed cases passed; all returned exact results, zero wrong/unavailable, and every native-production arm recorded 30,950 actual native-served responses per seed, zero canonical fallback or unavailable. Highest production-serving save overhead was 6.4%. Experimental legacy 50k +10.6% and 100k +29.6% exceeded the fixed 10% bound; aligned cases passed. No release acceptance. A separate instrumented 10k production diagnostic passed two seeds, but its console sampling detail was suppressed; it is not an official gate or proof of a particular root cause.

## Reverse-order replication (same code)

A second independent pass ran candidate then baseline, 130 samples per arm (520 total including first pass). Both engines also repeated their 50-user persistence gate in reverse order. P95 remains the largest of five samples per browser cell.

| Width / journey | P50 ms 9.6 → 9.7 | observed P95 ms | median transfer B | median max long task ms |
|---|---:|---:|---:|---:|
| 390 login-dashboard cold | 1247.7 -> 1377.0 | 1615.9 -> 1773.4 | 1088329.0 -> 1089650.0 | 211.0 -> 215.0 |
| 390 /news first | 863.8 -> 879.6 | 880.8 -> 961.8 | 62134.0 -> 62135.0 | 139.0 -> 159.0 |
| 390 /news repeat | 664.3 -> 680.2 | 668.3 -> 697.6 | 311.0 -> 311.0 | 157.0 -> 166.0 |
| 390 /tasks first | 847.1 -> 847.6 | 897.6 -> 874.1 | 96116.0 -> 96114.0 | 112.0 -> 120.0 |
| 390 /tasks repeat | 629.8 -> 581.5 | 681.4 -> 663.9 | 0.0 -> 0.0 | 128.0 -> 128.0 |
| 390 /roster first | 848.0 -> 864.0 | 910.0 -> 930.3 | 16109.0 -> 16137.0 | 110.0 -> 123.0 |
| 390 /roster repeat | 597.4 -> 580.8 | 627.3 -> 647.6 | 1136.0 -> 1136.0 | 117.0 -> 116.0 |
| 390 /media first | 1430.9 -> 1347.6 | 1596.6 -> 1530.7 | 70481.0 -> 70463.0 | 118.0 -> 117.0 |
| 390 /media repeat | 680.6 -> 626.7 | 730.3 -> 662.3 | 1105.0 -> 1105.0 | 165.0 -> 151.0 |
| 390 /reports first | 896.5 -> 880.6 | 951.6 -> 950.5 | 95928.0 -> 95846.0 | 116.0 -> 118.0 |
| 390 /reports repeat | 680.6 -> 631.1 | 714.1 -> 731.5 | 1499.0 -> 1499.0 | 129.0 -> 121.0 |
| 390 /settings first | 845.7 -> 861.9 | 873.2 -> 897.4 | 306439.0 -> 306476.0 | 130.0 -> 139.0 |
| 390 /settings repeat | 615.1 -> 614.2 | 678.9 -> 714.6 | 1391.0 -> 1391.0 | 134.0 -> 130.0 |
| 1440 login-dashboard cold | 1320.4 -> 1315.6 | 1456.6 -> 1342.0 | 1088390.0 -> 1089717.0 | 226.0 -> 213.0 |
| 1440 /news first | 497.7 -> 520.1 | 543.4 -> 564.7 | 62134.0 -> 62135.0 | 118.0 -> 119.0 |
| 1440 /news repeat | 282.3 -> 266.0 | 301.0 -> 317.0 | 311.0 -> 311.0 | 148.0 -> 167.0 |
| 1440 /tasks first | 482.7 -> 481.9 | 549.3 -> 530.3 | 96116.0 -> 96114.0 | 117.0 -> 108.0 |
| 1440 /tasks repeat | 213.7 -> 222.0 | 232.3 -> 232.6 | 0.0 -> 0.0 | 119.0 -> 125.0 |
| 1440 /roster first | 480.6 -> 482.0 | 482.3 -> 515.1 | 16109.0 -> 16137.0 | 96.0 -> 105.0 |
| 1440 /roster repeat | 265.7 -> 249.1 | 314.0 -> 249.8 | 1136.0 -> 1136.0 | 144.0 -> 119.0 |
| 1440 /media first | 1131.4 -> 1148.6 | 1165.5 -> 1205.4 | 70481.0 -> 70463.0 | 98.0 -> 137.0 |
| 1440 /media repeat | 282.2 -> 264.4 | 332.5 -> 349.2 | 1105.0 -> 1105.0 | 147.0 -> 149.0 |
| 1440 /reports first | 515.7 -> 515.5 | 552.1 -> 561.9 | 95928.0 -> 95846.0 | 134.0 -> 135.0 |
| 1440 /reports repeat | 281.9 -> 282.4 | 349.4 -> 348.7 | 1499.0 -> 1499.0 | 118.0 -> 134.0 |
| 1440 /settings first | 468.0 -> 498.8 | 515.9 -> 515.6 | 306439.0 -> 306476.0 | 126.0 -> 118.0 |
| 1440 /settings repeat | 232.3 -> 232.6 | 249.3 -> 268.6 | 1391.0 -> 1391.0 | 127.0 -> 125.0 |

Mobile tasks repeat and media first/repeat improved in the reverse pass; cold mobile login changed direction, desktop task repeat remained slower in median, and some route tails varied. The browser benchmark has insufficient evidence for universal startup/navigation speedup. The specific measured list and synchronization algorithm improvements are independently reproducible.

| Engine / operation | P50 ms 9.6 → 9.7 | P95 ms | Payload KB |
|---|---:|---:|---:|
| sqlite / Session bootstrap (GET /api/v1/data) | 10.68 → 8.88 | 45.34 → 14.52 | 183.7 → 183.7 |
| sqlite / Sync write batch (10 ops) | 22.22 → 21.05 | 25.70 → 30.94 | 4.8 → 4.8 |
| sqlite / Booking conflict check (indexed resource) | 2.75 → 2.63 | 3.18 → 2.93 | 0.2 → 0.2 |
| sqlite / Archive Arabic search (GET /api/v1/archive/news) | 25.35 → 26.11 | 53.38 → 63.51 | 13.4 → 13.4 |
| sqlite / Reference rename (no dependent row rewrites) | 3.51 → 4.70 | 4.59 → 18.90 | 0.3 → 0.3 |
| sqlite / 50 concurrent users: bootstrap | 911.98 → 834.60 | 1119.29 → 1045.12 | 221.2 → 221.2 |
| sqlite / 50 concurrent users: personal task write | 42.39 → 42.29 | 80.49 → 69.96 | 0.4 → 0.4 |
| pg / Session bootstrap (GET /api/v1/data) | 17.11 → 14.14 | 20.95 → 20.63 | 183.7 → 183.7 |
| pg / Sync write batch (10 ops) | 173.41 → 95.96 | 201.96 → 122.15 | 4.8 → 4.8 |
| pg / Booking conflict check (indexed resource) | 15.93 → 12.76 | 25.90 → 14.99 | 0.2 → 0.2 |
| pg / Archive Arabic search (GET /api/v1/archive/news) | 188.11 → 184.71 | 259.59 → 211.36 | 13.4 → 13.4 |
| pg / Reference rename (no dependent row rewrites) | 14.43 → 11.17 | 25.71 → 23.02 | 0.3 → 0.3 |
| pg / 50 concurrent users: bootstrap | 1209.83 → 1107.70 | 1588.75 → 1478.15 | 221.2 → 221.2 |
| pg / 50 concurrent users: personal task write | 124.33 → 156.61 | 388.87 → 443.08 | 0.4 → 0.4 |

PG 10-op sync P95 improved in both passes (181.66→130.99 and 201.96→122.15 ms). PG 50-session bootstrap improved, though by different margins. Concurrent single-write tail, archive search and SQLite results varied in direction; no general win is claimed. All 50 distinct acknowledged writes persisted and all benchmark budgets passed.

### 100k experimental search: isolated diagnostic, not official release gate

Exact candidate audit path, independent instrumented fixture, two seeds × 300 rounds, 50 accounts: legacy save P95 10.110→10.320 ms (+2.1%), aligned 9.813→10.371 ms (+5.7%), both passed with zero overlapping candidate prechecks/proofs during saves. Worst legacy samples were split between business execution, admission and response; aligned round 290 spent 35.26ms in commit, round 273 included 16.63ms in actor resolution and 4.41ms commit. WAL statistics across whole workload: legacy 1607 fsyncs totaling 936.57ms, no checkpoint; aligned 1592 fsyncs totaling 979.93ms, one timed checkpoint. Durability stayed on. This establishes variable tail contributions on an instrumented passing run, not a causal explanation of the two earlier uninstrumented CI failures. Do not weaken thresholds, skip experimental arms or claim official green.

## Integrated browser regression follow-up

The first complete browser workflow [51840442281](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/51840442281) found two proactive editorial journeys blocked after typing a draft and an intermittent 51 px scroll displacement during the first Midone switch (allowed 12 px in that measured layout). Both were reproduced in the isolated browser; the latter failed once in eight repeated 1440 px runs. The draft input had automatically collapsed the optional-tools disclosure, making the local next action unreachable; proactive mode now preserves it unless manually collapsed, while free chat retains the compact default. The short theme-transition scope disables browser scroll anchoring during density changes, with normal anchoring outside the transition. The original displacement bound is unchanged. Targeted browser verification after the fixes: both editorial journeys passed, including manual collapse/reopen before using the local suggestion; rich-format, memory, voice and all three appearance tests passed. The original desktop scroll acceptance passed 16/16 repeated tests after the fix. Exact release-source lint, build and bundle budget succeeded. The complete new official browser suite is still required.

## Response-flush write priority and repeat-visit measurement caveats

The second official run [51845231609](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/51845231609), HEAD 68b84a8, had four failed jobs: production 100k legacy +10.5%, experimental 10k aligned +15.3%, experimental 500k legacy +10.5%, experimental 100k legacy +37.0% and aligned +15.0%. Results remained exact, 50 readers at ingress, and the production 100k failing seed had only one overlapping checked search and business P95 decreased 5.983→4.706ms. Experimental 10k aligned server P95 5.877→5.819ms and business P95 4.443→4.396ms, despite the load driver's end-to-end P95 rising. This is not solely a PostgreSQL commit or query bottleneck.

A concrete event-order bug was identified independently: in Node HTTP, the response emits `finish` then `close` with `writableFinished=true` on successful delivery. The original `close` handler immediately released a write-priority lease that had just scheduled its intended 2ms flush grace, so queued search handlers could wake prematurely. Reproduced using a real loopback Node HTTP response and a deterministic failing gate test. The extracted response helper retains the existing 2ms post-finish grace, 6ms fallback and 100ms wave bound; only premature closure releases immediately. No changes to authorization, index proof, admission caps, performance budgets, topology or durability. Test RED 1 failed/14 passed, GREEN 34/34 gate and fence tests, then 45/45 actual PostgreSQL 19 targeted tests. Lint/build/bundle budget passed. This fixes an actual response-priority defect; it does not establish that all variable tail regressions are resolved. Run the full exact-head search suite; isolated paired diagnostic also underway.

The original browser benchmark blocks the Service Worker **and** uses Playwright request routing, which disables HTTP cache. Its repeat timings mean same-session SPA navigation, not HTTP-cache-enabled returning visits. A supplemental local cache-probe/task workflow is separate, not an official gate. The historical PWA 9.5→9.6 manifest ratio is not actual 9.6→9.7 transfer savings.

## Stable-scope supplemental cache-enabled read-only journeys

Exact published 9.6 versus stable 9.7 build, no Playwright routing, local counter proxy and external-deny proxy, Service Worker blocked. Two independent run orders × two arms × two viewports × three samples = 24 journeys. Each proved the same-origin immutable cache probe caused one server request for two browser fetches; across all cache-enabled reopens, zero hashed asset requests reached the server (77 on every cold login). The independent UI-save experiment was not a valid benchmark because the baseline proxy/fixture had no sync response; ordinary functional save acceptance remains separate. The following values are read-only journey medians, not physical-device or field latency, and do not claim universal improvement.

| Order / CSS width | cold login ms | reopen tasks ms | transfer bytes warm | filter ms | open ms |
|---|---:|---:|---:|---:|---:|
| first / 390 | 1206.6 → 1242.9 | 1401.9 → 1592.3 | 36331.0 → 36334.0 | 36.2 → 40.1 | 152.7 → 165.1 |
| first / 1440 | 1235.0 → 1166.3 | 1102.5 → 1582.9 | 36786.0 → 36779.0 | 42.6 → 46.8 | 178.8 → 160.2 |
| reverse / 390 | 1243.8 → 1315.6 | 1112.0 → 1136.8 | 36341.0 → 36339.0 | 38.1 → 39.4 | 145.4 → 152.4 |
| reverse / 1440 | 1276.3 → 1230.1 | 1453.9 → 1156.4 | 36784.0 → 36778.0 | 42.8 → 43.7 | 164.7 → 166.3 |

Mobile cold login/filter/open were slightly slower in both orders, desktop warm reopen varied, and transfer bytes were essentially unchanged. The specific client synchronization/list algorithms and PostgreSQL batch improvements are independently measured; this realistic cache-enabled supplemental run does not establish an overall user latency improvement.

Stable conventional index optional maintenance test first measured +17.07% P95 index-present versus absent in a synthetic 480-write run. A separate declared pair of exact 9.6 and stable 9.7 both passed the existing ≤10% maintenance condition; stdout was suppressed for passing runs, so exact paired values are not available. This is variable lab evidence, not a reason to remove the already active production index. Conventional HTTP search across four sizes and two seeds returned 120,000 correct responses (max P95 248.35 ms/P99 263.59 ms) in the stable official inherited rehearsal 51848657034. The only failed lane was the nonproduction experimental 100k candidate; both seeds exceeded the save budget. Keep that failure visible and defer the advanced serving research.

## Release scope decision (2026-12-25, 23:09 Gaza)

The owner approved splitting the unsettled advanced indexed serving and compact-sync experiment into a later release. This stable 9.7 candidate starts from the exact published 9.6 source and adds the independently verified UI, synchronization, PWA, audit, folder restoration, and scope fixes. Conventional assigned-task indexing remains as in 9.6, including its existing tests and workflow. The advanced branch and all original eight strict gates remain preserved separately; neither advanced code nor production configuration is enabled by this release. No current production search index is removed or recreated.

Historical measurements above relate to the combined experimental candidate and established isolated modules; the stable-scope exact head requires its own full applicable release tests, canonical search test, version/build/container rollback and field verification. Both local diagnostic 10k experimental arms passed before/after the response-flush correction (legacy +8.4%→+7.3%, aligned +1.1%→−0.3%); a3 production/experimental tests still varied, so do not interpret diagnostic pass as acceptance. The notification-delivery fixture failed at 23:59 station time in a previous official run because its quiet window excludes precisely the end minute. Freeze Date only to an eligible minute within one minute of current time, retaining expiry and all real I/O; the boundary remains explicitly tested, no production logic changed. Targeted SQLite and PostgreSQL: 23/23 each.

### Final stable browser fixture correction

Official stable 93e238 CI, PostgreSQL, container, Academy and graphics succeeded. The complete browser workflow had one failed diary-to-booking test (three shards succeeded). Its fixture used the device calendar date at 21:21 UTC while the application correctly displayed the station’s next day. The same fail reproduced with browser timezone UTC. The fixture now derives the date from station settings, fixes browser Date at 00:30 station time (explicitly a different device calendar date), uses unique repeat IDs, and preserves both existing 45- and 300-minute end-time and explicit-assignee assertions. Three repeat runs passed. No application booking logic or bundle changed; full exact-head official verification is still required.
