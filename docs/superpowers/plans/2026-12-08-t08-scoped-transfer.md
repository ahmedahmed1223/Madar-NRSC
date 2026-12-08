# Scoped T08 Handover Transfer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a named recipient discover and explicitly accept an individual responsibility transfer in its handover detail, separate from acknowledging the handover.

**Architecture:** A bounded participant-bound publication index manages discoverability only; the existing canonical offer and atomic acceptance remain authoritative. The existing handover detail gains an embedded RTL panel using existing dialog primitives and application controls.

**Tech Stack:** Express, common SQLite/native PostgreSQL business transaction, React, Playwright, Vitest.

**Spec:** docs/HANDOVER-TASK-TRANSFER.md and approved T08 follow-on design.

## Global Constraints

Default disabled, no global cross-station reads, title only under existing current task ACL, scope checks before any metadata/list output, no automatic acceptance, enrollment, notification, or assignment on list/read/ordinary acknowledgement. No production interactions.

## Work

- [x] Server: write failing sibling, named participant, permissions, expiry and bound tests against publication discovery.
- [x] Server: add expiring per-publication actor indexes and minimal current-authorized projections. Validate manager candidates through existing scope and canonical reassignment rules.
- [x] UI: write failing real browser journey for authorized issuer and exact recipient at desktop and 390 widths.
- [x] UI: mount separate panel in existing detail; preserve ordinary acknowledgement; disclose unchanged due date and non-inherited reminders before explicit confirmation.
- [ ] Verify: run targeted SQLite, type/build/lint, exact browser and native PostgreSQL when available; peer re-review before any integration.
