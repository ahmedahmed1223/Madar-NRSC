import { describe, expect, it } from "vitest";
import { summarizeOperationalTasks } from "../../src/shared/operationalTaskMetrics";
import { stampTaskWorkflow } from "../../src/shared/taskWorkflow";
import type { EditorialTask } from "../../src/types";

const at = (s: string) => `2026-12-08T${s}:00.000Z`;
const options = {
	asOf: at("22:01"),
	timeZone: "Asia/Gaza",
	from: "2026-12-08",
	to: "2026-12-08",
	complete: true,
};

function task(
	id: string,
	status: EditorialTask["status"],
	additions: Partial<EditorialTask> = {},
): EditorialTask {
	return { id, title: id, priority: "MEDIUM", status, ...additions };
}

function completed(id: string, minutes: number) {
	let item = stampTaskWorkflow(null, task(id, "TODO"), "editor", at("09:00"));
	item = stampTaskWorkflow(
		item,
		{ ...item, status: "IN_PROGRESS" },
		"worker",
		at("09:01"),
	);
	item = stampTaskWorkflow(
		item,
		{ ...item, status: "IN_REVIEW" },
		"worker",
		at("09:02"),
	);
	const end = new Date(
		Date.parse(at("09:01")) + minutes * 60_000,
	).toISOString();
	return stampTaskWorkflow(
		item,
		{ ...item, status: "COMPLETED" },
		"editor",
		end,
	);
}

describe("confirmed task operational metrics", () => {
	it("lists each open exception once, preserving concurrent flags and the station calendar", () => {
		const blocked = stampTaskWorkflow(
			null,
			task("blocked", "BLOCKED", {
				dueDate: "2026-12-08",
				blockedReason: "ينقص تسجيل المقابلة",
			}),
			"worker",
			at("21:00"),
		);
		const summary = summarizeOperationalTasks(
			[
				blocked,
				blocked,
				task("review", "IN_REVIEW"),
				task("future", "IN_PROGRESS", { dueDate: "2026-12-09" }),
				task("instant", "TODO", { dueDate: "2026-12-08T21:59:50+00:00" }),
				task("invalid", "TODO", { dueDate: "2026-12-08T03:00" }),
				task("closed", "DONE", { dueDate: "2026-12-01" }),
				task("invalid-day", "TODO", { dueDate: "2026-11-31" }),
			],
			options,
		);
		expect(summary).toMatchObject({
			unit: "tasks",
			stationDay: "2026-12-09",
			openByStage: { TODO: 3, IN_PROGRESS: 1, IN_REVIEW: 1, BLOCKED: 1 },
			exceptions: {
				total: 3,
				rows: [
					{
						taskId: "blocked",
						flags: ["blocked", "overdue"],
						blockedReason: "ينقص تسجيل المقابلة",
						stageEnteredAt: at("21:00"),
					},
					{ taskId: "instant", flags: ["overdue"], stageEnteredAt: null },
					{ taskId: "review", flags: ["review"], stageEnteredAt: null },
				],
			},
		});
	});

	it("compares only verified single-cycle completed work, separating active time and waiting", () => {
		const reopenedStart = completed("reopened", 8);
		const reopened = stampTaskWorkflow(
			reopenedStart,
			{ ...reopenedStart, status: "IN_PROGRESS" },
			"editor",
			at("10:00"),
		);
		const closedAgain = stampTaskWorkflow(
			reopened,
			{ ...reopened, status: "COMPLETED" },
			"editor",
			at("10:02"),
		);
		const noActor = completed("no-actor", 50);
		noActor.statusHistory![0].byId = "";
		const r = summarizeOperationalTasks(
			[
				completed("2", 2),
				completed("6", 6),
				completed("14", 14),
				completed("20", 20),
				closedAgain,
				noActor,
				task("legacy", "COMPLETED", { completedAt: at("09:02") }),
			],
			options,
		);
		expect(r.completedTiming).toMatchObject({
			sampleSize: 4,
			elapsedSeconds: { p50: 600, p95: 1200 },
			activeSeconds: { p50: 60, p95: 60 },
			waitingSeconds: { p50: 0, p95: 0 },
			reviewSeconds: { p50: 540, p95: 1140 },
			blockedSeconds: { p50: 0, p95: 0 },
		});
		let paused = stampTaskWorkflow(null, task("paused", "TODO"), "editor", at("09:00"));
		paused = stampTaskWorkflow(paused, { ...paused, status: "IN_PROGRESS" }, "worker", at("09:01"));
		paused = stampTaskWorkflow(paused, { ...paused, status: "BLOCKED", blockedReason: "ينتظر المادة" }, "worker", at("09:02"));
		paused = stampTaskWorkflow(paused, { ...paused, status: "IN_PROGRESS" }, "worker", at("09:07"));
		paused = stampTaskWorkflow(paused, { ...paused, status: "IN_REVIEW" }, "worker", at("09:08"));
		paused = stampTaskWorkflow(paused, { ...paused, status: "COMPLETED" }, "editor", at("09:12"));
		expect(summarizeOperationalTasks([paused], options).completedTiming).toMatchObject({
			sampleSize: 1,
			elapsedSeconds: { p50: 660, p95: 660 },
			activeSeconds: { p50: 120, p95: 120 },
			waitingSeconds: { p50: 0, p95: 0 },
			blockedSeconds: { p50: 300, p95: 300 },
			reviewSeconds: { p50: 240, p95: 240 },
		});
		expect(
			summarizeOperationalTasks([completed("next", 2)], {
				...options,
				from: "2026-12-09",
				to: "2026-12-09",
			}).completedTiming,
		).toMatchObject({
			sampleSize: 0,
			elapsedSeconds: { p50: null, p95: null },
		});
	});

	it("does not invent an entry time or count a timer inconsistent with confirmed events", () => {
		const earlier = stampTaskWorkflow(
			null,
			task("edited", "BLOCKED", { blockedReason: "أول" }),
			"editor",
			at("10:00"),
		);
		const changed = stampTaskWorkflow(
			earlier,
			{ ...earlier, blockedReason: "جديد" },
			"editor",
			at("11:00"),
		);
		const broken = completed("broken", 10);
		broken.execution!.activeSeconds = 400;
		const result = summarizeOperationalTasks(
			[
				changed,
				broken,
				task("hidden", "BLOCKED", { dueDate: "2026-12-01" }),
				task("cancelled", "CANCELLED", { dueDate: "2026-12-01" }),
			].map((row) =>
				row.id === "hidden" ? { ...row, deletedAt: at("12:00") } : row,
			),
			options,
		);
		expect(result.exceptions.rows).toMatchObject([
			{
				taskId: "edited",
				stageEnteredAt: at("10:00"),
				blockedReason: "جديد",
			},
		]);
		expect(result.completedTiming.sampleSize).toBe(0);
	});

	it("bounds the queue but states source completeness separately without changing the totals", () => {
		const rows = Array.from({ length: 55 }, (_, i) =>
			task(String(i), "BLOCKED"),
		);
		const r = summarizeOperationalTasks(rows, { ...options, complete: false });
		expect(r.sourceComplete).toBe(false);
		expect(r.exceptions.rows).toHaveLength(50);
		expect(r.exceptions.total).toBe(55);
		expect(() =>
			summarizeOperationalTasks(rows, {
				...options,
				timeZone: "Station/Unknown",
			}),
		).toThrow(RangeError);
		expect(() =>
			summarizeOperationalTasks(rows, { ...options, from: "2026-12-32" }),
		).toThrow(RangeError);
	});
});
