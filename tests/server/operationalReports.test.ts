import { expect, it } from "vitest";
import { createTestServer, loginAgent } from "../helpers";

it("counts every permitted work record beyond bootstrap pagination and protects assigned-only scope", async () => {
	const server = await createTestServer();
	try {
		const now = new Date().toISOString();
		for (let index = 0; index < 121; index++)
			server.db.writeRow(
				"tasks",
				`summary-${index}`,
				{
					id: `summary-${index}`,
					title: "Summary task",
					categoryId: "summary-fixture",
					assigneeId: index ? "usr-1" : "usr-3",
					status: "COMPLETED",
					execution: { startedAt: new Date(Date.now() - 60000).toISOString() },
					completedAt: now,
					dueDate: new Date(Date.now() + 60000).toISOString(),
					createdAt: now,
				},
				index + 1000,
				null,
			);
		const admin = await loginAgent(server.app, "admin@akhbar.tv");
		const bootstrap = await admin.get("/api/v1/data");
		expect(bootstrap.body.collections.tasks.length).toBeLessThan(121);
		const result = await admin.get(
			"/api/v1/data/operational-summary?days=&category=task:summary-fixture",
		);
		expect(result.status).toBe(200);
		expect(result.body.data).toMatchObject({
			complete: true,
			summary: { total: 121, completed: 121, onTimeRate: 100 },
		});
		const user = server.db.getRow("users", "usr-3")!;
		server.db.writeRow(
			"users",
			user.id,
			{ ...user.d, customPermissions: ["tasks.view", "work.assigned_only"] },
			user.p,
			null,
		);
		const reporter = await loginAgent(server.app, "journalist@akhbar.tv");
		const scoped = await reporter.get(
			"/api/v1/data/operational-summary?days=&category=task:summary-fixture",
		);
		expect(scoped.status).toBe(200);
		expect(scoped.body.data.summary.total).toBe(1);
		expect(
			(await reporter.get("/api/v1/data/operational-summary?days=invalid"))
				.status,
		).toBe(400);
	} finally {
		server.close();
	}
});

