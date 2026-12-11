import { describe, expect, it } from "vitest";
import {
	taskWorkloadForecast,
	taskWorkloadForecastRows,
} from "../../src/shared/taskWorkloadForecast";

const period = { from: "2026-11-30", to: "2026-12-27" };
const asOf = "2026-12-31T10:00:00.000Z";

function task(id: string, createdAt: string, completedAt?: string) {
	const statusHistory = [
		{ status: "TODO", at: createdAt, byId: "manager-1" },
		...(completedAt
			? [
					{ status: "IN_PROGRESS", at: createdAt, byId: "editor-1" },
					{ status: "COMPLETED", at: completedAt, byId: "editor-1" },
				]
			: []),
	];
	return {
		id,
		createdAt,
		status: completedAt ? "COMPLETED" : "TODO",
		statusHistory,
	};
}

function sufficientTasks() {
	const tasks = [];
	for (let week = 0; week < 4; week++) {
		for (let day = 0; day < 4; day++) {
			const date = new Date(Date.UTC(2026, 10, 30 + week * 7 + day));
			const createdAt = date.toISOString();
			const completedAt = new Date(date.getTime() + 3_600_000).toISOString();
			for (let copy = 0; copy < (day === 0 ? 2 : 1); copy++) {
				tasks.push(task(`done-${week}-${day}-${copy}`, createdAt, completedAt));
			}
		}
	}
	tasks.push(task("open-current", "2026-12-29T08:00:00.000Z"));
	tasks.push(task("open-older", "2026-11-01T08:00:00.000Z"));
	return tasks;
}

describe("taskWorkloadForecast", () => {
	it("requires a complete aggregate scope and registered station time zone", () => {
		expect(taskWorkloadForecast(sufficientTasks(), {
			...period, asOf, timeZone: "Asia/Gaza", registeredTimeZone: true, aggregateAllowed: false, sourceComplete: true,
		})).toMatchObject({ status: "insufficient", reason: "aggregate-scope-required" });
		expect(taskWorkloadForecast(sufficientTasks(), {
			...period, asOf, timeZone: "UTC", registeredTimeZone: false, aggregateAllowed: true, sourceComplete: true,
		})).toMatchObject({ status: "insufficient", reason: "registered-time-zone-required" });
	});

	it("uses four completed local weeks and verified task events, with no person identifiers", () => {
		const result = taskWorkloadForecast(sufficientTasks(), {
			...period, asOf, timeZone: "Asia/Gaza", registeredTimeZone: true, aggregateAllowed: true, sourceComplete: true,
		});
		expect(result).toMatchObject({
			status: "observed",
			window: period,
			horizonDays: 7,
			currentOpenTasks: 2,
			minimumSample: { incomingTasks: 20, completedTasks: 20, activeDays: 4 },
			sample: { incomingTasks: 20, completedTasks: 20, incomingDays: 16, completionDays: 16 },
			weekly: { incoming: [5, 5, 5, 5], completed: [5, 5, 5, 5] },
			projectedOpenTasks: { minimum: 2, maximum: 2 },
		});
		expect(JSON.stringify(result)).not.toMatch(/editor-1|manager-1|done-/);
		expect(taskWorkloadForecastRows(result).map(row => row[0])).toContain("العبء المتوقع بعد ٧ أيام");
	});

	it("accepts sample limits saved for this station instead of applying the defaults", () => {
		const smallerSample = sufficientTasks().slice(0, 12);
		expect(taskWorkloadForecast(smallerSample, {
			...period, asOf, timeZone: "Asia/Gaza", registeredTimeZone: true, aggregateAllowed: true, sourceComplete: true,
		})).toMatchObject({ status: "insufficient", reason: "insufficient-sample" });
		expect(taskWorkloadForecast(smallerSample, {
			...period, asOf, timeZone: "Asia/Gaza", registeredTimeZone: true, aggregateAllowed: true, sourceComplete: true,
			sampleThresholds: { incomingTasks: 10, completedTasks: 10, activeDays: 3 },
		})).toMatchObject({
			status: "observed",
			minimumSample: { incomingTasks: 10, completedTasks: 10, activeDays: 3 },
		});
	});

	it("returns insufficient for a partial source, unsupported window, or undersized sample", () => {
		expect(taskWorkloadForecast(sufficientTasks(), {
			...period, asOf, timeZone: "Asia/Gaza", registeredTimeZone: true, aggregateAllowed: true, sourceComplete: false,
		})).toMatchObject({ status: "insufficient", reason: "incomplete-source" });
		expect(taskWorkloadForecast(sufficientTasks(), {
			from: "2026-12-01", to: "2026-12-27", asOf, timeZone: "Asia/Gaza", registeredTimeZone: true, aggregateAllowed: true, sourceComplete: true,
		})).toMatchObject({ status: "insufficient", reason: "closed-four-week-window-required" });
		expect(taskWorkloadForecast(sufficientTasks().slice(0, 7), {
			...period, asOf, timeZone: "Asia/Gaza", registeredTimeZone: true, aggregateAllowed: true, sourceComplete: true,
		})).toMatchObject({ status: "insufficient", reason: "insufficient-sample" });
	});

	it("does not turn malformed or future-dated workflow events into capacity evidence", () => {
		const malformed = sufficientTasks();
		malformed[0] = { ...malformed[0], statusHistory: [{ status: "COMPLETED", at: "2026-12-31T12:00:00Z", byId: "x" }] };
		expect(taskWorkloadForecast(malformed, {
			...period, asOf, timeZone: "Asia/Gaza", registeredTimeZone: true, aggregateAllowed: true, sourceComplete: true,
		})).toMatchObject({ status: "insufficient", reason: "incomplete-source" });
	});
});
