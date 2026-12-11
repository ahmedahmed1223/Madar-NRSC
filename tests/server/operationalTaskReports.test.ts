import request from "supertest";
import { describe, expect, it } from "vitest";
import { taskReportWarning } from "../../src/services/taskReportWarning";
import { stampTaskWorkflow } from "../../src/shared/taskWorkflow";
import type { EditorialTask } from "../../src/types";
import { createTestServer, loginAgent } from "../helpers";

const path = "/api/v1/data/operational-task-summary";
const range = { from: "2026-01-03", to: "2026-01-03" };
const at = (hhmm: string) => `2026-01-02T${hhmm}:00.000Z`;

function task(
	id: string,
	stationId?: string,
	assigneeId = "usr-3",
): EditorialTask {
	return {
		id,
		title: id,
		priority: "MEDIUM",
		status: "BLOCKED",
		stationId,
		assigneeId,
		blockedReason: "ينقص التسجيل",
	};
}

describe("task-only operational report", () => {
	it("applies station and canonical record authority before returning IDs or counts", async () => {
		const server = await createTestServer();
		try {
			const settings = server.db.getRow("settings", "singleton")!;
			server.db.writeRow(
				"settings",
				settings.id,
				{
					...settings.d,
					defaultTimezone: "Asia/Gaza",
					stations: [
						{ id: "ops-gaza", name: "غزة", linkedIds: [] },
						{ id: "ops-other", name: "محطة غير مرتبطة", linkedIds: [] },
					],
				},
				settings.p,
				null,
			);
			const reporter = server.db.getRow("users", "usr-3")!;
			server.db.writeRow(
				"users",
				reporter.id,
				{
					...reporter.d,
					stationId: "ops-gaza",
					customPermissions: ["tasks.view", "work.assigned_only"],
				},
				reporter.p,
				null,
			);

			const rows = [
				{
					...task("my-task", "ops-gaza"),
					statusHistory: [
						{ status: "IN_PROGRESS", at: at("23:10"), byId: "usr-3" },
						{ status: "BLOCKED", at: at("20:00"), byId: "usr-3" },
					] satisfies EditorialTask["statusHistory"],
				},
				task("colleague-task", "ops-gaza", "usr-4"),
				{ ...task("deleted-task", "ops-gaza"), deletedAt: at("23:10") },
				task("other-station-task", "ops-other"),
				task("unbound-task"),
			];
			for (const [i, row] of rows.entries())
				server.db.writeRow("tasks", row.id, row, 1000 + i, null);
			function completedTask(
				row: EditorialTask,
				start: string,
				review: string,
				end: string,
			) {
				const started = stampTaskWorkflow(
					null,
					{ ...row, status: "IN_PROGRESS" },
					"usr-3",
					at(start),
				);
				const reviewed = stampTaskWorkflow(
					started,
					{ ...started, status: "IN_REVIEW" },
					"usr-3",
					at(review),
				);
				return stampTaskWorkflow(
					reviewed,
					{ ...reviewed, status: "COMPLETED" },
					"usr-1",
					at(end),
				);
			}

			const missingStart = stampTaskWorkflow(
				null,
				{ ...task("no-start", "ops-gaza"), status: "COMPLETED" },
				"usr-1",
				at("23:20"),
			);
			const invalidStart = completedTask(
				task("invalid-start", "ops-gaza"),
				"23:05",
				"23:12",
				"23:20",
			);
			invalidStart.statusHistory![0].at = "2026-01-02T23:05:00";
			const completionRows = [
				completedTask(
					task("timed-task", "ops-gaza"),
					"23:10",
					"23:12",
					"23:20",
				),
				completedTask(
					task("timed-task-2", "ops-gaza"),
					"23:20",
					"23:23",
					"23:28",
				),
				missingStart,
				invalidStart,
				{
					...missingStart,
					id: "bad-completion-date",
					statusHistory: [
						{
							status: "COMPLETED" as const,
							byId: "usr-1",
							at: "2026-01-02T23:20:00",
						},
					],
				},
				{
					...missingStart,
					id: "malformed-history-shape",
					statusHistory: {} as EditorialTask["statusHistory"],
				},
				completedTask(
					task("hidden-timing", "ops-gaza", "usr-4"),
					"22:10",
					"22:50",
					"23:50",
				),
				completedTask(
					task("other-timing", "ops-other"),
					"22:10",
					"22:50",
					"23:50",
				),
				{
					...missingStart,
					id: "previous-local-day",
					statusHistory: [
						{ status: "COMPLETED" as const, byId: "usr-1", at: at("21:59") },
					],
				},
			];
			for (const [i, row] of completionRows.entries())
				server.db.writeRow("tasks", row.id, row, 1010 + i, null);

			expect(
				(
					await request(server.app)
						.get(path)
						.query({ ...range, station: "ops-gaza" })
				).status,
			).toBe(401);
			const member = await loginAgent(server.app, "journalist@akhbar.tv");
			const beforeReport = server.db.currentRev();
			const report = await member
				.get(path)
				.query({ ...range, station: "ops-gaza" });
			expect(report.status).toBe(200);
			expect(report.headers["cache-control"]).toBe("no-store");
			expect(report.body.data).toMatchObject({
				queueAges: {
					byStage: {
						BLOCKED: {
							total: 1,
							known: 0,
							unknown: 1,
							p50Seconds: null,
							p95Seconds: null,
						},
					},
				},
				scope: {
					stationId: "ops-gaza",
					attribution: "explicit-task-station-only",
					timeZoneSource: "system",
				},
				report: {
					unit: "tasks",
					sourceComplete: true,
					timeZone: "Asia/Gaza",
					exceptions: {
						total: 1,
						rows: [
							{
								taskId: "my-task",
								path: "/tasks/my-task",
								flags: ["blocked"],
								stageEnteredAt: null,
							},
						],
					},
					completedTiming: {
						...range,
						sampleSize: 2,
						elapsedSeconds: { p50: 540, p95: 600 },
						activeSeconds: { p50: 150, p95: 180 },
						waitingSeconds: { p50: 0, p95: 0 },
						blockedSeconds: { p50: 0, p95: 0 },
						reviewSeconds: { p50: 390, p95: 480 },
						coverage: { datedTotal: 4, missingTiming: 2, ratio: 0.5 },
					},
				},
			});
			expect(taskReportWarning(report.body.data.report, "30")).toMatchObject({
				assessment: "insufficient",
				knownBlocked: 0,
				unknownBlocked: 1,
				overdueIds: [],
			});
			expect(server.db.currentRev()).toBe(beforeReport);
			for (const hidden of rows.slice(1))
				expect(JSON.stringify(report.body)).not.toContain(hidden.id);

			const other = await member
				.get(path)
				.query({ ...range, station: "ops-other" });
			const missing = await member
				.get(path)
				.query({ ...range, station: "ops-missing" });
			expect(other.status).toBe(404);
			expect(other.body).toEqual(missing.body);

			const manager = await loginAgent(server.app, "admin@akhbar.tv");
			const broad = await manager
				.get(path)
				.query({ ...range, station: "ops-gaza" });
			expect(broad.status).toBe(200);
			expect(broad.body.data.queueAges.byStage.BLOCKED).toMatchObject({
				total: 2,
				known: 0,
				unknown: 2,
				p50Seconds: null,
				p95Seconds: null,
			});
			expect(
				broad.body.data.report.exceptions.rows.map(
					(row: { taskId: string }) => row.taskId,
				),
			).toEqual(["colleague-task", "my-task"]);
			expect(broad.body.data.report.completedTiming).toMatchObject({
				sampleSize: 3,
				waitingSeconds: { p50: 0, p95: 0 },
				reviewSeconds: { p50: 480, p95: 3600 },
				coverage: { datedTotal: 5, missingTiming: 2, ratio: 0.6 },
			});
			const empty = await member.get(path).query({
				station: "ops-gaza",
				from: "2026-01-04",
				to: "2026-01-04",
			});
			expect(empty.status).toBe(200);
			expect(empty.body.data.report.completedTiming).toMatchObject({
				sampleSize: 0,
				waitingSeconds: { p50: null, p95: null },
				reviewSeconds: { p50: null, p95: null },
				coverage: { datedTotal: 0, missingTiming: 0, ratio: null },
			});

			const legacy = await manager.get("/api/v1/data/operational-summary");
			expect(legacy.status).toBe(200);
			expect(legacy.body.data.summary).toHaveProperty("total");
			expect(legacy.body.data).not.toHaveProperty("report");

			expect(
				(
					await manager
						.get(path)
						.query({ ...range, station: "ops-gaza", from: "2026-02-30" })
				).status,
			).toBe(400);
			expect(
				(
					await manager
						.get(path)
						.query({ ...range, station: "ops-gaza", timeZone: "UTC" })
				).status,
			).toBe(400);
		} finally {
			server.close();
		}
	});
});
