import { expect, it } from "vitest";
import { createTestServer, loginAgent } from "../helpers";

const endpoint = "/api/v1/workspace-assistant";
const headers = { "X-NRCS-Client": "web" };
const question = "ما الذي ينقص هذه النشرة؟";

it("checks only saved, visible rundown rows and never writes or exposes their content", async () => {
	const { app, db, close } = await createTestServer({
		WORKSPACE_ASSISTANT_ENABLED: "true",
	});
	try {
		const editor = await loginAgent(app, "editor@akhbar.tv");
		const base = db.getRow("bulletins", "bul-demo-main")!.d;
		const id = "assistant-readiness-scope";
		const settings = db.getRow("settings", "singleton")!;
		db.writeRow(
			"settings",
			settings.id,
			{
				...settings.d,
				moduleAccess: {
					bulletins: {
						mode: "everyone",
						scopes: [{ stationId: "beirut", mode: "disabled" }],
					},
					news: {
						mode: "everyone",
						scopes: [{ stationId: "beirut", mode: "disabled" }],
					},
				},
			},
			settings.p,
			null,
		);
		db.writeRow(
			"bulletins",
			id,
			{
				...base,
				id,
				title: "نشرة المدار التجريبية",
				stationId: "gaza",
				anchors: [],
				plannedSeconds: 300,
				approvalSteps: [],
			},
			0,
			null,
		);
		const record = {
			bulletinId: id,
			type: "READER",
			slug: "عنوان خاص للفحص",
			script: "هذا نص داخلي لا يخرج",
			status: "DRAFT",
		};
		db.writeRow(
			"bulletinStories",
			"assistant-visible-01",
			{
				...record,
				id: "assistant-visible-01",
				rank: 100,
				newsId: "assistant-news-hidden",
			},
			0,
			null,
		);
		db.writeRow(
			"news",
			"assistant-news-hidden",
			{
				id: "assistant-news-hidden",
				stationId: "beirut",
				title: "مصدر محجوب",
				embargoUntil: "2099-01-01T00:00:00.000Z",
			},
			0,
			null,
		);
		const ask = () =>
			editor.post(endpoint).set(headers).send({ question, bulletinId: id });
		const section = await editor
			.post("/api/v1/data/context")
			.set(headers)
			.send({ collection: "bulletins", id })
			.expect(200);
		expect(section.body.rows.map((row: { id: string }) => row.id)).toEqual([
			"assistant-visible-01",
		]);

		await editor
			.post(endpoint)
			.set(headers)
			.send({ question })
			.expect(200)
			.expect((res) =>
				expect(res.body.data).toEqual({
					kind: "context-required",
					intent: "bulletin-readiness",
				}),
			);
		const rev = db.currentRev();
		const first = await ask().expect(200).expect("Cache-Control", "no-store");
		expect(first.body.data).toMatchObject({
			kind: "bulletin-readiness",
			source: {
				path: "/bulletins/assistant-readiness-scope#bulletin-readiness",
				title: "نشرة المدار التجريبية",
			},
			timing: { estimatedSeconds: 3, plannedSeconds: 300 },
			visibleStoryCount: 1,
			issues: [
				{ code: "APPROVAL", severity: "blocker", count: 1 },
				{ code: "PRESENTER", severity: "warning", count: 1 },
			],
		});
		expect(first.text).not.toMatch(
			/عنوان خاص للفحص|هذا نص داخلي|مصدر محجوب|assistant-visible-01|assistant-news-hidden|EMBARGO/,
		);
		expect(db.currentRev()).toBe(rev);

		for (const extra of [
			{ stationId: "beirut" },
			{ floated: true },
			{ killed: true },
			{ deletedAt: new Date().toISOString() },
		]) {
			const excluded = "assistant-excluded-" + Object.keys(extra)[0];
			db.writeRow(
				"bulletinStories",
				excluded,
				{
					...record,
					id: excluded,
					rank: 200,
					...extra,
				},
				0,
				null,
			);
		}
		expect((await ask().expect(200)).body).toEqual(first.body);
		const deniedId = "assistant-denied-bulletin";
		db.writeRow(
			"bulletins",
			deniedId,
			{ ...base, id: deniedId, stationId: "beirut" },
			0,
			null,
		);
		const denied = await editor
			.post(endpoint)
			.set(headers)
			.send({ question, bulletinId: deniedId })
			.expect(404);
		const missing = await editor
			.post(endpoint)
			.set(headers)
			.send({ question, bulletinId: "assistant-missing" })
			.expect(404);
		expect(denied.body).toEqual(missing.body);
	} finally {
		close();
	}
});

it("does not infer missing video, review or rights from an unreadable media reference", async () => {
	const { app, db, close } = await createTestServer({
		WORKSPACE_ASSISTANT_ENABLED: "true",
	});
	try {
		const editor = await loginAgent(app, "editor@akhbar.tv");
		const { d: base } = db.getRow("bulletins", "bul-demo-main")!;
		const id = "assistant-media-scope";
		db.writeRow(
			"bulletins",
			id,
			{
				...base,
				id,
				anchors: [],
				plannedSeconds: 300,
				approvalSteps: [],
			},
			0,
			null,
		);
		const storyId = "assistant-clip-row";
		const clipId = "assistant-clip-opaque";
		const story = {
			id: storyId,
			bulletinId: id,
			rank: 100,
			type: "PKG",
			slug: "قصة فيديو",
			script: "مقدمة التقرير",
			anchorName: "مقدم الاختبار",
			clipMediaId: clipId,
			clipSeconds: 30,
			status: "APPROVED",
			mediaReview: {
				id: "assistant-opaque-review",
				mediaId: clipId,
				uploadId: "opaque",
				state: "REJECTED",
			},
		};
		db.writeRow("bulletinStories", storyId, story, 0, null);
		const ask = () =>
			editor
				.post(endpoint)
				.set(headers)
				.send({ question, bulletinId: id })
				.expect(200);
		const absent = await ask();
		expect(absent.body.data.issues).toEqual([]);
		db.writeRow(
			"media",
			clipId,
			{
				id: clipId,
				mediaType: "VIDEO",
				title: "اسم لا يجوز عرضه",
				fileUrl: "/api/v1/media/files/opaque",
				rights: { status: "RESTRICTED" },
				privateMessageMedia: {
					messageId: "assistant-private-thread",
					uploadId: "opaque",
				},
			},
			0,
			null,
		);
		expect((await ask()).body).toEqual(absent.body);
		db.writeRow(
			"media",
			clipId,
			{
				id: clipId,
				mediaType: "VIDEO",
				title: "اسم لا يجوز عرضه",
				fileUrl: "/api/v1/media/files/opaque",
				rights: { status: "RESTRICTED" },
			},
			0,
			null,
		);
		const readable = await ask();
		expect(readable.body.data.issues).toEqual([
			{
				code: "MEDIA_REVIEW",
				severity: "blocker",
				message: "أُوقفت المادة وطُلب بديل",
				count: 1,
			},
			{
				code: "MEDIA_RIGHTS",
				severity: "blocker",
				message: "حقوق البث مقيّدة",
				count: 1,
			},
		]);
		expect(readable.text).not.toMatch(
			/اسم لا يجوز عرضه|assistant-clip-opaque|assistant-clip-row|opaque/,
		);
	} finally {
		close();
	}
});
