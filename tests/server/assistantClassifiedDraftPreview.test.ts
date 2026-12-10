import request from "supertest";
import { expect, it, vi } from "vitest";
import { setGatewayDraftClassification } from "../../src/server/aiGatewayDraftClassification";
import { createTestServer, loginAgent } from "../helpers";

const endpoint = "/api/v1/workspace-assistant";
const draftId = "preview-news-draft";

it("does not expose classified draft preview when only the ordinary assistant is enabled", async () => {
	const { app, db, close } = await createTestServer({
		WORKSPACE_ASSISTANT_ENABLED: "true",
	});
	try {
		const editor = await loginAgent(app, db.getCredentials("usr-2")!.email);
		await editor
			.post(endpoint)
			.set("X-NRCS-Client", "web")
			.send({ kind: "classified-draft-preview", draftId, expectedRevision: 1 })
			.expect(404);
		await editor
			.post(endpoint)
			.set("X-NRCS-Client", "web")
			.send({ question: "مهامي اليوم" })
			.expect(200);
	} finally {
		close();
	}
});

it("returns only actor-scoped local facts for the classified revision without egress or writes", async () => {
	const { app, db, close } = await createTestServer({
		DATABASE_ENGINE: "sqlite",
		WORKSPACE_ASSISTANT_ENABLED: "true",
		WORKSPACE_ASSISTANT_CLASSIFIED_PREVIEW_ENABLED: "true",
		AI_DEFAULT_PROVIDER: "openai",
		OPENAI_API_KEY: "fixture-no-real-provider",
		AI_DAILY_REQUESTS: "0",
	});
	const fetchSpy = vi
		.spyOn(globalThis, "fetch")
		.mockRejectedValue(new Error("No egress"));
	try {
		const settings = db.getRow("settings", "singleton")!;
		db.writeRow(
			"settings",
			settings.id,
			{
				...settings.d,
				stations: [
					{ id: "gaza", name: "غزة" },
					{ id: "beirut", name: "بيروت" },
				],
			},
			settings.p,
			null,
		);
		const [admin, editor, other] = ["usr-1", "usr-2", "usr-3"].map(
			(id) => db.getRow("users", id)!,
		);
		for (const row of [admin, editor, other]) {
			db.writeRow(
				"users",
				row.id,
				{ ...row.d, stationId: row === other ? "beirut" : "gaza" },
				row.p,
				null,
			);
		}
		const manager = {
			userId: admin.id,
			sessionId: "local-preview-fixture-approver",
		};
		db.createSession(
			manager.sessionId,
			manager.userId,
			60_000,
			undefined,
			undefined,
		);
		const actor = await loginAgent(app, db.getCredentials(editor.id)!.email);
		const outOfStation = await loginAgent(
			app,
			db.getCredentials(other.id)!.email,
		);
		const draft = {
			id: draftId,
			title: "NOT-FOR-PREVIEW-TITLE",
			summary: " ",
			content: "NOT-FOR-PREVIEW-CONTENT",
			stationId: "gaza",
			status: "DRAFT",
			authorId: editor.id,
			updatedAt: "2026-11-11T00:00:00+02:00",
		};
		db.writeRow("news", draftId, draft, 0, null);
		const pin = {
			id: draftId,
			revision: db.getRow("news", draftId)!.v,
			databaseId: db.dbId,
		};
		const body = {
			kind: "classified-draft-preview",
			draftId,
			expectedRevision: pin.revision,
		};
		const preview = (
			agent = actor,
			payload: object = body,
			actorId = editor.id,
			databaseId = pin.databaseId,
		) =>
			agent
				.post(endpoint)
				.set("X-NRCS-Client", "web")
				.set("X-NRCS-Assistant-Actor", actorId)
				.set("X-NRCS-Assistant-Database", databaseId)
				.send(payload);

		await request(app)
			.post(endpoint)
			.set("X-NRCS-Client", "web")
			.send(body)
			.expect(401);
		await actor.post(endpoint).send(body).expect(403);
		const guessed = await preview(actor, {
			...body,
			draftId: "guessed-draft",
		}).expect(404);
		const unclassified = await preview().expect(404);
		expect(unclassified.body).toEqual(guessed.body);

		expect(
			setGatewayDraftClassification(db, manager, pin, "local-only"),
		).toEqual({ kind: "classified" });
		const before = db.getRow("news", draftId);
		const revision = db.currentRev();
		const classification = db.listMetadataWithPrefix(
			"ai_gateway_draft_local_v1:",
		);
		const result = await preview()
			.expect(200)
			.expect("Cache-Control", "no-store");
		expect(result.body).toEqual({
			success: true,
			data: {
				kind: "classified-draft-preview",
				source: {
					id: draftId,
					path: "/news/preview-news-draft",
					revision: pin.revision,
					updatedAt: "2026-11-10T22:00:00.000Z",
				},
				facts: [
					{ field: "title", present: true },
					{ field: "summary", present: false },
					{ field: "content", present: true },
				],
			},
			scope: { userId: editor.id, dbId: pin.databaseId },
		});
		expect(JSON.stringify(result.body)).not.toMatch(
			/NOT-FOR-PREVIEW|fixture-approver/,
		);
		expect(
			(await preview(outOfStation, body, other.id).expect(404)).body,
		).toEqual(guessed.body);
		expect(
			(
				await preview(actor, {
					...body,
					expectedRevision: pin.revision + 1,
				}).expect(404)
			).body,
		).toEqual(guessed.body);
		expect((await preview(actor, body, other.id).expect(404)).body).toEqual(
			guessed.body,
		);
		expect(
			(await preview(actor, body, editor.id, "wrong-database").expect(404))
				.body,
		).toEqual(guessed.body);
		expect(
			(
				await actor
					.post(endpoint)
					.set("X-NRCS-Client", "web")
					.send(body)
					.expect(404)
			).body,
		).toEqual(guessed.body);
		await preview(actor, { ...body, question: "free text" }).expect(400);
		await preview(actor, { ...body, compareNewsId: "other-draft" }).expect(400);
		expect(db.currentRev()).toBe(revision);
		expect(db.getRow("news", draftId)).toEqual(before);
		expect(db.listMetadataWithPrefix("ai_gateway_draft_local_v1:")).toEqual(
			classification,
		);
		expect(db.getMeta("ai_daily_request_budget")).toBeNull();
		expect(db.getMeta("ai_gateway_one_attempt_quota_v1")).toBeNull();
		expect(fetchSpy).not.toHaveBeenCalled();

		const savedEditor = db.getRow("users", editor.id)!;
		db.writeRow(
			"users",
			editor.id,
			{ ...savedEditor.d, customPermissions: ["!news.view"] },
			savedEditor.p,
			null,
		);
		expect((await preview().expect(404)).body).toEqual(guessed.body);
		db.writeRow("users", editor.id, savedEditor.d, savedEditor.p, null);

		expect(setGatewayDraftClassification(db, manager, pin, "revoke")).toEqual({
			kind: "revoked",
		});
		expect((await preview().expect(404)).body).toEqual(guessed.body);
		expect(fetchSpy).not.toHaveBeenCalled();
	} finally {
		fetchSpy.mockRestore();
		close();
	}
});
