import request from "supertest";
import { expect, it } from "vitest";
import { createTestServer, loginAgent } from "../helpers";

const endpoint = "/api/v1/workspace-assistant";
const withWeb = (
	agent: { post: (path: string) => request.Test },
	body: object,
) => agent.post(endpoint).set("X-NRCS-Client", "web").send(body);
const askTasks = { question: "مهامي اليوم" };

it("advertises disabled without opening the answer endpoint by default", async () => {
	const { app, close } = await createTestServer();
	try {
		await request(app).get(endpoint).expect(401);
		const editor = await loginAgent(app, "editor@akhbar.tv");
		const availability = await editor
			.get(endpoint)
			.expect(200)
			.expect("Cache-Control", "no-store");
		expect(availability.body).toEqual({ success: true, available: false });
		await withWeb(editor, askTasks).expect(404);
	} finally {
		close();
	}
});

it("guards the enabled endpoint with session, CSRF and password middleware", async () => {
	const { app, db, close } = await createTestServer({
		WORKSPACE_ASSISTANT_ENABLED: "true",
	});
	try {
		await withWeb(request(app), askTasks).expect(401);
		const editor = await loginAgent(app, "editor@akhbar.tv");
		await editor
			.post(endpoint)
			.send(askTasks)
			.expect(403)
			.expect((res) => expect(res.body.code).toBe("CSRF"));
		const identity = (await editor.get("/api/v1/auth/me")).body.user;
		const credential = db.getCredentials(identity.id)!;
		db.setPassword(
			identity.id,
			credential.email,
			credential.passwordHash,
			true,
		);
		await withWeb(editor, askTasks)
			.expect(403)
			.expect((res) => expect(res.body.code).toBe("PASSWORD_CHANGE_REQUIRED"));
	} finally {
		close();
	}
});

it("answers from the authenticated account only and rejects cross-account input", async () => {
	const { app, db, close } = await createTestServer({
		WORKSPACE_ASSISTANT_ENABLED: "true",
	});
	try {
		const editor = await loginAgent(app, "editor@akhbar.tv");
		const journalist = await loginAgent(app, "journalist@akhbar.tv");
		const editorId = (await editor.get("/api/v1/auth/me")).body.user.id;
		const journalistId = (await journalist.get("/api/v1/auth/me")).body.user.id;
		for (const [id, assigneeId] of [
			["assistant-editor-task", editorId],
			["assistant-journalist-task", journalistId],
		]) {
			db.writeRow(
				"tasks",
				id,
				{ id, title: id, assigneeId, status: "TODO", dueDate: "2000-01-01" },
				-100,
				null,
			);
		}
		const rev = db.currentRev();
		const response = await withWeb(editor, askTasks)
			.expect(200)
			.expect("Cache-Control", "no-store");
		expect(
			response.body.data.tasks.map((task: { id: string }) => task.id),
		).toContain("assistant-editor-task");
		expect(JSON.stringify(response.body)).not.toContain(
			"assistant-journalist-task",
		);
		await withWeb(editor, {
			...askTasks,
			userId: journalistId,
			role: "ADMIN",
		}).expect(400);
		await withWeb(editor, { question: "a".repeat(161) }).expect(400);
		await withWeb(journalist, { question: "جهز مسودة إنجاز" })
			.expect(200)
			.expect((res) => {
				expect(res.body.data).toEqual({
					kind: "context-required",
					intent: "achievement-draft",
				});
			});
		expect(db.currentRev()).toBe(rev);
	} finally {
		close();
	}
});

it("exposes the I08 station report only to aggregate managers and never accepts client scope selectors", async () => {
	const { app, db, close } = await createTestServer({ WORKSPACE_ASSISTANT_ENABLED: "true" });
	try {
		const admin = await loginAgent(app, "admin@akhbar.tv");
		const editor = await loginAgent(app, "editor@akhbar.tv");
		const user = db.listCollection("users").find((row) => row.d.email === "admin@akhbar.tv")!;
		db.writeRow("users", user.id, { ...user.d, stationId: "gaza" }, user.p, null);
		const report = await withWeb(admin, { question: "ملخص انتظار المهام" }).expect(200);
		expect(report.body.data).toMatchObject({
			kind: "management-task-wait",
			source: { stationId: "gaza", path: "/work-log-reports" },
			definition: { basis: "current-stage-at-as-of", p50: "median", p95: "nearest-rank" },
		});
		expect(JSON.stringify(report.body)).not.toMatch(/assigneeId|employeeId|taskId|fullName/);
		const denied = await withWeb(editor, { question: "ملخص انتظار المهام" }).expect(404);
		expect(denied.body.code).toBe("ASSISTANT_SOURCE_UNAVAILABLE");
		await withWeb(admin, { question: "ملخص انتظار المهام", stationId: "beirut" }).expect(400);
	} finally {
		close();
	}
});

