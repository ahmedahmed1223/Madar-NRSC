# Madar Integrated Graphics Studio Implementation Plan

**Goal:** Make it possible to design, approve, find and reuse OGraf-compatible graphics without leaving Madar. Keep existing on-air controls and 8.8 packages working.

**Architecture:** Graphics Studio is a dedicated workspace for design and review. Media → Graphics Library is another view of the same registry, filtered by permission and version state. A project stores declarative layers and references managed media; no arbitrary HTML, JavaScript, or URL is executed by the Madar screen. The built-in editor and preview read the same schema and renderer. Consider a separately hosted OGraf design tool for advanced editing only after verified compatibility; it cannot replace the native workflow. Do not enable executing uploaded renderers on the Madar origin.

### 1. Versioned document contract
- Add rejected/accepted fixtures covering Arabic, bound text/audio-visual workflow, positions, timing, identity and local-media references. Reject unknown fields, executable content channels and unmanaged file paths. Keep the 8.8 built-in cue schema unchanged.
- Implement canonical parser under src/shared and run its tests plus the existing OGraf story/export tests.
### 2. Shared registry and approvals
- Persist one registry, using PostgreSQL and SQLite compatibility, immutable approved version snapshots and separate create/approve permissions. Use an expected revision for saves. Deny unapproved template selections in server routes, not only UI. A new edit of a published template is a draft; existing story links remain pinned. Audit the real person for approve/archive; archiving blocks new use without breaking history.
- Integration-test designer, reviewer and editor across two departments, simultaneous saves, approval, reuse, version restore and migration without default-role changes.
### 3. Workspace and reuse
- Add a separate Graphics Studio route without changing existing newsroom CG controls. Canvas: layered text/shapes/library assets, guides, right-to-left text, order, positions, timing, preview and reuse of starter templates. Media → Graphics Library provides Arabic search, thumbnails, filters, duplication and insertion without copying the registry. Use existing media picker and preview components when possible.
- Test design to approval to insertion in a story, bulletin and programme; browser visual parity on 16:9 and vertical frames. Preserve old rows and templates.
### 4. Packaging and offline station
- Package exact approved template/video/story versions. Maintain per-source and per-story cache identity, verify assets before activation, retain the last complete approved cache when disconnected, and never silently switch an open preview.
- Acceptance: two stories at the same revision, different media formats, a corrupt or interrupted update, offline restart, and an update of only one story. Use an isolated non-air environment. A physical station, external import compatibility and broadcast output each require separate acceptance.

### Studio integration feasibility gate
OGraf is the EBU interchange/playout specification; OGraf Studio is a distinct visual authoring application. Prove that a pinned, reviewed Studio build can be hosted as a separate service while presenting it in Madar's Graphics workspace, without sharing cookies/credentials, writing to the newsroom database, or enabling station outputs. Use a test workspace and only synthetic assets. Prove editable project reopen (.ogs) and export (.ograf.zip) at the documented interface first; use an explicit authenticated transfer limited to the selected project's approved assets. No private Madar data crosses until the contract is verified. Keep Madar's native registry and editorial fields independent so the editor can be replaced without breaking approved templates. If embedded authoring won't meet the isolation, integration or AGPL review gates, do not pass off an external link as an integrated editor: finish native authoring against the current document contract instead.

Primary references: https://ograf.ebu.io/ and https://ografstudio.org/docs/.
