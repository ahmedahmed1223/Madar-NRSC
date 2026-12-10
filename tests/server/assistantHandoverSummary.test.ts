import { expect, it, vi } from "vitest";
import { createTestServer, loginAgent } from "../helpers";

it("reads only the attached links and real dates in the viewer's station, without hidden aggregates or writes", async () => {
	const { app, db, close } = await createTestServer({
		WORKSPACE_ASSISTANT_ENABLED: "true",
	});
	const network = vi
		.spyOn(globalThis, "fetch")
		.mockRejectedValue(new Error("No live provider in fixture"));
	try {
		const settings = db.getRow("settings", "singleton")!;
		db.writeRow(
			"settings",
			settings.id,
			{
				...settings.d,
				defaultTimezone: "Asia/Gaza",
				stations: [
					{ id: "gaza", name: "غزة", linkedIds: [] },
					{ id: "beirut", name: "بيروت", linkedIds: [] },
				],
			},
			settings.p,
			null,
		);
		for (const [userId, stationId] of [
			["usr-2", "gaza"],
			["usr-10", "beirut"],
		]) {
			const row = db.getRow("users", userId)!;
			db.writeRow(
				"users",
				userId,
				{
					...row.d,
					stationId,
					departmentId: "newsroom",
					customPermissions: [
						"handover.view",
						"news.view",
						"tasks.view",
						"rundown.view",
					],
				},
				row.p,
				null,
			);
		}
		const editor = await loginAgent(app, db.getRow("users", "usr-2")!.d.email);
		const colleague = await loginAgent(
			app,
			db.getRow("users", "usr-10")!.d.email,
		);
		db.writeRow(
			"news",
			"local-news",
			{
				id: "local-news",
				stationId: "gaza",
				title: "رصد من غزة",
				status: "PUBLISHED",
				eventDate: "2026-12-07",
				publishDate: "2026-12-08T03:15:00+02:00",
				content: "متن غير مطلوب",
			},
			0,
			null,
		);
		db.writeRow(
			"tasks",
			"remote-task",
			{
				id: "remote-task",
				stationId: "beirut",
				title: "متابعة بيروت",
				status: "BLOCKED",
				dueDate: "2026-12-08T09:45:00+02:00",
				blockedReason: "سبب داخلي",
			},
			0,
			null,
		);
		db.writeRow(
			"tasks",
			"local-undated",
			{
				id: "local-undated",
				stationId: "gaza",
				title: "متابعة المراسل",
				status: "IN_PROGRESS",
				dueDate: "2026-02-30",
				assigneeId: "usr-2",
			},
			0,
			null,
		);
		db.writeRow(
			"bulletins",
			"remote-bulletin",
			{
				id: "remote-bulletin",
				stationId: "beirut",
				title: "نشرة مقيدة",
				date: "2026-12-08",
			},
			0,
			null,
		);
		db.writeRow(
			"bulletinStories",
			"remote-story",
			{
				id: "remote-story",
				bulletinId: "remote-bulletin",
				slug: "مادة النشرة المقيدة",
			},
			0,
			null,
		);
		db.writeRow(
			"news",
			"not-attached",
			{ id: "not-attached", stationId: "gaza", title: "خبر خارج التسليم" },
			0,
			null,
		);
		const id = "ais12-handover";
		const refs = [
			{ collection: "news", id: "local-news", note: "عنوان مسجل" },
			{ collection: "tasks", id: "remote-task", note: "ملاحظة خاصة ببيروت" },
			{ collection: "tasks", id: "local-undated", note: "" },
			{
				collection: "bulletinStories",
				id: "remote-story",
				note: "ملاحظات مخفية",
			},
		];
		const handover = {
			id,
			state: "PUBLISHED",
			departmentId: "newsroom",
			authorId: "usr-2",
			title: "متابعات الوردية",
			note: "أولوية لتأكيد جدول المراسلين",
			sourceDate: "2026-12-07",
			sourceShift: "EVENING",
			recipientDate: "2026-12-08",
			recipientShift: "MORNING",
			publishedAt: "2026-12-07T21:30:00Z",
			references: refs,
		};
		db.writeRow("shiftHandovers", id, handover, 0, null);
		const ask = (agent: typeof editor, handoverId = id) =>
			agent
				.post("/api/v1/workspace-assistant")
				.set("X-NRCS-Client", "web")
				.send({ question: "لَخِّصْ تسليمَ الوردية", handoverId });
		const rev = db.currentRev();
		const local = (
			await ask(editor).expect(200).expect("Cache-Control", "no-store")
		).body.data;
		expect(local).toMatchObject({
			kind: "handover-summary",
			source: {
				path: "/roster/handover/" + id,
				sourceDate: "2026-12-07",
				sourceShift: "EVENING",
				recipientDate: "2026-12-08",
				recipientShift: "MORNING",
				references: [
					{
						id: "local-news",
						title: "رصد من غزة",
						path: "/news/local-news",
						dates: [
							{ kind: "event", value: "2026-12-07", precision: "day" },
							{
								kind: "published",
								value: "2026-12-08T01:15:00.000Z",
								precision: "instant",
							},
						],
					},
					{
						id: "local-undated",
						path: "/tasks/local-undated",
						followUp: "due-missing",
						dates: [],
					},
				],
			},
		});
		expect(JSON.stringify(local)).not.toMatch(
			/remote-task|remote-bulletin|remote-story|مقيدة|بيروت|خاصّة|مخفية|متن غير مطلوب|خارج التسليم/,
		);
		const remote = (await ask(colleague).expect(200)).body.data;
		expect(remote.source.references).toMatchObject([
			{
				id: "remote-task",
				path: "/tasks/remote-task",
				followUp: "blocked",
				dates: [
					{
						kind: "due",
						value: "2026-12-08T07:45:00.000Z",
						precision: "instant",
					},
				],
			},
			{
				id: "remote-story",
				path: "/bulletins/remote-bulletin?story=remote-story",
				dates: [{ kind: "air", value: "2026-12-08", precision: "day" }],
			},
		]);
		expect(JSON.stringify(remote)).not.toMatch(
			/local-news|local-undated|رصد من غزة|متابعة المراسل|سبب داخلي/,
		);
		expect((await ask(editor).expect(200)).body.data).toEqual(local);
		expect(db.currentRev()).toBe(rev);
		expect(db.listCollection("handoverReceipts")).toEqual([]);
		expect(network).not.toHaveBeenCalled();
		db.writeRow(
			"shiftHandovers",
			id,
			{ ...handover, references: [refs[0], refs[2]] },
			0,
			null,
		);
		expect((await ask(editor).expect(200)).body.data).toEqual(local);
	} finally {
		network.mockRestore();
		close();
	}
});
