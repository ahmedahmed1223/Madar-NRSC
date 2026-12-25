import { describe, expect, it } from "vitest";
import { summarizeOperationalWork } from "../../src/shared/operationalReports";
import { summarizeOperationalTasks } from "../../src/shared/operationalTaskMetrics";
import {
	qualityTaskMetrics,
	qualityOperationalMetrics,
	qualityWorkLogMetrics,
	qualityNewsMetrics,
} from "../../src/shared/qualityReports";
import { workLogReport } from "../../src/shared/workLogReport";
const options = {
	asOf: "2026-12-25T10:00:00Z",
	timeZone: "UTC",
	from: "2026-12-01",
	to: "2026-12-25",
	complete: true,
};
describe("quality reports disclose denominator, scope and missing evidence", () => {
	it("never turns a bounded exception queue into an exact overdue count", () => {
		const tasks = Array.from({ length: 51 }, (_, i) => ({
			id: `task-${i}`,
			title: "QA",
			status: "BLOCKED" as const,
			dueDate: "2026-12-01",
			blockedReason: "test",
		}));
		const report = qualityTaskMetrics(
			summarizeOperationalTasks(tasks, options),
		);
		expect(report.metrics.find((m) => m.id === "overdue")).toMatchObject({
			value: 50,
			lowerBound: true,
		});
		expect(report.metrics.find((m) => m.id === "blocked")?.value).toBe(51);
		expect(report.metrics.find((m) => m.id === "reviewP50")?.value).toBeNull();
	});
	it("reports true zeros and missing on-time evidence separately; reports exact measured denominator", () => {
		const empty = qualityOperationalMetrics(summarizeOperationalWork([]));
		expect(empty.metrics.find((m) => m.id === "onTime")?.value).toBeNull();
		expect(empty.metrics.find((m) => m.id === "blocked")?.value).toBe(0);
		const base = {
			category: "task:x",
			departmentId: "d",
			status: "COMPLETED",
			start: "2026-12-01T10:00:00Z",
			end: "2026-12-01T11:00:00Z",
		};
		const report = qualityOperationalMetrics(
			summarizeOperationalWork([
				{ ...base, id: "1", due: "2026-12-01T12:00:00Z" },
				{ ...base, id: "2", due: "2026-12-01T10:30:00Z" },
				{ ...base, id: "3" },
			]),
		);
		expect(report.metrics.find((m) => m.id === "onTime")).toMatchObject({
			value: 50,
			numerator: 1,
			denominator: 2,
		});
		expect(report.metrics.find((m) => m.id === "completed")?.value).toBe(3);
	});
	it("does not equate current returned records with first-pass approval or calculate a quality score", () => {
		const report = qualityWorkLogMetrics(workLogReport([], {}).totals);
		expect(report.metrics.find((m) => m.id === "returned")?.value).toBe(0);
		expect(report.metrics.some((m) => m.id === "firstPass")).toBe(false);
		const news = qualityNewsMetrics({
			totals: { total: 1, published: 0, approved: 0, review: 1, drafts: 0 },
			byCategory: {},
			byStation: {},
			categoryTotal: 1,
			avgApprovalMinutes: null,
		});
		expect(news.metrics.find((m) => m.id === "review")?.value).toBe(1);
		expect(
			news.metrics.find((m) => m.id === "approvalMinutes")?.value,
		).toBeNull();
	});
});
