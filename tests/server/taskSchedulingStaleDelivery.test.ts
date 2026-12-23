import { expect, it, vi } from "vitest";
import * as webpush from "web-push";
vi.mock("web-push", async original => ({ ...await original<typeof import("web-push")>() }));
import { deliverPending } from "../../src/server/delivery";
import { writeNotification } from "../../src/server/notifications";
import { runTaskScheduling } from "../../src/server/taskScheduling";
import { createTestServer } from "../helpers";

it("does not send already-queued global SLA alerts after current department policy or recipient changes", async () => {
	const server = await createTestServer({
		DATABASE_ENGINE: "sqlite",
		NOTIFY_DELIVERY_SECONDS: "0",
	});
	const { db, config } = server;
	const push = vi
		.spyOn(webpush, "sendNotification")
		.mockResolvedValue({ statusCode: 201, headers: {}, body: "" });
	try {
		const original = db.getRow("settings", "singleton")!;
		const desks = [
			{ id: "override", name: "Override" },
			{ id: "disabled", name: "Disabled" },
			{ id: "global", name: "Global" },
			{ id: "moved", name: "Moved" },
		];
		const setDepartments = (departments: object[]) =>
			db.writeRow(
				"settings",
				original.id,
				{
					...original.d,
					taskWorkflow: { escalationMinutes: 1 },
					departments,
				},
				original.p,
				null,
			);
		setDepartments(desks.map((d) => ({ ...d, headUserId: "usr-1" })));
		db.savePushSubscription(
			"usr-1",
			{
				endpoint: "https://fcm.googleapis.com/push/synthetic",
				p256dh: "key",
				auth: "auth",
			},
			"test",
		);
		const now = Date.now();
		await deliverPending(db, config, now);
		for (const { id } of desks) {
			const taskId = "sla-fixture-" + id;
			db.writeRow(
				"tasks",
				taskId,
				{
					id: taskId,
					title: id,
					stationId: "gaza",
					departmentId: id,
					status: "TODO",
					priority: "URGENT",
					dueDate: new Date(now - 120_000).toISOString(),
				},
				0,
				null,
			);
		}
		expect(runTaskScheduling(db, server.dir, new Date(now))).toMatchObject({
			escalated: 4,
		});
		const existing = db
			.listCollection("notifications")
			.filter((row) => row.id.startsWith("sla-"));
		expect(existing).toHaveLength(4);
		setDepartments([
			{ ...desks[0], headUserId: "usr-1", taskEscalationMinutes: 45 },
			{ ...desks[1], headUserId: "usr-1", taskEscalationMinutes: 0 },
			{ ...desks[2], headUserId: "usr-1" },
			{ ...desks[3], headUserId: "usr-2" },
		]);
		writeNotification(
			db,
			{
				userId: "usr-1",
				category: "assignment-reminder",
				title: "ordinary",
				message: "ordinary",
			},
			{
				id: "synthetic-unrelated-notice",
				createdAt: new Date(now).toISOString(),
			},
		);
		expect(await deliverPending(db, config, now + 1)).toMatchObject({
			push: 2,
			email: 0,
		});
		expect(
			push.mock.calls.map((call) => JSON.parse(String(call[1])).body).sort(),
		).toEqual(["global", "ordinary"]);
		expect(
			db
				.listCollection("notifications")
				.filter((row) => row.id.startsWith("sla-")),
		).toEqual(existing);
		expect(await deliverPending(db, config, now + 2)).toMatchObject({
			push: 0,
			email: 0,
		});
	} finally {
		push.mockRestore();
		server.close();
	}
});
