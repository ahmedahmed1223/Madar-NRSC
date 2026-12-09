import { expect, it, vi } from "vitest";
import { createTestServer, loginAgent } from "../helpers";
import { stampTaskWorkflow } from "../../src/shared/taskWorkflow";
import type { EditorialTask } from "../../src/types";

const endpoint = "/api/v1/data/operational-task-summary";
const period = { from: "2026-01-02", to: "2026-01-08" };
const a = "capacity-gaza";
const b = "capacity-other";

it("reports only the observed aggregate, not unknown-day zeroes, another station, or individual capacity", async () => {
	vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-09T10:00:00Z") });
	const server = await createTestServer();
	try {
		const db = server.db;
		const settings = db.getRow("settings", "singleton")!;
		db.writeRow(
			"settings",
			settings.id,
			{
				...settings.d,
				defaultTimezone: "Asia/Gaza",
				stations: [
					{ id: a, name: "محطة تجريبية", linkedIds: [] },
					{ id: b, name: "محطة أخرى", linkedIds: [] },
				],
			},
			settings.p,
			null,
		);
		const reporter = db.getRow("users", "usr-3")!;
		db.writeRow(
			"users",
			reporter.id,
			{
				...reporter.d,
				stationId: a,
				customPermissions: [
					"tasks.view",
					"work.assigned_only",
					"workload.view_department",
				],
			},
			reporter.p,
			null,
		);
		const deptRole = db.getRow("roles", "role-editor")!;
		const departmentId = "newsroom";
		const peerDepartmentId = "production";
		db.writeRow(
			"roles",
			"capacity-department-only",
			{
				...deptRole.d,
				id: "capacity-department-only",
				roleCode: "CAPACITY_DEPARTMENT_ONLY",
				isSystemRole: false,
				permissions: ["reports.view", "tasks.view", "workload.view_department"],
			},
			deptRole.p,
			null,
		);
		const deptViewer = db.getRow("users", "usr-2")!;
		db.writeRow(
			"users",
			deptViewer.id,
			{
				...deptViewer.d,
				stationId: a,
				departmentId,
				customRoleId: "capacity-department-only",
				customPermissions: [],
			},
			deptViewer.p,
			null,
		);
		for (const [id, idOfDepartment] of [
			[reporter.id, departmentId],
			["usr-4", peerDepartmentId],
		]) {
			const person = db.getRow("users", id)!;
			db.writeRow(
				"users",
				id,
				{ ...person.d, stationId: a, departmentId: idOfDepartment },
				person.p,
				null,
			);
		}
		const add = (
			id: string,
			day: string,
			stationId: string,
			assigneeId = reporter.id,
			malformed = false,
		) => {
			// Gaza local time is two hours ahead: the recorded completion belongs to the following local day.
			const startAt = day + "T23:00:00.000Z";
			const endAt = day + "T23:05:00.000Z";
			const initial: EditorialTask = {
				id,
				title: id,
				stationId,
				assigneeId,
				departmentId:
					assigneeId === reporter.id ? departmentId : peerDepartmentId,
				status: "IN_PROGRESS",
				priority: "NORMAL",
			};
			const started = stampTaskWorkflow(null, initial, assigneeId, startAt);
			const done = stampTaskWorkflow(
				started,
				{ ...started, status: "COMPLETED" },
				"usr-1",
				endAt,
			);
			db.writeRow(
				"tasks",
				id,
				malformed ? { ...done, execution: undefined } : done,
				1000,
				null,
			);
		};
		for (const [day, count] of [
			["2026-01-01", 4],
			["2026-01-04", 4],
			["2026-01-07", 2],
		] as const) {
			for (let n = 0; n < count; n++)
				add("gaza-" + day + "-" + n, day, a, n % 2 ? "usr-4" : reporter.id);
		}
		for (let n = 0; n < 12; n++) add("foreign-" + n, "2026-01-03", b);
		add("unproven-date", "2026-01-06", a, reporter.id, true);
		add("outside-before", "2025-12-31", a);
		add("outside-after", "2026-01-08", a);
		const admin = await loginAgent(server.app, "admin@akhbar.tv");
		const report = (station: string, from = period.from, to = period.to) =>
			admin.get(endpoint).query({ station, from, to }).expect(200);
		const good = (await report(a)).body.data.report.historicalCompletion;
		expect(good).toEqual({
			kind: "observed",
			unit: "verified-completions-per-observed-calendar-day",
			from: period.from,
			to: period.to,
			calendarDays: 7,
			observedDays: 3,
			daysWithoutVerifiedCompletions: 4,
			verifiedCompletions: 10,
			rate: 3.3,
		});
		expect(JSON.stringify(good)).not.toMatch(/usr-|gaza-|foreign-/);
		expect((await report(b)).body.data.report.historicalCompletion).toEqual({
			kind: "unknown",
			reason: "insufficient-sample",
		});
		expect(
			(await report(a, "2026-01-03", "2026-01-08")).body.data.report
				.historicalCompletion,
		).toEqual({ kind: "unknown", reason: "closed-week-required" });
		expect(
			(await report(a, "2026-01-02", "2026-01-09")).body.data.report
				.historicalCompletion,
		).toEqual({ kind: "unknown", reason: "closed-week-required" });
		const departmentOnly = await loginAgent(server.app, "editor@akhbar.tv");
		const deptReport = await departmentOnly
			.get(endpoint)
			.query({ station: a, ...period })
			.expect(200);
		// General task-read policy still supplies its old projection, including same-station tasks;
		// it must not broaden the distinct, workload-governed historical chart.
		expect(deptReport.body.data.report.completedTiming.sampleSize).toBe(10);
		expect(deptReport.body.data.report.historicalCompletion).toEqual({
			kind: "unknown",
			reason: "aggregate-scope-required",
		});
		const member = await loginAgent(server.app, "journalist@akhbar.tv");
		expect(
			(
				await member
					.get(endpoint)
					.query({ station: a, ...period })
					.expect(200)
			).body.data.report.historicalCompletion,
		).toEqual({ kind: "unknown", reason: "aggregate-scope-required" });
		await member
			.get(endpoint)
			.query({ station: b, ...period })
			.expect(404);
		db.writeRow(
			"settings",
			settings.id,
			{
				...settings.d,
				defaultTimezone: "invalid-zone",
				stations: [
					{ id: a, name: "محطة تجريبية", linkedIds: [] },
					{ id: b, name: "محطة أخرى", linkedIds: [] },
				],
			},
			settings.p,
			null,
		);
		expect((await report(a)).body.data.report.historicalCompletion).toEqual({
			kind: "unknown",
			reason: "time-zone-required",
		});
	} finally {
		server.close();
		vi.useRealTimers();
	}
});
