# Communications, external work intake, and polish roadmap audit

Scope: repository evidence for roadmap waves 0.3 and 0.4, plus requested group management, browser notifications, voice notes, and contextual Task Drop Links. This is a scoped audit, not a claim that the entire polish roadmap has shipped.

## Implemented in this release

- Group rename/member management existed already for owners. Added delegated managers and owner transfer in the existing group settings, with server and client ACL validation. Managers may rename and manage ordinary members; only the owner delegates, transfers ownership, or deletes. Members cannot self-promote. Removed administrators lose management rights. Transferred owner names come from trusted user records.
- Browser push registration retries transient failures and waits for service-worker activation before using PushManager. PWA/offline registration no longer requires browser push support. Disabling push reports failed server removal rather than claiming success. Notification links stay within the app origin.
- Reusable voice-note recorder supports microphone permission errors, review/playback before attachment, explicit attachment, a two-minute recording limit, and media-track/object-URL cleanup. Task and card integration uses existing protected work-file storage and confirmed saves. Added audio/webm upload support. Card detail shows protected deliverables and audio playback.
- Existing external-intake service now supports task/card target tickets. Reuses hashed random tokens, expiry, issuer daily quota and rate limit, and single-use transaction locking. It rechecks active issuer, enabled work module, read permission, canonical work-edit policy, attachment limit, and target version at issuance/redemption/commit. Files attach atomically as protected work deliverables; unsuccessful associations remove orphan files. A subsequent target edit invalidates the ticket and the UI explains recreating it.
- Public intake now reacts to a changed URL hash and remounts the ticket form. This fixes the browser-reproduced stale-token failure when a second work link is opened in the same tab.

## Wave 0.3 status

- Retired `breaking` collection is already absent from the collection registry and server seed lists. Retired compatibility fixture symbols/types remain available; no destructive removal was attempted.
- `videos[]` and shared `videosOf` normalization already exist. Legacy `videoUrl` fallback and first-link compatibility behavior remain. `fileUrl` has 54 source references and `videoUrl` has 10 at audit time. These require a coordinated data migration and consumer audit before removal; this release retains compatibility.

## Wave 0.4 status

- `INITIAL_SETTINGS` already lives in `src/shared/settings.ts`; the client reference service imports it directly.
- `selfHealingService.ts` already has no periodic timers and no localStorage writes/removals. Diagnostics run explicitly and read the synced store; storage access only measures usage. No dead cleanup was justified there.
- `applyDepartmentSettings`/`rememberStationSettings` still maintain shared module state. Per-database context isolation remains unfinished and requires a coordinated wider migration, especially server callers and default-argument helpers. This scope does not claim it complete.
- Moved demo fixtures into `src/server/seeds/` and updated production seed imports. Previous `src/services/` paths remain compatibility reexports for existing tests/tools; no fixture symbols or content were removed. Added a test following runtime imports from both browser entry points to ensure fixture files cannot enter the browser dependency graph.

## Diagram management audit

Existing workflow maps support map/list modes, step selection, management callbacks, dependency connections and inline step editing. The older workflow diagram already supports drag/drop plus accessible reorder controls. Organizational settings already provide station network, editable department chart, and station/department matrix, gated by system.settings. No duplicate diagram system was introduced.

## Verification

- 53 focused tests passed across `tests/client/push.test.ts`, `pushWorker.test.ts`, `tests/shared/chat.test.ts`, `tests/server/chat.test.ts`, `taskDeliverablesAndComments.test.ts`, and `externalIntake.test.ts`.
- Both TypeScript configurations passed; targeted lint on changed communications/intake modules passed.
- Browser regression file: `tests/e2e/workspace-communications.spec.ts`. Group owner delegation/member read-only/manager rename/owner transfer and adversarial self-promotion checks passed repeatedly. Task contextual-link creation, actual anonymous PDF upload, protected attachment visibility, replay denial and denied-microphone retry passed. The final corrected isolated browser run passed both tests (2/2, 19.2 seconds), including card upload and switching to a second intake token in the same anonymous tab. Output: `test-results/communications-workspace-corrected`.
- No live microphone recording or external push-delivery provider was claimed as verified by the browser suite; the microphone test exercises permission-denial recovery.
