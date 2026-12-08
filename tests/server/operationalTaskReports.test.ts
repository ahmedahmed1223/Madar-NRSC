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
			let completed = stampTaskWorkflow(
				null,
				{ ...task("timed-task", "ops-gaza"), status: "IN_PROGRESS" },
				"usr-3",
				at("23:10"),
			);
			completed = stampTaskWorkflow(
				completed,
				{ ...completed, status: "IN_REVIEW" },
				"usr-3",
				at("23:12"),
			);
			completed = stampTaskWorkflow(
				completed,
				{ ...completed, status: "COMPLETED" },
				"usr-1",
				at("23:20"),
			);
			server.db.writeRow("tasks", completed.id, completed, 1010, null);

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
						BLOCKED: { total: 1, known: 0, unknown: 1, p50Seconds: null, p95Seconds: null },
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
							{ taskId: "my-task", path: "/tasks/my-task", flags: ["blocked"], stageEnteredAt: null },
						],
					},
					completedTiming: {
						...range,
						sampleSize: 1,
						activeSeconds: { p50: 120 },
						waitingSeconds: { p95: 480 },
					},
				},
			});
			expect(taskReportWarning(report.body.data.report, "30")).toMatchObject({
				assessment: "insufficient", knownBlocked: 0, unknownBlocked: 1, overdueIds: [],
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
				total: 2, known: 0, unknown: 2, p50Seconds: null, p95Seconds: null,
			});
			expect(
				broad.body.data.report.exceptions.rows.map(
					(row: { taskId: string }) => row.taskId,
				),
			).toEqual(["colleague-task", "my-task"]);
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
