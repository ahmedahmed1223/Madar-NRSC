# Indexed search — independent qualification and rollout follow-up

## Scope and non-goals
This draft replaces historical PR [#269](https://github.com/ahmedahmed1223/Madar-NRSC/pull/269), whose general stability changes were integrated into [#270](https://github.com/ahmedahmed1223/Madar-NRSC/pull/270). At creation, main is `8414eff377af68dd4e4be81d053fe0f5b43850c1` (10.10 release candidate, not yet formally published). Rebase on the verified stable main before implementation. This proposal adds no production migration, feature activation, or automatic measurement workflow. Do not merge until the separate qualification has been demonstrated.

The existing conventional search remains usable. The experimental indexed route remains at effective 0%. Reuse the existing canonical task query and authorization, `assignedTaskSearchCandidate.ts` and `idx_g03_assigned_task_seek`; do not replace the search stack or grant access. A valid index and matching scoped results do not prove that the latency budget or write throughput is safe.

## Evidence retained
- Existing source has a canonical index test proving index use via EXPLAIN and unchanged authorized results. Earlier isolated verification with 100k tasks matched scoped results and observed an additional index of about 7.15 MiB; retain this as diagnostic evidence, not activation acceptance.
- Neutral A/A measurements on shared runners were not stable: first run 3/4 confidence intervals exceeded ±10% around equivalent control writes. Second run [52968578804](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/52968578804) retained 7200 identical-path saves, and only 1/4 environments qualified. Do not conclude a causal index regression or run the same noisy test until it passes.
- Historical instrumentation is preserved at the immutable [diagnostic workflow](https://github.com/ahmedahmed1223/Madar-NRSC/blob/f1ba19b849ae97d8f999c5838db9a82dd2f1d690/.github/workflows/search-paired-diagnostic.yml) and [test-only phase overlay](https://github.com/ahmedahmed1223/Madar-NRSC/blob/f1ba19b849ae97d8f999c5838db9a82dd2f1d690/docs/qa/10.9-search-business-phase.patch). These artifacts are references, not proposed production code; preimage checks are required before reuse.

## Acceptance plan
1. Establish a dedicated, reproducible, approved test environment; no production database, user laptop, persistent public runner, or paid provisioning without explicit authorization. Record CPU/RAM/storage and versions; PostgreSQL 19 and synthetic datasets. Existing shared CI and available Codespaces were insufficient for stable qualification, so no new expensive run is initiated by this draft.
2. Preregister paired AB/BA schedule, warm-up, fixed sample counts and uncertainty bounds. Run neutral A/A first and require all prespecified conditions to meet the unchanged ±10% qualification tolerance. Stop if unqualified, retain all evidence, and investigate documented causes; no result-dependent exclusions.
3. Only then run isolated index-only comparison across 10k/50k/100k/500k tasks and both training/rollout profiles with 300 rounds per cell, using identical authorized fixtures, workload, engine and environment. Compare P50/P95/P99 search and save latency, concurrent writes, queue delays, CPU/RSS, disk footprint and actual EXPLAIN/BUFFERS. Preserve existing save P95 regression ceiling ≤10%, absolute budgets and release gates. No weaker criteria or selective reruns.
4. Assert full result and pagination parity, unchanged scope and revocation, historical and missing assignment behavior, safe index replacement/recovery, rollback and deletion/retention invariants. Verify SQLite and PostgreSQL compatibility and existing conventional path.
5. When qualified, propose a reversible rollout with small opt-in stages and monitoring. Keep the advanced route disabled until explicit publication approval and exact release checks; fail closed when index or scope proof is missing. No automatic production migration, exposure or activation in this draft.

## Current blocker
The original diagnostic and its failure tests are isolated here from the 10.10.1 and 10.11 product releases. Keep activation blocked pending independent qualification. The matrix below ran on hosted Ubuntu 24.04 workers with disposable PostgreSQL 19, using `npm test -- tests/server/indexedTaskLauncherRehearsal.test.ts` with the exact environment in [the workflow](https://github.com/ahmedahmed1223/Madar-NRSC/blob/f412f635ed97834cb32242dbb215927ec7e32617/.github/workflows/search-rehearsal.yml). A stable environment for any additional neutral study still needs to be qualified.

## 2027-01-01 — independent PostgreSQL 19 result

[Full run](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/53174834044) on [f412f635](https://github.com/ahmedahmed1223/Madar-NRSC/commit/f412f635ed97834cb32242dbb215927ec7e32617). The change added a diagnostic to an isolated test and preserved fail-fast behavior. The production search implementation was unchanged. Results below belong to that exact comparator and source, not a release or a live installation.

**Hold.** 14 of 16 cases passed, 6 of 8 matrix jobs. Across all 240,000 measured indexed searches (50 accounts × 300 rounds × 16 cases), no mismatches or unavailable responses were recorded. Search P95 < 500 ms and P99 < 1,000 ms held throughout. Two cases exceeded the +10% save P95 budget, computed on full-precision timings. No samples have been removed. Do not enable rollout.

| Tasks | Path | Seed | Save only P95 ms | With search P95 ms | Change | Search P95 ms | Search P99 ms | Gate |
|---:|---|---|---:|---:|---:|---:|---:|---|
| 10000 | rollout | legacy | 10.151 | 10.090 | -0.6% | 180.61 | 198.17 | [Pass](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/53174834044/job/164664952328) |
| 10000 | rollout | aligned | 10.245 | 11.367 | 10.9% | 180.43 | 202.69 | [Fail](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/53174834044/job/164664952328) |
| 10000 | training | legacy | 11.573 | 10.678 | -7.7% | 181.60 | 196.87 | [Pass](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/53174834044/job/164664952379) |
| 10000 | training | aligned | 10.804 | 10.515 | -2.7% | 178.16 | 190.87 | [Pass](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/53174834044/job/164664952379) |
| 50000 | rollout | legacy | 9.874 | 10.245 | 3.8% | 179.21 | 202.45 | [Pass](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/53174834044/job/164664952301) |
| 50000 | rollout | aligned | 9.374 | 9.170 | -2.2% | 170.91 | 191.59 | [Pass](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/53174834044/job/164664952301) |
| 50000 | training | legacy | 14.537 | 14.836 | 2.1% | 210.76 | 236.86 | [Pass](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/53174834044/job/164664952406) |
| 50000 | training | aligned | 19.783 | 14.343 | -27.5% | 203.59 | 218.28 | [Pass](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/53174834044/job/164664952406) |
| 100000 | rollout | legacy | 14.245 | 14.340 | 0.7% | 293.93 | 312.05 | [Pass](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/53174834044/job/164664951979) |
| 100000 | rollout | aligned | 14.249 | 13.452 | -5.6% | 290.19 | 306.23 | [Pass](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/53174834044/job/164664951979) |
| 100000 | training | legacy | 13.965 | 12.794 | -8.4% | 210.67 | 231.26 | [Pass](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/53174834044/job/164664952318) |
| 100000 | training | aligned | 14.464 | 13.270 | -8.3% | 205.60 | 232.64 | [Pass](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/53174834044/job/164664952318) |
| 500000 | rollout | legacy | 10.472 | 11.377 | 8.6% | 186.78 | 215.67 | [Pass](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/53174834044/job/164664952323) |
| 500000 | rollout | aligned | 10.807 | 10.491 | -2.9% | 181.22 | 205.11 | [Pass](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/53174834044/job/164664952323) |
| 500000 | training | legacy | 15.499 | 17.586 | 13.5% | 253.72 | 290.11 | [Fail](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/53174834044/job/164664952361) |
| 500000 | training | aligned | 14.346 | 15.366 | 7.1% | 245.28 | 268.97 | [Pass](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/53174834044/job/164664952361) |

In the 10k aligned rollout failure the indexed P95 boundary was 11.367 ms versus a limit of 11.269 ms. The 500k legacy training case was 17.586 ms versus 17.049 ms. Each had 16 of 300 saves above the permitted limit. All 300 bursts in both had 50 readers at HTTP ingress. Neither boundary request had a pending query at writer ingress. Four above-limit writes overlapped a query at 500k and zero did at 10k. These observations do not establish a SQL cause or justify relaxing the gate.

[The independent database compatibility check](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/53174834053/job/164665059967) passed with 480 verified maintenance writes. Its 60-round mixed trial reported +8.6%. That shorter trial does not supersede the 300-round matrix. [The prior diagnostic failure](https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/53173181348/job/164659756322) did not include an error code. The isolated Windows PostgreSQL 19 test and the next GitHub database check did not reproduce it. The original cause remains unknown.
