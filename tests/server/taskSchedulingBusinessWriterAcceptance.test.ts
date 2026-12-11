import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { runScheduledWrites } from "../../src/server/scheduledBusinessWrites";
import { taskEscalationNoticeId } from "../../src/server/taskEscalation";
import { departmentsOf } from "../../src/shared/departments";
import { createTestServer, loginAgent } from "../helpers";

const web = { "X-NRCS-Client": "web" };
const postgres = process.env.MADAR_A04_SCHEDULED_PG === "1";
type Change = {
	c: string;
	id: string;
	op: "upsert";
	baseV: number;
	d: object;
};

it.skipIf(!postgres)(
	"uses current authorized department settings on the native business worker's reminder tick",
	async () => {
		const url = new URL(process.env.POSTGRES_TEST_URL || "");
		expect(url.protocol).toBe("postgresql:");
		expect(url.hostname).toBe("127.0.0.1");
		expect(url.pathname).toBe("/madar_compatibility");
		expect(url.username).toBe("madar_compatibility");
		const server = await createTestServer({
			DATABASE_ENGINE: "postgresql",
			WIRE_POLL_MINUTES: "0",
			NOTIFY_DELIVERY_SECONDS: "0",
			STORAGE_SYNC_SECONDS: "0",
		});
		const { app, db } = server;
		try {
			expect(db.engine).toBe("postgresql");
			const adminRow = db.getRow("users", "usr-1")!;
			const producerRow = db.getRow("users", "usr-4")!;
			for (const row of [adminRow, producerRow]) {
				db.writeRow(
					"users",
					row.id,
					{ ...row.d, stationId: "gaza" },
					row.p,
					null,
				);
			}
			const admin = await loginAgent(app, adminRow.d.email);
			const producer = await loginAgent(app, producerRow.d.email);
			const save = async (actor: typeof admin, change: Change) => {
				const response = await actor
					.post("/api/v1/data/sync")
					.set(web)
					.send({ ops: [{ ...change, requestId: randomUUID() }] })
					.expect(200);
				return response.body.results[0];
			};
			const departmentId = "production";
			const setDepartment = async (
				actor: typeof admin,
				headUserId: string,
				taskEscalationMinutes: number,
			) => {
				const row = db.getRow("settings", "singleton")!;
				return save(actor, {
					c: "settings",
					id: row.id,
					op: "upsert",
					baseV: row.v,
					d: {
						...row.d,
						taskWorkflow: { ...row.d.taskWorkflow, escalationMinutes: 1 },
						departments: [
							...departmentsOf(row.d).filter((d) => d.id !== departmentId),
							{
								id: departmentId,
								name: "قسم تدريبي اصطناعي",
								headUserId,
								taskEscalationMinutes,
							},
						],
					},
				});
			};
			expect(await setDepartment(admin, adminRow.id, 180)).toMatchObject({
				ok: true,
			});
			const taskId = `a04-worker-${randomUUID()}`;
			const dueDate = new Date(Date.now() - 120 * 60_000).toISOString();
			expect(
				await save(admin, {
					c: "tasks",
					id: taskId,
					op: "upsert",
					baseV: 0,
					d: {
						id: taskId,
						status: "TODO",
						title: "مهمة اختبار محلية",
						stationId: "gaza",
						departmentId,
						assigneeId: producerRow.id,
						priority: "URGENT",
						dueDate,
					},
				}),
			).toMatchObject({ ok: true });
			const oldId = taskEscalationNoticeId(taskId, dueDate, adminRow.id);
			const newId = taskEscalationNoticeId(taskId, dueDate, producerRow.id);
			const tick = () => runScheduledWrites(db, { job: "workReminders" });
			await tick();
			expect(db.getRow("notifications", oldId)).toBeNull();
			expect(db.getRow("notifications", newId)).toBeNull();
			expect(await setDepartment(producer, producerRow.id, 1)).toMatchObject({
				ok: false,
			});
			await tick();
			expect(db.getRow("notifications", oldId)).toBeNull();
			expect(db.getRow("notifications", newId)).toBeNull();

			expect(await setDepartment(admin, producerRow.id, 45)).toMatchObject({
				ok: true,
			});
			await tick();
			expect(db.getRow("notifications", oldId)).toBeNull();
			const notice = db.getRow("notifications", newId);
			expect(notice?.d).toMatchObject({
				userId: producerRow.id,
				inAppOnly: true,
				linkUrl: `/tasks/${taskId}`,
			});
			const getData = (actor: typeof admin) =>
				actor.get("/api/v1/data").set(web).expect(200);
			expect(
				(await getData(producer)).body.collections.notifications,
			).toContainEqual(expect.objectContaining({ id: newId }));
			expect(
				(await getData(admin)).body.collections.notifications,
			).not.toContainEqual(expect.objectContaining({ id: newId }));
			await tick();
			expect(db.getRow("notifications", newId)).toEqual(notice);
			expect(
				db
					.listCollection("notifications")
					.filter((row) => row.id === oldId || row.id === newId),
			).toHaveLength(1);
		} finally {
			server.close();
		}
	},
	30_000,
);
