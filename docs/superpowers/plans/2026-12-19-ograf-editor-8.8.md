# Madar OGraf story integration implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Edit and preview a built-in timed OGraf overlay in a real bulletin story and export the reviewed version for offline rehearsal.

**Architecture:** Store an optional versioned first-party cue beside legacy graphics. Use the existing story approval, source permissions and editors. Reuse the four tested OGraf components and the separate localhost player; no arbitrary code import, no playout trigger, no pre-approved replacement.

**Tech Stack:** React, existing bulletin sync and media access, OGraf first-party components, native Web Crypto integrity, lazy JSZip, Node/PowerShell for local operation.

**Spec:** docs/OGRAF_INTEGRATION_8.8.md.

## Tasks

- [x] Validate the cue, include it in the story snapshot and history, and invalidate approval when the reviewed cue/clip changes.
- [x] Reuse the story editor and library clip source; show a versioned template and relative timing with an outside-air preview.
- [x] Export a revision-locked archive from server-confirmed story and media data; validate format, failure cases and shared player compatibility.
- [ ] Rehearse starting the local player on Windows, issue updates to separate story folders, and verify offline recovery without output.
- [ ] Verify actual .ogs authoring round trip on a separate OGraf Studio instance, without importing arbitrary executable bundles into Madar.

Acceptance of the launcher on physical Windows and approval of channel visual identity remain open. No change to the on-air bridge.
