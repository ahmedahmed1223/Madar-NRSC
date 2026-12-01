import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { departmentsOf } from "../../src/shared/departments";
import { createTestServer, loginAgent } from "../helpers";
let server: Awaited<ReturnType<typeof createTestServer>>;
const H = { "X-NRCS-Client": "web" };
beforeAll(async () => {
	server = await createTestServer();
	const row = server.db.getRow("settings", "singleton")!;
	server.db.writeRow(
		"settings",
		"singleton",
		{
			...row.d,
			stations: [
				{ id: "gaza", name: "غزة", linkedIds: [] },
				{ id: "beirut", name: "بيروت", linkedIds: [] },
			],
		},
		row.v,
		null,
	);
});
afterAll(() => server.close());
const put = (d: any, baseV?: number) => ({
	c: "requests",
	op: "upsert",
	id: d.id,
	d,
	...(baseV ? { baseV } : {}),
});
const setUser = (id: string, patch: object) => {
	const row = server.db.getRow("users", id)!;
	server.db.writeRow("users", id, { ...row.d, ...patch }, row.v, null);
};
describe("request routing boundaries", () => {
	it("requires an explicit active destination for GENERAL and stamps fixed request types to their configured desk", async () => {
		const journalist = await loginAgent(server.app, "journalist@akhbar.tv");
		const general = await journalist.post("/api/v1/data/sync").set(H).send({ ops: [put({
			id: "routing-general-missing-desk", type: "GENERAL", title: "No destination",
		})] });
		expect(general.body.results[0]).toMatchObject({ ok: false, code: "FORBIDDEN", message: "اختر قسماً فعالاً للطلب" });
		expect(server.db.getRow("requests", "routing-general-missing-desk")).toBeNull();

		const fixed = await journalist.post("/api/v1/data/sync").set(H).send({ ops: [put({
			id: "routing-fixed-desk", type: "MONTAGE", departmentId: "production", title: "Configured destination",
		})] });
		expect(fixed.body.results[0].ok).toBe(true);
		expect(server.db.getRow("requests", "routing-fixed-desk")?.d.departmentId).toBe("montage");
	});
	it("does not project or mutate another department request or an out-of-scope station queue", async () => {
		setUser("usr-3", { stationId: "gaza" });
		setUser("usr-7", { stationId: "gaza" });
		const journalist = await loginAgent(server.app, "journalist@akhbar.tv");
		const media = await loginAgent(server.app, "media@akhbar.tv");
		for (const req of [
			{
				id: "routing-other-dept",
				type: "GRAPHICS",
				departmentId: "graphics",
				stationId: "gaza",
			},
			{
				id: "routing-other-station",
				type: "MONTAGE",
				departmentId: "montage",
				stationId: "beirut",
			},
		])
			server.db.writeRow(
				"requests",
				req.id,
				{
					...req,
					requesterId: "usr-1",
					title: req.id,
					status: "OPEN",
					requesterName: "مدير",
					createdAt: new Date().toISOString(),
					updatedAt: new Date().toISOString(),
				},
				0,
				null,
			);
		const response = await media.get("/api/v1/data");
		const ids = response.body.collections.requests.map((row: any) => row.id);
		expect(ids).not.toContain("routing-other-dept");
		expect(ids).not.toContain("routing-other-station");
		const foreign = server.db.getRow("requests", "routing-other-station")!;
		const mutation = await media
			.post("/api/v1/data/sync")
			.set(H)
			.send({ ops: [put({ ...foreign.d, status: "DONE" }, foreign.v)] });
		expect(mutation.body.results[0].ok).toBe(false);
		const create = await journalist
			.post("/api/v1/data/sync")
			.set(H)
			.send({
				ops: [
					put({
						id: "routing-invalid-destination",
						type: "MONTAGE",
						title: "wrong station",
						stationId: "beirut",
					}),
				],
			});
		expect(create.body.results[0].ok).toBe(false);
	});
	it("rejects a named recipient from another department or a disabled recipient, and waits on its actual handler", async () => {
		const journalist = await loginAgent(server.app, "journalist@akhbar.tv");
		const media = await loginAgent(server.app, "media@akhbar.tv");
		const wrong = await journalist
			.post("/api/v1/data/sync")
			.set(H)
			.send({
				ops: [
					put({
						id: "routing-wrong-user",
						type: "MONTAGE",
						title: "bad destination",
						addressedToId: "usr-3",
					}),
				],
			});
		expect(wrong.body.results[0].ok).toBe(false);
		const record = {
			id: "routing-named",
			type: "MONTAGE",
			departmentId: "montage",
			stationId: "gaza",
			requesterId: "usr-3",
			requesterName: "sender",
			addressedToId: "another-handler",
			assigneeId: "another-handler",
			title: "named",
			status: "ACCEPTED",
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		};
		server.db.writeRow("requests", record.id, record, 0, null);
		const row = server.db.getRow("requests", record.id)!;
		const stolen = await media
			.post("/api/v1/data/sync")
			.set(H)
			.send({ ops: [put({ ...record, status: "DONE" }, row.v)] });
		expect(stolen.body.results[0].ok).toBe(false);
	});
	it("routes configured custom departments, validates reassignment and records requester delivery review", async () => {
		const journalist = await loginAgent(server.app, "journalist@akhbar.tv");
		const media = await loginAgent(server.app, "media@akhbar.tv");
		const admin = await loginAgent(server.app, "admin@akhbar.tv");
		setUser("usr-6", {
			stationId: "gaza",
			departmentId: "montage",
			department: "المونتاج",
		});
		const nextHandler = await loginAgent(server.app, "reporter@akhbar.tv");
		const settings = server.db.getRow("settings", "singleton")!;
		const departments = [
			...departmentsOf(settings.d),
			{ id: "routing-custom-desk", name: "مكتب مخصص", stationIds: ["gaza"] },
		];
		server.db.writeRow(
			"settings",
			"singleton",
			{ ...settings.d, departments },
			settings.v,
			null,
		);
		const create = (
			agent: Awaited<ReturnType<typeof loginAgent>>,
			record: any,
		) =>
			agent
				.post("/api/v1/data/sync")
				.set(H)
				.send({ ops: [put(record)] });
		const general = await create(journalist, {
			id: "routing-general",
			type: "GENERAL",
			departmentId: "routing-custom-desk",
			stationId: "gaza",
			title: "طلب للقسم المخصص",
		});
		expect(general.body.results[0]).toMatchObject({ ok: true });
		expect(
			server.db.getRow("requests", "routing-general")!.d.departmentId,
		).toBe("routing-custom-desk");
		const created = await create(journalist, {
			id: "routing-lifecycle",
			type: "MONTAGE",
			stationId: "gaza",
			addressedToId: "usr-7",
			title: "تسليم للتدقيق",
		});
		expect(created.body.results[0]).toMatchObject({ ok: true });
		const update = async (
			agent: Awaited<ReturnType<typeof loginAgent>>,
			patch: any,
		) => {
			const row = server.db.getRow("requests", "routing-lifecycle")!;
			return (
				await agent
					.post("/api/v1/data/sync")
					.set(H)
					.send({ ops: [put({ ...row.d, ...patch }, row.v)] })
			).body.results[0];
		};
		expect((await update(media, { status: "ACCEPTED" })).ok).toBe(true);
		expect((await update(nextHandler, { status: "DONE" })).ok).toBe(false);
		expect(
			(await update(admin, { addressedToId: "usr-3", status: "OPEN" })).ok,
		).toBe(false);
		expect(
			(await update(admin, { addressedToId: "usr-6", status: "OPEN" })).ok,
		).toBe(true);
		expect(
			server.db.getRow("requests", "routing-lifecycle")!.d.addressedToName,
		).toBeTruthy();
		expect((await update(nextHandler, { status: "ACCEPTED" })).ok).toBe(true);
		expect((await update(nextHandler, { status: "DONE" })).ok).toBe(true);
		expect((await update(nextHandler, { reviewAccepted: true })).ok).toBe(
			false,
		);
		expect(
			(
				await update(journalist, {
					reviewAccepted: true,
					reviewedById: "usr-1",
					reviewedAt: "2000-01-01T00:00:00Z",
				})
			).ok,
		).toBe(true);
		expect(server.db.getRow("requests", "routing-lifecycle")!.d).toMatchObject({
			reviewAccepted: true,
			reviewedById: "usr-3",
		});
		expect(
			(
				await update(journalist, {
					status: "ACCEPTED",
					reviewAccepted: false,
					reviewNote: "أضف المصدر",
				})
			).ok,
		).toBe(true);
		const final = server.db.getRow("requests", "routing-lifecycle")!.d;
		expect(final.history.at(-1).note).toBe("أضف المصدر");
		expect(final.reviewedAt).toBeUndefined();
		expect(
			server.db
				.listCollection("notifications")
				.some(
					(row) =>
						row.d.userId === "usr-6" && row.d.title.includes("أُعيد توجيه"),
				),
		).toBe(true);
	});
});
