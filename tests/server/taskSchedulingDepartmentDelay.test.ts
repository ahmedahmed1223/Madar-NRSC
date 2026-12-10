import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { NewsroomDatabase } from "../../src/server/db";
import { runTaskScheduling } from "../../src/server/taskScheduling";

it("uses a department deadline without reinterpreting UTC, sending externally, or duplicating after reopen", () => {
	const dir = mkdtempSync(join(tmpdir(), "madar-deadline-reopen-"));
	let db = new NewsroomDatabase(dir);
	const noExternalFetch = vi.fn(() => {
		throw new Error("unexpected external delivery");
	});
	vi.stubGlobal("fetch", noExternalFetch);
	try {
		const addUser = (id: string) =>
			db.writeRow(
				"users",
				id,
				{
					id,
					fullName: id,
					isActive: true,
					role: "SUPER_ADMIN",
					stationId: "synthetic-station",
				},
				0,
				null,
			);
		for (const id of ["old-head", "new-head", "old-assignee", "new-assignee"])
			addUser(id);
		const settings = (
			headUserId: string,
			defaultTimezone: string,
			taskEscalationMinutes: unknown = 45,
		) =>
			db.writeRow(
				"settings",
				"singleton",
				{
					defaultTimezone,
					taskWorkflow: { escalationMinutes: 30 },
					stations: [
						{ id: "synthetic-station", name: "محطة اختبار", isMain: true },
					],
					departments: [
						{
							id: "synthetic-desk",
							name: "قسم تدريبي",
							headUserId,
							taskEscalationMinutes,
						},
					],
				},
				0,
				null,
			);
		settings("old-head", "Asia/Gaza");
		const write = (id: string, status: string, assigneeId: string) =>
			db.writeRow(
				"tasks",
				id,
				{
					id,
					title: "مهمة محلية اصطناعية",
					priority: "URGENT",
					status,
					assigneeId,
					dueDate: "2030-06-12T09:00:00.000Z",
					stationId: "synthetic-station",
					departmentId: "synthetic-desk",
				},
				0,
				null,
			);
		write("keep-open", "TODO", "old-assignee");
		write("closed-before-due", "TODO", "old-assignee");
		const run = (now: string) => runTaskScheduling(db, dir, new Date(now));
		expect(run("2030-06-12T09:29:59.999Z")).toEqual({
			created: 0,
			escalated: 0,
		});
		settings("new-head", "Europe/London", 0);
		expect(run("2030-06-12T09:31:00.000Z").escalated).toBe(0);
		settings("new-head", "Europe/London", "45");
		expect(run("2030-06-12T09:31:00.000Z").escalated).toBe(0);
		settings("new-head", "Europe/London");
		write("keep-open", "TODO", "new-assignee");
		write("closed-before-due", "COMPLETED", "new-assignee");
		expect(run("2030-06-12T09:30:00.000Z")).toEqual({
			created: 0,
			escalated: 0,
		});
		expect(run("2030-06-12T09:44:59.999Z")).toEqual({
			created: 0,
			escalated: 0,
		});
		expect(run("2030-06-12T09:45:00.000Z")).toEqual({
			created: 0,
			escalated: 1,
		});
		const notices = db.listCollection("notifications");
		expect(notices).toHaveLength(1);
		expect(notices[0].d).toMatchObject({
			userId: "new-head",
			linkUrl: "/tasks/keep-open",
			type: "TASK",
			inAppOnly: true,
		});
		db.close();
		db = new NewsroomDatabase(dir);
		expect(run("2030-06-12T09:46:00.000Z")).toEqual({
			created: 0,
			escalated: 0,
		});
		expect(db.listCollection("notifications")).toEqual(notices);
		expect(noExternalFetch).not.toHaveBeenCalled();
	} finally {
		vi.unstubAllGlobals();
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
