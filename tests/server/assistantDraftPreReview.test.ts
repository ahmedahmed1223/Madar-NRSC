import { expect, it, vi } from "vitest";
import {
	contentDenial,
	MIN_BODY_WORDS,
	UNTITLED_NEWS,
} from "../../src/shared/newsWorkflow";
import { createTestServer, loginAgent } from "../helpers";

it("reports only the canonical first draft review guard and never changes the draft", async () => {
	const { app, db, close } = await createTestServer({
		WORKSPACE_ASSISTANT_ENABLED: "true",
	});
	const network = vi
		.spyOn(globalThis, "fetch")
		.mockRejectedValue(new Error("No outbound calls"));
	try {
		const settings = db.getRow("settings", "singleton")!;
		db.writeRow(
			"settings",
			settings.id,
			{
				...settings.d,
				stations: [
					{ id: "gaza", name: "غزة", linkedIds: [] },
					{ id: "beirut", name: "بيروت", linkedIds: [] },
				],
			},
			settings.p,
			null,
		);
		const editorRow = db.getRow("users", "usr-2")!;
		const readerRow = db
			.listCollection("users")
			.find((row) => row.d.email === "journalist@akhbar.tv")!;
		db.writeRow(
			"users",
			editorRow.id,
			{
				...editorRow.d,
				stationId: "gaza",
				customPermissions: ["news.view", "news.edit_own"],
			},
			editorRow.p,
			null,
		);
		db.writeRow(
			"users",
			readerRow.id,
			{
				...readerRow.d,
				stationId: "gaza",
				customPermissions: ["news.view", "!news.edit_own", "!news.edit_any"],
			},
			readerRow.p,
			null,
		);
		const bodyAtThreshold =
			"نص عربي اصطناعي يحقق الحد الأدنى ولا يوهم بأنه معتمد";
		expect(bodyAtThreshold.split(" ").length).toBe(MIN_BODY_WORDS);
		const base = {
			stationId: "gaza",
			authorId: editorRow.id,
			status: "DRAFT" as const,
			title: "تجربة تحريرية",
			content: bodyAtThreshold,
			summary: "",
			updatedAt: "2026-12-08T20:00:00+02:00",
			internalNotes: "ملاحظات معلّقة خاصة",
		};
		const short = {
			...base,
			id: "assistant-prereview-short",
			content:
				"<p>نص عربي</p><script>محتوى خاص غير مرئي وغير صالح للاستخدام</script>&nbsp;",
		};
		const untitled = {
			...short,
			id: "assistant-prereview-untitled",
			title: UNTITLED_NEWS,
		};
		const complete = { ...base, id: "assistant-prereview-complete" };
		const foreign = {
			...base,
			id: "assistant-prereview-away",
			stationId: "beirut",
			title: "عنوان محجوب",
		};
		const published = {
			...base,
			id: "assistant-prereview-published",
			status: "PUBLISHED",
		};
		for (const draft of [short, untitled, complete, foreign, published])
			db.writeRow("news", draft.id, draft, 0, null);
		const editor = await loginAgent(app, editorRow.d.email);
		const reader = await loginAgent(app, readerRow.d.email);
		const ask = (actor: typeof editor, newsId?: string) =>
			actor
				.post("/api/v1/workspace-assistant")
				.set("X-NRCS-Client", "web")
				.send({ question: "ما الذي ينقص المسودة قبل المراجعة؟", newsId });
		const rev = db.currentRev();
		await ask(editor)
			.expect(200)
			.expect((res) =>
				expect(res.body.data).toEqual({
					kind: "context-required",
					intent: "editorial-draft-pre-review",
				}),
			);
		for (const draft of [untitled, short, complete]) {
			const data = (
				await ask(editor, draft.id)
					.expect(200)
					.expect("Cache-Control", "no-store")
			).body.data;
			expect(data).toMatchObject({
				kind: "editorial-draft-pre-review",
				transitionPermitted: true,
				firstBlockingField: contentDenial(draft, "UNDER_REVIEW")?.field ?? null,
				sources: [
					{
						id: draft.id,
						path: "/news/" + draft.id,
						revision: db.getRow("news", draft.id)!.v,
						updatedAt: "2026-12-08T18:00:00.000Z",
					},
				],
			});
			expect(data).not.toHaveProperty("ready");
			expect(JSON.stringify(data)).not.toContain(draft.content);
			expect(JSON.stringify(data)).not.toContain(draft.internalNotes);
		}
		const readOnly = (await ask(reader, complete.id).expect(200)).body.data;
		expect(readOnly.transitionPermitted).toBe(false);
		for (const id of [foreign.id, published.id, "unknown-pre-review-draft"]) {
			await ask(editor, id)
				.expect(404)
				.expect((res) =>
					expect(res.body.code).toBe("ASSISTANT_SOURCE_UNAVAILABLE"),
				);
		}
		expect(db.currentRev()).toBe(rev);
		expect(db.getRow("news", complete.id)!.d.status).toBe("DRAFT");
		expect(network).not.toHaveBeenCalled();
	} finally {
		network.mockRestore();
		close();
	}
});
