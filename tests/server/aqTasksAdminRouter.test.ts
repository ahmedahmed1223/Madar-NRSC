import request from "supertest";
import { expect, it } from "vitest";
import { createTestServer, loginAgent } from "../helpers";

const base = "/api/v1/aq-tasks/settings";
const workspace = { id: "test-aq-station", name: "محطة تدريب" };
const other = { id: "hidden-aq-station", name: "اسم لا يظهر" };

it("accepts only signed-in and CSRF-protected draft editing for a permitted station", async () => {
	const server = await createTestServer();
	try {
		const settings = server.db.getRow("settings", "singleton")!;
		server.db.writeRow(
			"settings",
			settings.id,
			{
				...settings.d,
				stations: [
					{ id: "main", name: "المقر", isMain: true },
					{ ...workspace, linkedIds: [] },
					{ ...other, linkedIds: [] },
				],
			},
			settings.p,
			null,
		);
		const model = server.db.getRow("users", "usr-1")!;
		server.db.writeRow(
			"users",
			model.id,
			{ ...model.d, role: "SUPER_ADMIN", stationId: workspace.id },
			model.p,
			null,
		);
		expect((await request(server.app).get(base)).status).toBe(401);
		const editor = await loginAgent(server.app, "editor@akhbar.tv");
		expect((await editor.get(base)).status).toBe(403);
		const delegated = server.db
			.listCollection("users")
			.find((row) => row.d.email === "editor@akhbar.tv")!;
		const permit = (codes: string[]) =>
			server.db.writeRow(
				"users",
				delegated.id,
				{
					...delegated.d,
					stationId: workspace.id,
					customPermissions: codes,
				},
				delegated.p,
				null,
			);
		permit(["system.settings"]);
		expect((await editor.get(base)).status).toBe(403);
		permit(["system.aq_tasks_manage"]);
		expect((await editor.get(base)).status).toBe(403);
		permit(["system.settings", "system.aq_tasks_manage"]);
		expect((await editor.get(base)).status).toBe(200);
		const admin = await loginAgent(server.app, "admin@akhbar.tv");
		const read = await admin.get(base);
		expect(read.status).toBe(200);
		expect(read.headers["cache-control"]).toBe("no-store");
		expect(read.body).toMatchObject({
			state: "draft_only",
			stations: expect.arrayContaining([workspace]),
			draft: null,
		});
		expect(JSON.stringify(read.body)).not.toContain(other.id);
		expect(JSON.stringify(read.body)).not.toContain(other.name);
		expect((await admin.get(base + "?stationId=" + other.id)).status).toBe(403);
		const change = {
			revision: 0,
			connectionId: "fixture-aq",
			origin: "https://AQ.example/",
		};
		expect(
			(await admin.put(base + "/" + workspace.id).send(change)).status,
		).toBe(403);
		const put = (body: unknown) =>
			admin
				.put(base + "/" + workspace.id)
				.set("X-NRCS-Client", "web")
				.send(body as object);
		expect((await put({ ...change, enabled: true })).status).toBe(400);
		const saved = await put(change);
		expect(saved.status).toBe(200);
		expect(saved.body).toMatchObject({
			state: "draft",
			stationId: workspace.id,
			origin: "https://aq.example",
			revision: 1,
		});
		expect((await put(change)).status).toBe(409);
		expect((await admin.get(base)).body.draft).toEqual(saved.body);
		expect((await editor.get(base)).body.draft).toEqual(saved.body);
		permit(["system.settings", "!system.aq_tasks_manage"]);
		expect(
			(
				await editor
					.put(base + "/" + workspace.id)
					.set("X-NRCS-Client", "web")
					.send({ ...change, revision: 1 })
			).status,
		).toBe(403);
		expect(
			(await admin.post("/internal/v1/external-work/batches").send({})).status,
		).toBe(404);
		expect(server.db.listMetadataWithPrefix("aq-tasks.phase1.")).toEqual([]);
	} finally {
		server.close();
	}
});
