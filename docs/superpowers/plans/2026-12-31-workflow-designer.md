# Workflow Designer Implementation Plan

> Use superpowers:executing-plans and TDD to verify each change.

**Goal:** A single Settings entry for supported Madar workflow design using the real editors.

**Architecture:** Reuse the existing production workflow and task draft controls, the assignment template library, HR approval editor with explicit station/department scope, and administrative request settings. No separate workflow engine, permissions, arbitrary actions or persistence stores. Keep production/project route aliases and existing policies intact.

**Constraints:** No new dependencies, no live data, no remote push, no artificial runtime preview. Work within the lazy settings bundle and retain existing approvals/validation. Project states continue canonical task transitions; no retroactive replay of historic records.

1. Test all three HR approval sequences against canonical approval logic. Add a lightweight pure visual sequence and reuse it in the existing human resources policy editor.
2. Test consolidated designer entry and original task/assignment paths. Embed the canonical HR policy editor using server-scoped options, explicit permission, account/database fencing, and guarded dirty/saving states.
3. Add administrative request policy entry only when actual canonical editor is available. Link project column and task rules to canonical controls; distinguish global task rules from project-specific presentation. No unsupported arbitrary workflow effects.
4. Verify isolated component/runtime tests, SQLite/PG integration as feasible, UI desktop/mobile/dark, build budget, document unsupported features. 
