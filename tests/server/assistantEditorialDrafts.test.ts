import { expect, it, vi } from "vitest";
import { createTestServer, loginAgent } from "../helpers";

const endpoint = "/api/v1/workspace-assistant";
const summary = "لخّص مسودة الخبر";
const compare = "قارن مسودتي خبر";
const denied = {
	success: false,
	code: "ASSISTANT_SOURCE_UNAVAILABLE",
	error: "المصدر غير متاح",
};

it("summarizes or compares only current scoped drafts, without copying text or changing records", async () => {
	const { app, db, close } = await createTestServer({
		WORKSPACE_ASSISTANT_ENABLED: "true",
	});
	const fetchSpy = vi
		.spyOn(globalThis, "fetch")
		.mockRejectedValue(new Error("No provider in this fixture"));
	try {
		const actor = db.getRow("users", "usr-2")!;
		const support = db.getRow("users", "usr-10")!;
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
		db.writeRow(
			"users",
			actor.id,
			{ ...actor.d, stationId: "gaza" },
			actor.p,
			null,
		);
		db.writeRow(
			"users",
			support.id,
			{ ...support.d, stationId: "gaza", role: "SUPPORT_SERVICES" },
			support.p,
			null,
		);
		const fixtures = [
			{
				id: "assistant-draft-a",
				stationId: "gaza",
				status: "DRAFT",
				title: "عنوان التغطية",
				summary: "الملخص الخاص الأول",
				content: "نص داخلي سري",
				internalNotes: "ملاحظة داخلية سرية",
				updatedAt: "2026-12-08T19:05:00+02:00",
			},
			{
				id: "assistant-draft-b",
				stationId: "gaza",
				status: "DRAFT",
				title: "عنوان التغطية",
				summary: "ملخص آخر خاص",
				content: "",
			},
			{
				id: "assistant-draft-away",
				stationId: "beirut",
				status: "DRAFT",
				title: "عنوان من محطة أخرى",
				summary: "",
				content: "",
			},
			{
				id: "assistant-draft-published",
				stationId: "gaza",
				status: "PUBLISHED",
				title: "سجل منشور",
				summary: "",
				content: "",
			},
		];
		for (const item of fixtures)
			db.writeRow("news", item.id, { ...item, authorId: actor.id }, 0, null);
		const [a, b, away, published] = fixtures;
		const editor = await loginAgent(app, actor.d.email);
		const outsider = await loginAgent(app, support.d.email);
		const ask = (agent: typeof editor, body: object) =>
			agent.post(endpoint).set("X-NRCS-Client", "web").send(body);
		const rev = db.currentRev();

		await ask(editor, { question: summary })
			.expect(200)
			.expect((res) =>
				expect(res.body.data).toEqual({
					kind: "context-required",
					intent: "editorial-draft-summary",
				}),
			);
		await ask(editor, { question: compare, newsId: a.id })
			.expect(200)
			.expect((res) => expect(res.body.data.kind).toBe("context-required"));
		const single = (
			await ask(editor, { question: summary, newsId: a.id })
				.expect(200)
				.expect("Cache-Control", "no-store")
		).body.data;
		expect(single).toMatchObject({
			kind: "editorial-draft-summary",
			sources: [
				{
					id: a.id,
					title: a.title,
					path: "/news/" + a.id,
					revision: db.getRow("news", a.id)!.v,
					updatedAt: "2026-12-08T17:05:00.000Z",
				},
			],
			facts: [
				{ field: "title", present: true },
				{ field: "summary", present: true },
				{ field: "content", present: true },
			],
		});
		await ask(editor, { question: summary, newsId: a.id })
			.set("X-NRCS-Assistant-Actor", actor.id)
			.set("X-NRCS-Assistant-Database", "stale-database")
			.expect(409)
			.expect((res) => expect(res.body.code).toBe("ASSISTANT_SCOPE_CHANGED"));
		await ask(editor, { question: summary, newsId: a.id })
			.set("X-NRCS-Assistant-Actor", support.id)
			.set("X-NRCS-Assistant-Database", db.dbId)
			.expect(409);
		const pair = (
			await ask(editor, {
				question: compare,
				newsId: a.id,
				compareNewsId: b.id,
			}).expect(200)
		).body.data;
		expect(pair).toMatchObject({
			kind: "editorial-draft-comparison",
			sources: [{ id: a.id }, { id: b.id }],
			facts: [
				{ field: "title", change: "same" },
				{ field: "summary", change: "changed" },
				{ field: "content", change: "missing-second" },
			],
		});
		for (const secret of [
			a.content,
			a.summary,
			a.internalNotes,
			b.summary,
			away.title,
			published.title,
		]) {
			expect(JSON.stringify([single, pair])).not.toContain(secret);
		}
		for (const compareNewsId of [
			away.id,
			published.id,
			"assistant-draft-unknown",
			a.id,
		])
			await ask(editor, {
				question: compare,
				newsId: a.id,
				compareNewsId,
			}).expect(404, denied);
		await ask(outsider, { question: summary, newsId: a.id }).expect(
			404,
			denied,
		);
		await ask(editor, { question: summary, newsId: "../x" }).expect(400);
		await ask(editor, { question: "انشر هذه المسودة", newsId: a.id })
			.expect(200)
			.expect((res) => expect(res.body.data).toEqual({ kind: "unsupported" }));
		expect(db.currentRev()).toBe(rev);
		expect(fetchSpy).not.toHaveBeenCalled();

		const draft = db.getRow("news", b.id)!;
		db.writeRow(
			"news",
			draft.id,
			{ ...draft.d, status: "PUBLISHED" },
			draft.p,
			null,
		);
		await ask(editor, {
			question: compare,
			newsId: a.id,
			compareNewsId: b.id,
		}).expect(404, denied);
		const user = db.getRow("users", actor.id)!;
		db.writeRow(
			"users",
			user.id,
			{ ...user.d, customPermissions: ["!news.view"] },
			user.p,
			null,
		);
		await ask(editor, { question: summary, newsId: a.id }).expect(404, denied);
	} finally {
		fetchSpy.mockRestore();
		close();
	}
});
