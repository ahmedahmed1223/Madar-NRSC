# Escalation design: disabled by default

- Opt in per workflow and station/department. Keep previous manual handover reminder by default; do not enqueue existing backlog. First policy supports one tier with a configured grace interval, in-app by default, and explicit eligible supervisor roles.
- Persist a server-issued work revision, station, department, original recipient and due time. Calculate with station timezone; store deadlines in UTC. On schedule execution, re-check receipt, current assignment/revision, active work, scope and eligibility in the transaction. Reassignment closes the old schedule and begins a new interval; the prior receipt never transfers. Closing/cancelling work or losing access stops escalation.
- Notify only eligible on-duty supervisors in the current roster who can read the record in the same station/department. No global fallback. No eligible manager becomes a blocked supervisory outcome, without exposing work details. A push delivery/open, badge count or ordinary notification read is not acknowledgement.
- Generate one deterministic key per revision, recipient and tier. Persist a job decision and matched in-app notice atomically; retries and competing ticks must not duplicate. Record sent/skipped/stopped decisions. Respect device preferences and quiet hours; a deferred notification does not become urgent unless separately authorized.
- Test conflicting stations, permission revocation, supervisor replacement, role/group changes, lost responses, duplicate ticks, receipt at the deadline and overnight/DST cases on synthetic data before rollout.

## Follow-on implementation and rollout

The follow-on code supports one terminal, in-app-only supervisor notification. It is disabled unless a trusted deployment operator sets the optional environment variable `MADAR_RECEIPT_ESCALATION` in the server container. It is not a user notification preference. No queue is backfilled.

```json
[{"kind":"assignment","stationId":"gaza","departmentId":"newsroom","graceMinutes":15},{"kind":"handover","stationId":"gaza","departmentId":"newsroom","graceMinutes":15}]
```

Use actual immutable station/department IDs. Allowed workflow kinds are `assignment` and `handover`; grace is an integer from 5 to 120 minutes. Invalid/duplicate scope configuration fails closed. The supported assignments are newly created or reassigned urgent/critical editorial tasks (or existing tasks deliberately raised to urgent/critical) with an explicit station and department. A later task revision cancels the pending escalation; a new assignment can start a fresh grace period. Production card actions and requests are unchanged.

A handover opt-in requires the author and one designated recipient to be in the same station, and an authoritative receiving roster window. A roster-directed publication with multiple possible recipients stays manual. The deadline starts at the later of publication and the beginning of the receiving shift; its expiry is limited by that shift. Other eligible jobs expire two hours after their deadline. Manual reminders do not change published content, and remain available; a published correction suppresses escalation for the superseded record.

At execution the supervisor must be an explicit on-duty roster lead, with current reporting/work access in the exact same station and department, and be the single eligible candidate. A skipped or ambiguous outcome is written to the administrator's audit log; it never falls back to global administrators. An in-app escalation has no content excerpt and cannot pass the push/e-mail delivery worker, even if the recipient has those channels enabled. Removing the environment variable or a scope cancels its pending events when the scheduler next evaluates them.