it("counts current production steps once per authorized card and track, never as tasks or hidden station activity", async () => {
	const server = await createTestServer();
	try {
		const { db } = server;
		const settings = db.getRow("settings", "singleton")!;
		const actor = db.getRow("users", "usr-3")!;
		db.writeRow(
			"settings",
			settings.id,
			{
				...settings.d,
				stations: [
					{
						id: "c02-east",
						name: "المحطة المصرح بها",
						linkedIds: [],
					},
					{ id: "c02-west", name: "محطة أخرى", linkedIds: [] },
					{
						id: "c02-main",
						name: "المحطة الرئيسية",
						isMain: true,
						linkedIds: [],
					},
				],
			},
			settings.p,
			null,
		);
		db.writeRow(
			"users",
			actor.id,
			{
				...actor.d,
				stationId: "c02-east",
				workflowRoles: { news: "PREPARER" },
			},
			actor.p,
			null,
		);
		const now = new Date().toISOString();
		const old = new Date(Date.now() - 300 * 86400_000).toISOString();
		const type = "c02-step-fixture";
		const station = "c02-east";
		const scopedType = "c02-private-step-type";
		const scopedDepartment = "c02-private-step-department";
		const scopedReason = "سبب تعطّل محفوظ للمحطة الأخرى";
		const step = (
			id: string,
			status: string,
			stationId?: string,
			departmentId = "newsroom",
		) => ({
			id,
			type,
			status,
			stationId,
			departmentId,
			complexity: 1,
			doneAt: status === "DONE" ? now : undefined,
		});
		const card = (
			id: string,
			kind: string,
			steps: unknown[],
			createdAt = now,
			deletedAt?: string,
		) =>
			db.writeRow(
				"productionCards",
				id,
				{
					id,
					kind,
					title: "حقل داخلي محجوب",
					steps,
					status: "IN_PROGRESS",
					ownerStationId: station,
					priority: "NORMAL",
					createdAt,
					deletedAt,
				},
				0,
				null,
			);
		card("c02-news-a", "NEWS", [
			step("shared-id", "BLOCKED", station),
			step("shared-id", "DONE", station),
			step("hidden-station", "IN_PROGRESS", "c02-west"),
			step("archive-station", "IN_PROGRESS", "removed"),
			step("unknown-station", "IN_PROGRESS"),
			step("wrong-dept", "TODO", station, "graphics"),
			{
				...step("private-station-step", "BLOCKED", "c02-west", scopedDepartment),
				type: scopedType, blockedReason: scopedReason,
			},
			{
				...step("private-programme-step", "BLOCKED", station, "c02-programme-department"),
				executionTrack: "programmes", type: "c02-programme-execution-type",
				blockedReason: "سبب خاص بمسار البرامج",
			},
		]);
		card("c02-news-b", "NEWS", [step("shared-id", "IN_REVIEW", station)]);
		card("c02-program-hidden-for-reporter", "PROGRAM", [
			step("program-step", "BLOCKED", station),
		]);
		card("c02-old", "NEWS", [step("old-step", "BLOCKED", station)], old);
		card(
			"c02-deleted",
			"NEWS",
			[step("deleted-step", "BLOCKED", station)],
			now,
			now,
		);
		db.writeRow(
			"tasks",
			"c02-not-a-step",
			{
				id: "c02-not-a-step",
				title: "مهمة لا تصبح خطوة",
				status: "BLOCKED",
				createdAt: now,
				categoryId: type,
				departmentId: "newsroom",
				stationId: station,
			},
			0,
			null,
		);

		const reporter = await loginAgent(server.app, "journalist@akhbar.tv");
		const admin = await loginAgent(server.app, "admin@akhbar.tv");
		const summary =
			"/api/v1/data/operational-summary?days=7&department=newsroom";
		const scopedSummary = summary + "&category=step:" + type;
		const limited = (await reporter.get(scopedSummary).expect(200)).body.data;
		expect(limited.productionStages).toEqual({
			unit: "production-steps",
			tracks: [
				{
					track: "news",
					total: 2,
					stages: [
						{ stage: "BLOCKED", count: 1 },
						{ stage: "IN_REVIEW", count: 1 },
					],
				},
			],
		});
		expect(limited.summary).toMatchObject({
			total: 2, completed: 0, categories: [{ name: `step:${type}`, count: 2 }],
		});
		expect(limited.categoryIds).not.toContain(`step:${scopedType}`);
		expect(limited.categoryIds).not.toContain("step:c02-programme-execution-type");
		expect(limited.departmentIds).not.toContain(scopedDepartment);
		expect(limited.departmentIds).not.toContain("c02-programme-department");
		const broad = (await admin.get(summary).expect(200)).body.data
			.productionStages;
		expect(broad.tracks).toEqual([
			{
				track: "news",
				total: 3,
				stages: [
					{ stage: "IN_PROGRESS", count: 1 },
					{ stage: "BLOCKED", count: 1 },
					{ stage: "IN_REVIEW", count: 1 },
				],
			},
			{
				track: "programmes",
				total: 1,
				stages: [{ stage: "BLOCKED", count: 1 }],
			},
		]);
		expect(JSON.stringify(broad)).not.toMatch(
			/shared-id|hidden-station|program-step|المحطة|c02-|حقل داخلي/,
		);
		// A new stored card revision replaces the current stage; retained output
		// lineage is neither another step nor its current stage.
		const current = db.getRow("productionCards", "c02-news-b")!;
		db.writeRow(
			"productionCards",
			current.id,
			{
				...current.d,
				steps: [step("shared-id", "DONE", station)],
				log: [
					{ id: "private-c02-old-output", kind: "STEP", stepId: "shared-id",
						fromStatus: "IN_PROGRESS", toStatus: "IN_REVIEW", delivery: "PARTIAL",
						partial: { remaining: "نص داخلي لمخرج أقدم" }, at: now },
					{ id: "private-c02-current-output", kind: "STEP", stepId: "shared-id",
						fromStatus: "IN_REVIEW", toStatus: "DONE", delivery: "FINAL", at: now },
				],
			},
			current.p + 1,
			null,
		);
		const reportRevision = db.currentRev();
		const refreshed = (await reporter.get(summary).expect(200)).body.data
			.productionStages;
		expect(refreshed).toEqual({
			unit: "production-steps",
			tracks: [{
				track: "news",
				total: 2,
				stages: [{ stage: "BLOCKED", count: 1 }, { stage: "DONE", count: 1 }],
			}],
		});
		const refreshedBroad = (await admin.get(summary).expect(200)).body.data
			.productionStages;
		expect(refreshedBroad.tracks).toEqual([
			{ ...broad.tracks[0], stages: [
				{ stage: "IN_PROGRESS", count: 1 },
				{ stage: "BLOCKED", count: 1 },
				{ stage: "DONE", count: 1 },
			] },
			broad.tracks[1],
		]);
		expect(JSON.stringify({ refreshed, refreshedBroad })).not.toMatch(
			/private-c02-|نص داخلي لمخرج أقدم|shared-id|program-step/,
		);
		expect(db.currentRev()).toBe(reportRevision);
		const allDays = (
			await reporter.get(summary.replace("days=7", "days=")).expect(200)
		).body.data.productionStages;
		expect(allDays.tracks[0].total).toBe(3);
		const tasksOnly = (
			await admin.get(summary + "&category=task:" + type).expect(200)
		).body.data;
		expect(tasksOnly.summary.total).toBe(1);
		expect(tasksOnly.productionStages).toEqual({
			unit: "production-steps",
			tracks: [],
		});

		// A shared card is still readable after its second station is removed. Its other station's
		// reason, counts and search facets must disappear from the same authenticated session.
		const updateStationLink = (linkedIds: string[]) => {
			const current = db.getRow("settings", "singleton")!;
			const stations = current.d.stations.map((item: { id: string }) =>
				item.id === station ? { ...item, linkedIds } : item);
			db.writeRow("settings", current.id, { ...current.d, stations }, current.p, null);
		};
		const privateSummary = `/api/v1/data/operational-summary?days=7&category=step:${scopedType}`;
		updateStationLink(["c02-west"]);
		const withScope = (await reporter.get(privateSummary).expect(200)).body.data;
		expect(withScope.summary).toMatchObject({ total: 1, blockedReasons: [{ name: scopedReason, count: 1 }] });
		expect(withScope.categoryIds).toContain(`step:${scopedType}`);
		expect(withScope.departmentIds).toContain(scopedDepartment);
		updateStationLink([]);
		const revoked = (await reporter.get(privateSummary).expect(200)).body.data;
		expect(revoked.summary).toMatchObject({ total: 0, blockedReasons: [], categories: [] });
		expect(revoked.productionStages.tracks).toEqual([]);
		expect(JSON.stringify(revoked)).not.toContain(scopedReason);
		expect(revoked.categoryIds).not.toContain(`step:${scopedType}`);
		expect(revoked.departmentIds).not.toContain(scopedDepartment);
		expect((await reporter.get(scopedSummary).expect(200)).body.data.summary.total).toBe(2);
	} finally {
		server.close();
	}
});