it("keeps unavailable handovers indistinguishable from guessed references", async () => {
	const { app, db, close } = await createTestServer({
		WORKSPACE_ASSISTANT_ENABLED: "true",
	});
	try {
		const editor = await loginAgent(app, "editor@akhbar.tv");
		const crew = await loginAgent(app, "crew@akhbar.tv");
		const id = "assistant-handover-router";
		db.writeRow(
			"shiftHandovers",
			id,
			{
				id,
				state: "PUBLISHED",
				departmentId: "newsroom",
				title: "تسليم للغرفة",
				recipientDate: "2026-12-07",
				recipientShift: "EVENING",
				references: [],
			},
			0,
			null,
		);
		const body = { question: "لخص تسليم الوردية", handoverId: id };
		await withWeb(editor, body)
			.expect(200)
			.expect((res) => expect(res.body.data.source.id).toBe(id));
		const unavailable = await withWeb(crew, body).expect(404);
		const missing = await withWeb(crew, {
			...body,
			handoverId: "guessed",
		}).expect(404);
		expect(unavailable.body).toEqual(missing.body);
		expect(JSON.stringify(unavailable.body)).not.toContain(id);
	} finally {
		close();
	}
});

it("limits assistant reads by employee without blocking a colleague", async () => {
	const { app, close } = await createTestServer({
		WORKSPACE_ASSISTANT_ENABLED: "true",
	});
	try {
		const editor = await loginAgent(app, "editor@akhbar.tv");
		const journalist = await loginAgent(app, "journalist@akhbar.tv");
		for (let i = 0; i < 20; i++) await withWeb(editor, askTasks).expect(200);
		await withWeb(editor, askTasks)
			.expect(429)
			.expect("Cache-Control", "no-store")
			.expect("Retry-After", /^[1-9]\d*$/);
		await withWeb(journalist, askTasks).expect(200);
	} finally {
		close();
	}
});

it("advertises availability only to authenticated users on an enabled server", async () => {
	const { app, close } = await createTestServer({
		WORKSPACE_ASSISTANT_ENABLED: "true",
	});
	try {
		await request(app).get(endpoint).expect(401);
		const editor = await loginAgent(app, "editor@akhbar.tv");
		const response = await editor
			.get(endpoint)
			.expect(200)
			.expect("Cache-Control", "no-store");
		expect(response.body).toEqual({ success: true, available: true });
	} finally {
		close();
	}
});

it("binds a scoped assistant response to the current actor/database and rechecks record access after an Arabic preview", async () => {
	const { app, db, close } = await createTestServer({
		WORKSPACE_ASSISTANT_ENABLED: "true",
	});
	try {
		const editor = await loginAgent(app, "editor@akhbar.tv");
		const actor = (await editor.get("/api/v1/auth/me")).body.user;
		const id = "assistant-r12-shift-preview";
		const publishedAt = "2026-12-07T23:59:59.125+02:00";
		db.writeRow(
			"shiftHandovers",
			id,
			{
				id,
				state: "PUBLISHED",
				departmentId: "newsroom",
				title: "تسليم الوردية",
				note: "ملاحظات عربية محمية",
				recipientDate: "2026-12-08",
				recipientShift: "EVENING",
				publishedAt,
				references: [],
			},
			0,
			null,
		);
		const body = { question: "لَخِّصْ تسليمَ الوردية؟", handoverId: id };
		const rev = db.currentRev();
		const scoped = (actorId = actor.id, database = db.dbId, handoverId = id) =>
			withWeb(editor, { ...body, handoverId })
				.set("X-NRCS-Assistant-Actor", actorId)
				.set("X-NRCS-Assistant-Database", database);
		const mismatched = await scoped(actor.id, "archived-copy").expect(409);
		expect(mismatched.body).not.toHaveProperty("data");
		await scoped("another-employee").expect(409);
		const first = await scoped().expect(200);
		expect(first.body).toMatchObject({
			scope: { userId: actor.id, dbId: db.dbId },
			data: {
				kind: "handover-summary",
				source: {
					title: "تسليم الوردية",
					path: "/roster/handover/" + id,
					note: "ملاحظات عربية محمية",
					publishedAt: "2026-12-07T21:59:59.125Z",
				},
			},
		});
		expect(db.currentRev()).toBe(rev);
		const row = db.getRow("users", actor.id)!;
		db.writeRow(
			"users",
			row.id,
			{ ...row.d, customPermissions: ["!handover.view"] },
			row.p,
			null,
		);
		const revoked = await scoped().expect(404);
		const unavailable = await scoped(actor.id, db.dbId, "guessed-shift").expect(
			404,
		);
		expect(revoked.body).toEqual(unavailable.body);
		expect(JSON.stringify(revoked.body)).not.toContain("ملاحظات عربية محمية");
		expect(db.listCollection("handoverReceipts")).toEqual([]);
	} finally {
		close();
	}
});
