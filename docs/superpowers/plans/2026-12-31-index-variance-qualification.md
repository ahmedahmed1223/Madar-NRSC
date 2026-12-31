# Indexed search variance qualification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Distinguish real search-induced save regression from ordinary tail variance and independently verify actual database statement overlap.

**Architecture:** Research-only Stage 1: canonical A/A and separate non-timed SQL overlap replay, plus deterministic RR fence. Exact application source and original release gate untouched.

**Tech Stack:** Node 26.13.1, PostgreSQL 19, Vitest, pg, node:test.

**Spec:** This document preregisters the experimental design.

## Global Constraints
- Exact source b0031a70bf343bade20bdb3bc6a32d34ff0512c9; workflow verifies full exact seven-file additions-only diff allowlist (all other tracked files byte-identical). Never touch production, deploy, merge, tag, or use real data. Dedicated synthetic loopback PG19 only with durable fsync, synchronous_commit, full_page_writes on. Two separate seed jobs, 100k tasks each, 50 identities, four independent stations, same existing fixture and revision modes. Estimated 10–15 min per seed, ≥8 GiB RAM, ≥5 GiB free disk; no other workloads. No run without dedicated capacity and explicit root approval.
- Neutral A/A: two pairs AB/BA, four fresh comparable schemas per seed, 18 warmups and 300 retained real app HTTP saves/arm (the exact original timedSave function, in a dedicated independent worker, same body/transport/monotonic timer), identical canonical settings and exact partial index present. No concurrent readers, logging, observer, or added per-request tracing; the original writer transport timestamp remains unchanged. Capture monotonic client round time and post-run committed rows; no omissions, retries or outlier exclusions. Nearest-rank P95; for both pairs require |P95 ratio−1|≤10% and conditional 95% independent-arm block-bootstrap CI entirely within ±10% (independent 18-round circular contiguous blocks per arm, 4000 fixed seeded draws; no covariance presumed across fresh schemas). Pooled absolute deviation≤10%; any invalid/missing sample, pair uncertainty, or gate failure stops Stage 2.
- Non-timed overlap separate fixture, 300 real saves and independent actual identity/assigned-candidate SQL pressure bounded at 3 connections; independent pg_stat_activity observer only during replay. Before replay, untimed EXPLAIN first/cursor exact candidate SQL must use intended exact assigned-task index. ≥240/300 intervals per seed must contain a whole observation query with sampled active save-transaction entity DML and active candidate/authority SQL, attributable to exact fixture application names, PID, current xact/query start and sample timestamps. Only writer DML with transaction/query start inside the current sendHeaders-to-response interval qualifies; classify COMMIT separately (entity DML may include task and audit writes in the same synthetic save transaction); exclude setup, unrelated SQL, client waits, stale/malformed/duplicate rows, noncontiguous observations. Record wait state, writer-only, commit, and co-active no-wait counts separately; this is co-active SQL sampling evidence, not exact temporal overlap or simultaneous CPU execution. Missing coverage fails, not inferred from HTTP dispatch or held transactions. No artificial sleep/locks as workload.
- Deterministic RR first snapshot held; independent real HTTP commit advances revision; distinct second snapshot and authority; old proof must not release, fresh proof must recover identical permissible results. This is a non-timed correctness proof, not CPU overlap.
- Stage2 requires successful qualification, then separately approved C0 canonical no index, C1 canonical exact index, C2 C1 + actual SQL pressure, C3 advanced read path with comparable query shape/count/load. Any A/A spread or overlap failure stops. No causal claim where SQL workload differs. Original full eight-cell 300-round 10/50/100/500k × training/rollout gate remains untouched; ACL and exactly matched results, zero wrong/unavailable, save P95 ≤10%, search P95<500/P99<1000. No activation until actual justified fix and all gates pass.

## Review Focus
- Reject incomplete, duplicate, nonpositive/nonfinite or misordered rounds.
- Observe only simultaneous active expected SQL; idle/observer/not wholly within save excluded.
- Verify fixture guard, durable PostgreSQL, real commits, revision advancement, canonical result parity.
- Diagnostic reports never count as release acceptance.

## Tasks
- [ ] Write node:test RED for pure neutral/overlap qualification; implement minimal module; GREEN.
- [ ] Prepare isolated synthetic fixture spec and independent diagnostic observer worker; syntax/compile and review in shared host, no timed runs.
- [ ] Dedicated seed jobs once after review and root confirmation; retain artifacts and stop on any failure.
