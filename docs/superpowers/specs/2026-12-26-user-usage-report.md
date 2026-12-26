# User usage report / منشئ تقرير استخدام مدار

## Intent and workflow
Add a separate, permission-aware report tab at `/reports/user-usage` (Reports → نشاط المستخدمين). An authorized administrator selects an inclusive date range (7, 30, 90 or custom ≤366 days based on station system time), a station and a department, title, report sections, ranking size, and whether administrative accounts appear in rankings. Reusable named presets are local per account/database; only presentation configuration is saved, never report results. The same document model drives the live report preview, native RTL Word, and A4 print/PDF preview. PDF is saved through the browser print engine.

## Approach
Reuse the existing Reports navigation, report authorization, the authoritative work-log summary, the document renderers, and the official Madar icon. Do not introduce a parallel reports engine, new tables, external analytics, or production migrations. This is a read-only administrative report, not employee scoring or attendance verification.

## Data and safeguards
- Total/enabled accounts, direct present-day station and department distribution, evidence of successful login in selected range, current session / recent five-minute presence, recorded activity events and active days. The retained login audit plus latest known login are used, so historical activity is not inferred from last login alone. Retention constraints are disclosed. Legacy free-text department memberships are resolved against current database settings; ambiguous, unknown and missing membership uses one explicitly unspecified group, never a default newsroom or arbitrary label.
- Work-log totals and ranking are based on the existing authorized report, intersected with current selected accounts. A missing source is unavailable, not zero. Rankings use the report's count and counted total, not inferred quality.
- User/account identity is authorized server-side with reports export, users view, audit view and audit view-all permission plus administrative role. Existing per-account station and module constraints apply. No raw log IPs, devices, work titles, content, or credentials are returned. Queries are bounded (≤5,000 selected accounts and 50,000 events per source); partial counts are explicitly lower bounds, incomplete rankings are not final.
- No role is granted new access. No caching report data offline. Export re-reads the report, validates permissions and requires data parity with preview. Print preview closes on scope changes; print/Word export authorization is rechecked.
- Future work can add department-scoped access through explicit scoped permissions and prove historical station attribution; do not silently broaden the current role or imply login/activity counts measure performance.

## Acceptance
- Invalid date and out-of-scope filters rejected, restricted role denied, account and station grouping correct; settings-bound legacy names resolve to distinct department IDs, and ambiguous or missing names stay unspecified.
- Multiple successes on one day count as one activity day (separate events remain distinct), failed logins excluded, historical successful events preserved even if last login is later.
- Read-only data and export model contain no raw log details; excluded or unavailable work does not become zero.
- Sections and title preserved identically in preview and exports; Word is a genuine DOCX and branded A4 print preview uses the official mark. Local named preset survives refresh.
- Browser checks at widths 320/390/768/1440 and protected direct-link navigation, with SQLite and PostgreSQL compatibility and standard CI.
