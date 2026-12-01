import { expect, it } from "vitest";
import {
	nextTaskOccurrence,
	taskScheduleError,
	taskDependencyError,
} from "../../src/shared/taskScheduling";
import type { EditorialTask } from "../../src/types";
const task = (id: string, more: Partial<EditorialTask> = {}) =>
	({
		id,
		title: id,
		status: "TODO",
		priority: "NORMAL",
		...more,
	}) as EditorialTask;

it("advances recurring dates with bounded month ends and an inclusive end date", () => {
	expect(
		nextTaskOccurrence("2028-01-31T09:00:00Z", { frequency: "MONTHLY" }),
	).toBe("2028-02-29T09:00:00.000Z");
	expect(
		nextTaskOccurrence(
			"2028-02-29T09:00:00Z",
			{ frequency: "MONTHLY" },
			"UTC",
			"2028-01-31T09:00:00Z",
		),
	).toBe("2028-03-31T09:00:00.000Z");
	expect(
		nextTaskOccurrence("2026-11-26T09:00:00Z", { frequency: "WEEKDAYS" }),
	).toBe("2026-11-29T09:00:00.000Z");
	expect(
		nextTaskOccurrence("2026-11-29T09:00:00Z", {
			frequency: "DAILY",
			until: "2026-11-29",
		}),
	).toBeNull();
});

it("rejects malformed scheduling and dependency cycles but waits for real completion", () => {
	expect(
		taskScheduleError(task("a", { recurrence: { frequency: "DAILY" } })),
	).toBeTruthy();
	expect(
		taskScheduleError(task("a", { dependsOnTaskIds: ["a"] })),
	).toBeTruthy();
	expect(
		taskDependencyError(
			task("a", { dependsOnTaskIds: ["b"] }),
			[task("b", { dependsOnTaskIds: ["a"] })],
			false,
		),
	).toContain("دائرة");
	expect(
		taskDependencyError(
			task("a", { dependsOnTaskIds: ["b"] }),
			[task("b")],
			true,
		),
	).toContain("أكمل");
	expect(
		taskDependencyError(
			task("a", { dependsOnTaskIds: ["b"] }),
			[task("b", { status: "COMPLETED" })],
			true,
		),
	).toBeNull();
});

it("preserves station wall time through a daylight saving transition", () => {
	expect(
		nextTaskOccurrence(
			"2026-03-28T08:00:00Z",
			{ frequency: "DAILY" },
			"Europe/Berlin",
		),
	).toBe("2026-03-29T07:00:00.000Z");
});
