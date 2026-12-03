import { expect, it } from "vitest";
import { createTestServer, loginAgent } from "../helpers";
import { runTaskScheduling } from "../../src/server/taskScheduling";

it("creates scheduled tasks once with reset execution and respects a disabled task module", async () => {
	const server = await createTestServer();
	try {
		const admin = await loginAgent(server.app, "admin@akhbar.tv");
		const response = await admin
			.post("/api/v1/data/sync")
			.set("X-NRCS-Client", "web")
			.send({
				ops: [
					{
						c: "tasks",
						id: "recurring-fixture",
						op: "upsert",
						d: {
							id: "recurring-fixture",
							title: "فحص المعدات الدوري",
							assigneeId: "usr-6",
							status: "TODO",
							priority: "NORMAL",
							dueDate: "2030-06-12T09:00:00.000Z",
							recurrence: { frequency: "DAILY" },
							checklist: [{ id: "check", text: "فحص الصوت", done: true, doneAt: "2030-06-12T08:00:00Z", doneById: "usr-6" }],
						},
					},
				],
			});
		expect(response.body.results[0].ok).toBe(true);
		expect(
			runTaskScheduling(server.db, server.dir, new Date("2030-06-12T10:00:00Z"))
				.created,
		).toBe(1);
		expect(
			runTaskScheduling(server.db, server.dir, new Date("2030-06-12T10:00:00Z"))
				.created,
		).toBe(0);
		const copies = server.db
			.listCollection("tasks")
			.filter((row) => row.d.recurrenceSourceId === "recurring-fixture");
		expect(copies).toHaveLength(1);
		expect(copies[0].d).toMatchObject({
			status: "TODO",
			assigneeId: "usr-6",
			checklist: [{ id: "check", text: "فحص الصوت", done: false }],
		});
		expect(copies[0].d.checklist[0]).not.toHaveProperty("doneAt");
		expect(copies[0].d.checklist[0]).not.toHaveProperty("doneById");
		const settings = server.db.getRow("settings", "singleton")!;
		server.db.writeRow(
			"settings",
			"singleton",
			{ ...settings.d, moduleAccess: { tasks: { mode: "disabled" } } },
			settings.p,
			null,
		);
		expect(
			runTaskScheduling(server.db, server.dir, new Date("2030-06-13T10:00:00Z"))
				.created,
		).toBe(0);
	} finally {
		server.close();
	}
});

it("enforces dependencies on the server and deduplicates escalation to an authorized department head", async () => {
	const server = await createTestServer();
	try {
		const admin = await loginAgent(server.app, "admin@akhbar.tv");
		const upsert = async (id: string, d: object, baseV?: number) => {
			const res = await admin
				.post("/api/v1/data/sync")
				.set("X-NRCS-Client", "web")
				.send({ ops: [{ c: "tasks", id, op: "upsert", d, baseV }] });
			return res.body.results[0];
		};
		const first = await upsert("dependency", {
			id: "dependency",
			title: "تجهيز الصوت",
			status: "TODO",
			priority: "NORMAL",
			assigneeId: "usr-6",
		});
		expect(first.ok).toBe(true);
		const next = await upsert("dependent", {
			id: "dependent",
			title: "تقرير عاجل متأخر",
			status: "TODO",
			priority: "URGENT",
			assigneeId: "usr-6",
			dependsOnTaskIds: ["dependency"],
			dueDate: "2030-06-12T09:00:00.000Z",
		});
		expect(next.ok).toBe(true);
		const denied = await upsert(
			"dependent",
			{ ...next.row.d, status: "IN_PROGRESS" },
			next.row.v,
		);
		expect(denied).toMatchObject({
			ok: false,
			message: expect.stringContaining("متطلبات"),
		});
		const settings = server.db.getRow("settings", "singleton")!;
		server.db.writeRow(
			"settings",
			"singleton",
			{
				...settings.d,
				taskWorkflow: { ...settings.d.taskWorkflow, escalationMinutes: 30 },
				departments: [{ id: "field", name: "الميدان", headUserId: "usr-1" }],
			},
			settings.p,
			null,
		);
		const memberRow = server.db.getRow("users", "usr-6")!;
		server.db.writeRow(
			"users",
			"usr-6",
			{
				...memberRow.d,
				departmentId: undefined,
				department: "المراسلين الميدانيين",
			},
			memberRow.p,
			null,
		);
		const row = server.db.getRow("tasks", "dependent")!;
		server.db.writeRow(
			"tasks",
			row.id,
			{ ...row.d, departmentId: undefined },
			row.p,
			null,
		);
		expect(
			runTaskScheduling(server.db, server.dir, new Date("2030-06-12T09:29:00Z"))
				.escalated,
		).toBe(0);
		expect(
			runTaskScheduling(server.db, server.dir, new Date("2030-06-12T09:30:00Z"))
				.escalated,
		).toBe(1);
		expect(
			runTaskScheduling(server.db, server.dir, new Date("2030-06-12T09:31:00Z"))
				.escalated,
		).toBe(0);
		const done = await upsert(
			"dependency",
			{ ...first.row.d, status: "COMPLETED" },
			first.row.v,
		);
		expect(done.ok).toBe(true);
		expect(
			(
				await upsert(
					"dependent",
					{
						...server.db.getRow("tasks", "dependent")!.d,
						status: "IN_PROGRESS",
					},
					server.db.getRow("tasks", "dependent")!.v,
				)
			).ok,
		).toBe(true);
	} finally {
		server.close();
	}
});

it("does not allow self-creation rights to bypass manager-only scheduling controls", async () => {
	const server = await createTestServer();
	try {
		const settings = server.db.getRow("settings", "singleton")!;
		server.db.writeRow(
			"settings",
			"singleton",
			{
				...settings.d,
				taskWorkflow: {
					...settings.d.taskWorkflow,
					allowAssigneeCreateOwn: true,
				},
			},
			settings.p,
			null,
		);
		const reporter = await loginAgent(server.app, "reporter@akhbar.tv");
		const res = await reporter
			.post("/api/v1/data/sync")
			.set("X-NRCS-Client", "web")
			.send({
				ops: [
					{
						c: "tasks",
						id: "self-recurring",
						op: "upsert",
						d: {
							id: "self-recurring",
							title: "جدولة غير مخوّلة",
							assigneeId: "usr-6",
							status: "TODO",
							priority: "NORMAL",
							dueDate: "2030-06-12T09:00:00Z",
							recurrence: { frequency: "DAILY" },
						},
					},
				],
			});
		expect(res.body.results[0]).toMatchObject({
			ok: false,
			message: expect.stringContaining("لمسؤولي"),
		});
		expect(server.db.getRow("tasks", "self-recurring")).toBeNull();
	} finally {
		server.close();
	}
});
