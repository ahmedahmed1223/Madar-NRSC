# 9.6 — مركز الدوام / Roster Center (additive backend design)

## Intent and approach

Keep the existing 9.4.0 roster, recurring plans, leave approvals, handover references and work-log reporting as their only authoritative sources. Extend rather than replace. A parallel attendance or payroll database would fork the truth and is explicitly out of scope.

* Policy is per exact department/station. It stores mode, working/rest weekdays, minimum concurrent personnel coverage per shift period (each can override default), and named planning delegates. Existing effective-dated roster plans continue to implement recurring patterns. Policy modes are planning preferences, not an automatic change to existing assignments.
* Named custom shift definitions retain their old identity, optional category (standard, night, emergency, remote), editable labels and hours. Explicit entries can optionally have a stable assignment ID appended to the legacy ID to represent several non-overlapping assignments in one operational bucket. Old IDs, default shifts, projection and handovers remain compatible.
* Proposed additions are separate from the live roster. Each exact date range (maximum 31 days, maximum 400 assignments) has a revisioned draft. A special event name can identify a draft. A saved draft is **not published**. Publish is an explicit authorized operation; no deletion, replacement, or suppression of existing recurring plans. Empty draft saves discard proposals and cannot publish.
* Publication transaction rechecks current effective roster, preceding/following overnight windows, member station/department/module, approved leave, and existing IDs. A conflict rejects the entire publish. PostgreSQL database transactions obtain the global revision write lock before policy/entity reads. The authorized manager is recorded in audit; one in-app notification per affected person is emitted after commit.
* Planning delegates must be active, same exact station/department and eligible for the planning module. Delegates may read/save proposals, not publish or edit policy. Managers may revoke at any time. Assigned-work-only accounts cannot access the center. A peer cannot accept on someone else's behalf; the manager must be independent of the two employees.
* A swap is an explicit shift-transfer or reciprocal exchange request, limited to future explicit assignments within 31 calendar days. The recipient accepts, then an independent manager approves; only approval mutates the schedule atomically. A reciprocal exchange stores both entity versions and validates both receiving workers; changes to either source row invalidate the request. Both old rows are replaced atomically after approval only, with the same source hours. No projected-plan swap or automatic replacement. The lead designation is not automatically assigned to the replacement; supervisors retain responsibility for coverage. Historical or deleted references, changed scope, leave and overlap block transfer.
* Work reports show scheduled hours, not attendance. Actual hours are null (no verified attendance data source). Existing permission-scoped work-log report totals provide verified achievement count via the existing endpoint; do not count or infer payroll/attendance from the roster.

## Contracts / compatibility

* GET /api/v1/roster-center?stationId=&departmentId=&from=&to=
* PUT /api/v1/roster-center/policy
* PUT /api/v1/roster-center/draft
* POST /api/v1/roster-center/publish
* GET/POST /api/v1/roster-center/swaps, PATCH /api/v1/roster-center/swaps/:id
* Shared request and response types: src/shared/rosterCenter.ts. Future dates, Gregorian ranges, Arabic validation messages and strict Zod body validation.
* Policy, drafts and swap request state use existing transactional metadata storage (like leave requests). Published assignments use existing roster collection; no migration, rewrite or deletion of legacy data.

## Acceptance and limits

SQLite and PostgreSQL use identical server fixture tests via tests/helpers.ts, with a separate per-test database/schema. CI database compatibility runs the full suite with TEST_DATABASE_ENGINE=postgresql; do not connect to production for testing. Verify role and out-of-scope access, delegate revocation, persisted draft and reload, stale revision, overnight conflict after save, same-bucket split shifts, leave, atomic publication, deduplicated notifications, consent + approval, and regression of existing plans, leave and handover.

Coverage provides a daily distinct staff indicator and a minimum concurrently assigned/available count over every configured shift period, including previous-night overlap and partial leave subtraction. Each period may override the default threshold. Coverage shortages are explicit warnings; no automatic schedule changes or workforce optimizer. Attendance integration and automatic rotating allocation optimization need separate acceptance before extending this contract. Current modes do not rewrite legacy schedules.
