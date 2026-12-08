import { describe, expect, it } from "vitest";
import type { TaskReportData } from "../../src/services/operationalTaskReport";
import { taskReportWarning } from "../../src/services/taskReportWarning";

type Exception = TaskReportData["report"]["exceptions"]["rows"][number];
const at = "2026-12-08T10:00:00Z";
function row(
	id: string,
	since: string | null,
	stage: Exception["stage"] = "BLOCKED",
): Exception {
	return {
		taskId: id,
		title: id,
		path: "/tasks/" + id,
		stage,
		stageEnteredAt: since,
		dueDate: null,
		flags: stage === "BLOCKED" ? ["blocked"] : ["review"],
	};
}
function sample(rows: Exception[], total = rows.length, sourceComplete = true) {
	return { asOf: at, sourceComplete, exceptions: { total, rows } };
}

describe("optional prolonged-blockage warning", () => {
	it("counts only verified blocked rows at or beyond the chosen threshold", () => {
		const report = sample([
			row("exact", "2026-12-08T09:30:00Z"),
			row("early", "2026-12-08T09:30:01Z"),
			row("prior", "2026-12-08T11:00:00+02:00"),
			row("review", "2026-12-08T08:00:00Z", "IN_REVIEW"),
			row("missing", null),
			row("future", "2026-12-08T11:00:00Z"),
			row("local", "2026-12-08T09:00:00"),
		]);
		const warning = taskReportWarning(report, "30");
		expect(warning).toMatchObject({
			overdueIds: ["exact", "prior"],
			unknownBlocked: 3,
			coverageLimited: false,
		});
	});

	it("stays off by default, and distinguishes a partial/limited zero from a complete scan", () => {
		expect(taskReportWarning(sample([]), "")).toBeNull();
		expect(taskReportWarning(sample([]), "custom")).toBeNull();
		expect(taskReportWarning(sample([], 13), "120")).toMatchObject({
			overdueIds: [],
			unknownBlocked: 0,
			coverageLimited: true,
		});
		expect(taskReportWarning(sample([], 0, false), "120")).toMatchObject({
			coverageLimited: true,
		});
		expect(taskReportWarning(sample([]), "120")).toMatchObject({
			coverageLimited: false,
		});
	});
});

it("distinguishes complete empty scope from absent or insufficient observed timing", () => {
	expect(taskReportWarning(sample([]), "30")).toMatchObject({
		assessment: "no-blocked",
		knownBlocked: 0,
	});
	expect(taskReportWarning(sample([], 20), "30")).toMatchObject({
		assessment: "insufficient",
		knownBlocked: 0,
		unknownBlocked: 0,
		coverageLimited: true,
	});
	expect(
		taskReportWarning(
			sample([row("untimed", null), row("other", at, "IN_REVIEW")]),
			"30",
		),
	).toMatchObject({
		assessment: "insufficient",
		knownBlocked: 0,
		unknownBlocked: 1,
		overdueIds: [],
	});
	expect(
		taskReportWarning(
			{ ...sample([row("untimed", at)]), asOf: "not-a-time" },
			"30",
		),
	).toMatchObject({
		assessment: "insufficient",
		knownBlocked: 0,
		unknownBlocked: 1,
		overdueIds: [],
	});
});

it("counts only measured rows and exposes missing or capped data without extrapolating", () => {
	const partial = sample(
		[
			row("recent", "2026-12-08T09:45:00Z"),
			row("legacy", null),
			row("invalid-calendar", "2026-02-30T23:00:00Z"),
			row("future", "2026-12-08T10:01:00Z"),
		],
		6,
	);
	expect(taskReportWarning(partial, "30")).toMatchObject({
		assessment: "insufficient",
		knownBlocked: 1,
		unknownBlocked: 3,
		overdueIds: [],
		coverageLimited: true,
	});
	partial.exceptions.rows.push(row("measured", "2026-12-08T09:30:00Z"));
	expect(taskReportWarning(partial, "30")).toMatchObject({
		assessment: "reached",
		knownBlocked: 2,
		unknownBlocked: 3,
		overdueIds: ["measured"],
		coverageLimited: true,
	});
});

it("does not give negative clearance when one known row is below but scope or history is incomplete", () => {
	const recent = row("recent", "2026-12-08T09:45:00Z");
	const before = sample([recent]);
	const original = structuredClone(before);
	expect(taskReportWarning(before, "30")?.assessment).toBe("below-threshold");
	expect(taskReportWarning(sample([recent], 2), "30")?.assessment).toBe(
		"insufficient",
	);
	expect(taskReportWarning(sample([recent], 1, false), "30")?.assessment).toBe(
		"insufficient",
	);
	expect(
		taskReportWarning(sample([recent, row("unknown", null)]), "30")?.assessment,
	).toBe("insufficient");
	expect(before).toEqual(original);
});
