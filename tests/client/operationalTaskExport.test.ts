import { describe, expect, it } from "vitest";
import { taskQueueAges } from "../../src/server/taskQueueAgeMetrics";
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
			blockedSeconds: { p50: null, p95: null },
			reviewSeconds: { p50: null, p95: null },
		},
	},
};

const ageTasks = [
	{
		id: "sensitive-not-exported-task",
		status: "BLOCKED" as const,
		statusHistory: [
			{
				status: "BLOCKED" as const,
				at: "2026-12-08T06:58:00Z",
				byId: "sensitive-person",
			},
		],
	},
	{ id: "missing-timestamp", status: "IN_REVIEW" as const },
];
const withQueueAges = (asOf = report.report.asOf) => ({
	...report,
	report: { ...report.report, asOf },
	queueAges: taskQueueAges(ageTasks, asOf),
});

describe("exact-scope task report export", () => {
	it("exports work, waiting, review and blocked intervals as separate rows", () => {
		const data = structuredClone(report);
		data.report.completedTiming.sampleSize = 1;
		data.report.completedTiming.elapsedSeconds = { p50: 660, p95: 660 };
		data.report.completedTiming.activeSeconds = { p50: 120, p95: 120 };
		data.report.completedTiming.waitingSeconds = { p50: 0, p95: 0 };
		data.report.completedTiming.reviewSeconds = { p50: 240, p95: 240 };
		data.report.completedTiming.blockedSeconds = { p50: 300, p95: 300 };
		const output = toCsv(taskExportRows(data, "غزة"));
		for (const label of ["وقت العمل الفعلي", "وقت انتظار التنفيذ", "وقت المراجعة", "وقت التعطل"])
			expect(output).toContain(label);
	});

	it("keeps the same historical denominator and refuses stale exports when aggregate eligibility changes", () => {
		const data: TaskReportData = {
			...report,
			report: {
				...report.report,
				sourceComplete: true,
				historicalCompletion: {
					kind: "observed",
					unit: "verified-completions-per-observed-calendar-day",
					from: "2026-12-01",
					to: "2026-12-07",
					calendarDays: 7,
					observedDays: 3,
					daysWithoutVerifiedCompletions: 4,
					verifiedCompletions: 10,
					rate: 3.3,
				},
			},
		};
		const csv = toCsv(taskExportRows(data, "غزة"));
		const print = renderHtml(taskExportDocument(data, "غزة"));
		expect(csv).toContain('"الأيام ذات إتمام موثّق (المقام)","3"');
		expect(csv).toContain('"الأيام بلا إتمام موثّق (لا تدخل في المتوسط)","4"');
		expect(csv).toContain('"متوسط الإتمامات في يوم ذي إتمام موثّق","3.3"');
		expect(print).toContain("لا يقيس الطاقة الاستيعابية");
		expect(print).toContain("متوسط الإتمامات في يوم ذي إتمام موثّق");
		expect(
			sameTaskExportScope(data, {
				...data,
				report: {
					...data.report,
					historicalCompletion: {
						kind: "unknown",
						reason: "aggregate-scope-required",
					},
				},
			}),
		).toBe(false);
	});

	it("includes the visible queue ages in production CSV and print HTML without identifiers", () => {
		const data = withQueueAges();
		const csv = toCsv(taskExportRows(data, "غزة"));
		const html = renderHtml(taskExportDocument(data, "غزة"));
		expect(csv).toContain("العمر في الحالة الحالية (بالثواني)");
		expect(csv).toContain('"متوقفة","1","1","120","120","0"');
		expect(csv).toContain('"قيد المراجعة","0","1","","","1"');
		expect(html).toContain("العمر في الحالة الحالية");
		expect(html).toMatch(/[2٢] دقيقة/);
		expect(html).toContain("غير متاح");
		expect(csv + html).not.toMatch(/sensitive|missing-timestamp/);
		expect(
			toCsv(
				taskExportRows(
					{
						...data,
						queueAges: { ...data.queueAges, asOf: "2026-12-08T06:59:00Z" },
					},
					"غزة",
				),
			),
		).not.toContain("العمر في الحالة الحالية");
	});

	it("allows only the natural age tick on recheck and rejects removed or changed authorized values", () => {
		const old = withQueueAges();
		const fresh = withQueueAges("2026-12-08T07:01:00.750Z");
		expect(sameTaskExportScope(old, fresh)).toBe(true);
		expect(sameTaskExportScope(old, { ...fresh, queueAges: undefined })).toBe(
			false,
		);
		expect(
			sameTaskExportScope(old, {
				...fresh,
				queueAges: taskQueueAges(ageTasks.slice(0, 1), fresh.report.asOf),
			}),
		).toBe(false);
		fresh.queueAges.byStage.BLOCKED.p95Seconds! += 20;
		expect(sameTaskExportScope(old, fresh)).toBe(false);
	});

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
		const overdue = {
			...data.report.exceptions.rows[0],
			flags: ["overdue" as const],
		};
		data.report.exceptions.rows = [
			{ ...overdue, title: "مهمة أولى", stage: "TODO" },
			{ ...overdue, title: "مهمة ثانية", stage: "IN_PROGRESS" },
		];
		const csv = toCsv(taskExportRows(data, "غزة"));
		const html = renderHtml(taskExportDocument(data, "غزة"));
		expect(csv).toContain('"مهمة أولى","مطلوبة","متأخرة"');
		expect(csv).toContain('"مهمة ثانية","قيد التنفيذ","متأخرة"');
		expect(html).toMatch(/مهمة أولى<\/td><td[^>]*>مطلوبة<\/td><td[^>]*>متأخرة/);
		expect(html).toMatch(
			/مهمة ثانية<\/td><td[^>]*>قيد التنفيذ<\/td><td[^>]*>متأخرة/,
		);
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

it("exports station warning evidence and withholds stale snapshots when a threshold or warning changes", () => {
	const stationWarnings = {
		thresholds: { overdueMinutes: 30, maxOpenTasks: 6 },
		thresholdsValid: true,
		version: 4,
		canEdit: true,
		deadline: { status: "breached", verifiedBreaches: 2, unknownCutoffs: 1 },
		capacity: { status: "insufficient", openTasks: null },
		forecast: {
			status: "insufficient", reason: "insufficient-sample",
			minimumSample: { incomingTasks: 20, completedTasks: 20, activeDays: 4 },
			sample: { incomingTasks: 12, completedTasks: 10, incomingDays: 4, completionDays: 3 },
		},
	} satisfies NonNullable<TaskReportData["stationWarnings"]>;
	const data = { ...report, stationWarnings };
	const csv = toCsv(taskExportRows(data, "غزة"));
	expect(csv).toContain('"تجاوز الموعد بالدقائق","تجاوز الحد","30","مهام ثبت تجاوزها 2"');
	expect(csv).toContain('"عدد المهام المفتوحة","بيانات غير كافية","6",""');
	expect(csv).toContain('"الحالة","بيانات غير كافية"');
	expect(csv).toContain('"حد العينة المعتمد للمحطة","وارد 20، إتمام 20، أيام نشاط 4"');
	expect(csv).toContain('"الوارد المتوفر / المطلوب","12 / 20"');
	expect(csv).toContain('"أيام النشاط المتاحة / المطلوبة","3 / 4"');
	expect(csv).toContain('"أيام ورود موثقة ضمن العينة","4"');
	expect(csv).toContain('"أيام إتمام موثقة ضمن العينة","3"');
	const invalid = { ...data, stationWarnings: { ...stationWarnings, thresholdsValid: false,
		forecast: { ...stationWarnings.forecast, reason: "invalid-thresholds" as const } } };
	expect(toCsv(taskExportRows(invalid, "غزة"))).not.toContain("حد العينة المعتمد للمحطة");
	expect(renderHtml(taskExportDocument(invalid, "غزة"))).toContain("تعذّر التحقق من حدود المحطة المحفوظة");
	expect(csv).toContain('"سبب نقص البيانات","العينة المرصودة أقل من الحد المعتمد لهذه المحطة."');
	expect(renderHtml(taskExportDocument(data, "غزة"))).toContain("حدود متابعة المحطة");
	const observed = {
		status: "observed" as const,
		window: { from: "2026-11-30", to: "2026-12-27" },
		horizonDays: 7 as const,
		currentOpenTasks: 12,
		minimumSample: { incomingTasks: 20, completedTasks: 20, activeDays: 4 },
		sample: { incomingTasks: 24, completedTasks: 20, incomingDays: 14, completionDays: 12 },
		weekly: { incoming: [5, 6, 7, 6], completed: [4, 5, 6, 5] },
		projectedOpenTasks: { minimum: 11, maximum: 15 },
	};
	const observedData = { ...data, stationWarnings: { ...stationWarnings, forecast: observed } };
	const observedCsv = toCsv(taskExportRows(observedData, "غزة"));
	expect(observedCsv).toContain('"العبء المتوقع بعد ٧ أيام","11 – 15 مهمة"');
	expect(observedCsv).toContain('"الوارد المرصود أسبوعيًا","5، 6، 7، 6"');
	expect(renderHtml(taskExportDocument(observedData, "غزة"))).toContain("11 – 15 مهمة");
	expect(sameTaskExportScope(data, { ...data, stationWarnings: { ...stationWarnings, version: 5 } })).toBe(true);
	expect(sameTaskExportScope(data, {
		...data, stationWarnings: { ...stationWarnings, thresholds: { ...stationWarnings.thresholds, maxOpenTasks: 7 } },
	})).toBe(false);
	expect(sameTaskExportScope(data, {
		...data, stationWarnings: { ...stationWarnings, deadline: { ...stationWarnings.deadline, verifiedBreaches: 3 } },
	})).toBe(false);
	expect(sameTaskExportScope(data, {
		...data, stationWarnings: { ...stationWarnings, forecast: { ...stationWarnings.forecast, reason: "incomplete-source" } },
	})).toBe(false);
	expect(sameTaskExportScope(data, observedData)).toBe(false);
});
