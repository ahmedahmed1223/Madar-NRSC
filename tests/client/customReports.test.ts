import { describe, expect, it } from "vitest";
import {
	customReportDraft,
	parseCustomReportDraft,
	projectNewsReport,
	projectTaskReport,
	projectOperationsReport,
	reportCsvRows,
} from "../../src/shared/customReports";
import type { NewsReport } from "../../src/shared/newsReport";
import type { TaskReportData } from "../../src/services/operationalTaskReport";

const news: NewsReport = {
	totals: { total: 7, published: 3, approved: 0, review: 1, drafts: 2 },
	byStation: {
		gaza: { total: 4, published: 1, approved: 0, review: 1, drafts: 2 },
		beirut: { total: 3, published: 2, approved: 0, review: 0, drafts: 0 },
	},
	byCategory: { world: 3, local: 2 },
	categoryTotal: 7,
	avgApprovalMinutes: null,
};

describe("custom report projections", () => {
	it("uses only returned station rows, preserves zero, and labels unclassified and other states", () => {
		const station = projectNewsReport(
			"news-station",
			news,
			{ gaza: "غزة", beirut: "بيروت", x: "unreturned" },
			{},
		);
		expect(station.rows.map((r) => r.label)).toEqual(["غزة", "بيروت"]);
		expect(station.rows[0].values.approved).toBe(0);
		expect(
			projectNewsReport(
				"news-category",
				news,
				{},
				{ world: "عالمي", local: "محلي" },
			).rows.at(-1)?.values.count,
		).toBe(2);
		expect(
			projectNewsReport("news-stage", news, {}, {}).rows.at(-1)?.values.count,
		).toBe(1);
		const draft = customReportDraft("news-station", "2026-12-25");
		draft.metrics = ["published"];
		const csv = reportCsvRows(draft, station, ["نطاق", "غزة"]);
		expect(csv.at(-2)).toEqual(["غزة", 1]);
		expect(csv.at(-1)).toEqual(["بيروت", 2]);
	});
	it("does not invent measured duration, including legitimate zero", () => {
		const report = {
			openByStage: { TODO: 1, IN_PROGRESS: 0, IN_REVIEW: 0, BLOCKED: 0 },
			sourceComplete: true,
			completedTiming: {
				sampleSize: 1,
				elapsedSeconds: { p50: 0, p95: 60 },
				activeSeconds: { p50: null, p95: null },
				waitingSeconds: { p50: null, p95: null },
				reviewSeconds: { p50: null, p95: null },
				blockedSeconds: { p50: null, p95: null },
			},
		} as unknown as TaskReportData["report"];
		const data = projectTaskReport("task-duration", report);
		expect(data.rows[0].values).toEqual({ p50: 0, p95: 1 });
		expect(data.rows[1].values).toEqual({ p50: null, p95: null });
		expect(projectTaskReport("task-open", report).rows[0].values.count).toBe(1);
	});
	it("validates bounded dates, schema, metrics and charts in persisted templates", () => {
		const draft = customReportDraft("news-station", "2026-12-25");
		expect(parseCustomReportDraft(draft)).toEqual(draft);
		expect(parseCustomReportDraft({ ...draft, from: "2020-01-01" })).toBeNull();
		expect(
			parseCustomReportDraft({ ...draft, metrics: ["untrusted"] }),
		).toBeNull();
		expect(
			parseCustomReportDraft({ ...draft, chart: "distribution" }),
		).toBeNull();
		expect(
			parseCustomReportDraft({ ...draft, station: "x".repeat(220) }),
		).toBeNull();
		expect(
			parseCustomReportDraft({ ...draft, template: "unknown" }),
		).toBeNull();
	});
	it("keeps the mixed work count and category breakdown distinct from incomplete timing data", () => {
		const summary = {
			total: 4,
			completed: 1,
			meanMinutes: null,
			timedCount: 0,
			deadlineCount: 0,
			onTimeRate: null,
			blockedReasons: [{ name: "انتظار ملف", count: 2 }],
			categories: [{ name: "task:review", count: 4 }],
		};
		expect(
			projectOperationsReport("operations-status", summary, {}).rows.map(
				(r) => r.values.count,
			),
		).toEqual([1, 3]);
		expect(
			projectOperationsReport("operations-blocked", summary, {}).rows[0].values
				.count,
		).toBe(2);
	});
});
