import { describe, expect, it } from "vitest";
import { toCsv } from "../../src/services/csvExport";
import { renderHtml } from "../../src/services/documents/renderHtml";
import {
	sameTaskExportScope,
	taskExportDocument,
	taskExportRows,
} from "../../src/services/operationalTaskExport";
import type { TaskReportData } from "../../src/services/operationalTaskReport";

const report: TaskReportData = {
	scope: {
		stationId: "gaza",
		attribution: "explicit-task-station-only",
		timeZoneSource: "system",
	},
	report: {
		unit: "tasks",
		asOf: "2026-12-08T07:00:00Z",
		timeZone: "Asia/Gaza",
		stationDay: "2026-12-08",
		sourceComplete: false,
		openByStage: { TODO: 0, IN_PROGRESS: 0, IN_REVIEW: 1, BLOCKED: 1 },
		exceptions: {
			total: 4,
			rows: [
				{
					taskId: "a",
					path: "/tasks/a",
					title: ' ‏＝قيمة("عنوان")',
					flags: ["blocked", "overdue"],
					blockedReason:
						'\t@سبب, "اقتباس"\nسطر ثانٍ<script>يجب ألا يتحول إلى عنصر</script>',
					dueDate: "2026-12-07",
					stageEnteredAt: null,
					stage: "BLOCKED",
				},
			],
		},
		completedTiming: {
			from: "2026-12-01",
			to: "2026-12-07",
			sampleSize: 0,
			elapsedSeconds: { p50: null, p95: null },
			activeSeconds: { p50: null, p95: null },
			waitingSeconds: { p50: null, p95: null },
		},
	},
};

describe("exact-scope task report export", () => {
	it("quotes Arabic CSV cells, neutralizes formula-like fields and preserves scope and coverage", () => {
		const output = toCsv(taskExportRows(report, "غزة"));
		expect(output.charCodeAt(0)).toBe(0xfeff);
		expect(output).toContain('"\' ‏＝قيمة(""عنوان"")"');
		expect(output).toContain('"\'\t@سبب, ""اقتباس""\nسطر ثانٍ');
		for (const fragment of [
			"غزة",
			"Asia/Gaza",
			"2026-12-01",
			"2026-12-07",
			"البيانات جزئية",
			'عدد الاستثناءات المتاحة","4',
			'عدد الصفوف المصدّرة","1',
			"لا توجد مدة موثقة",
		])
			expect(output).toContain(fragment);
		expect(output).not.toContain("/tasks/a");
	});

	it("escapes source HTML and prints the same coverage without rewriting missing timing as zero", () => {
		const output = renderHtml(taskExportDocument(report, "غزة"));
		expect(output).toContain('dir="rtl"');
		expect(output).toContain("البيانات جزئية");
		expect(output).toContain("لا توجد مدة موثقة");
		expect(output).toContain("&lt;script&gt;");
		expect(output).not.toContain("<script>");
		expect(output).not.toContain("/tasks/a");
	});

	it("keeps distinct Arabic row states when the exception badge is the same", () => {
		const data = structuredClone(report);
		const overdue = { ...data.report.exceptions.rows[0], flags: ["overdue" as const] };
		data.report.exceptions.rows = [
			{ ...overdue, title: "مهمة أولى", stage: "TODO" },
			{ ...overdue, title: "مهمة ثانية", stage: "IN_PROGRESS" },
		];
		const csv = toCsv(taskExportRows(data, "غزة"));
		const html = renderHtml(taskExportDocument(data, "غزة"));
		expect(csv).toContain('"مهمة أولى","مطلوبة","متأخرة"');
		expect(csv).toContain('"مهمة ثانية","قيد التنفيذ","متأخرة"');
		expect(html).toMatch(/مهمة أولى<\/td><td[^>]*>مطلوبة<\/td><td[^>]*>متأخرة/);
		expect(html).toMatch(/مهمة ثانية<\/td><td[^>]*>قيد التنفيذ<\/td><td[^>]*>متأخرة/);
		expect(csv).not.toContain("IN_PROGRESS");
	});

	it("authorizes only the still-equal projection, ignoring the clock tick but never scope or changed rows", () => {
		const fresh = structuredClone(report);
		fresh.report.asOf = "2026-12-08T07:01:00Z";
		expect(sameTaskExportScope(report, fresh)).toBe(true);
		fresh.report.exceptions.rows = [];
		expect(sameTaskExportScope(report, fresh)).toBe(false);
		expect(
			sameTaskExportScope(report, {
				...report,
				scope: { ...report.scope, stationId: "beirut" },
			}),
		).toBe(false);
	});
});
