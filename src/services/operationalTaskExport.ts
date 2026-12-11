import {
	TASK_HISTORY_NOTE,
	TASK_HISTORY_TITLE,
	taskHistoricalCompletionRows,
} from "../shared/taskHistoricalCompletion";
import { TASK_STATUS_LABELS } from "../shared/labels";
import { stationTaskWarningLabels } from "../shared/taskReportThresholds";
import { taskWorkloadForecastNote, taskWorkloadForecastRows } from "../shared/taskWorkloadForecast";
import { type DocSpec, fileNameOf } from "./documents/model";
import type { TaskReportData } from "./operationalTaskReport";

export const taskExceptionLabels = {
	blocked: "معطّلة",
	overdue: "متأخرة",
	review: "تنتظر المراجعة",
};

const title = "تقرير تشغيل المهام حسب المحطة";
const definition =
	"الاستثناءات تعكس وقت تحديث التقرير. فترة القياس تخصّ مدد المهام المكتملة فقط. يبدأ زمن الدورة من بدء العمل، وتُعرض مدد انتظار التنفيذ والمراجعة والتعطل منفصلة.";
const count = new Intl.NumberFormat("ar");
const fractionalCount = new Intl.NumberFormat("ar", {
	maximumFractionDigits: 1,
});
export function formatTaskReportDate(value: string, zone: string) {
	return new Intl.DateTimeFormat("ar", {
		calendar: "gregory",
		timeZone: zone,
		dateStyle: "medium",
		timeStyle: "short",
	}).format(new Date(value));
}

export function formatTaskReportDuration(seconds: number | null) {
	if (seconds === null) return "غير متاح";
	return seconds === 0
		? "٠ ثانية"
		: seconds < 60
			? `${fractionalCount.format(seconds)} ثانية`
			: `${fractionalCount.format(seconds / 60)} دقيقة`;
}

type Cell = string | number;
interface ReportSection {
	heading: string;
	head: string[];
	rows: Cell[][];
	note?: string;
}

const queueAgeStages = ["TODO", "IN_REVIEW", "BLOCKED"] as const;

/** Queue age is renderable only when it belongs to the same authorized report snapshot. */
function visibleQueueAges({ report, queueAges }: TaskReportData) {
	return queueAges?.asOf === report.asOf ? queueAges : undefined;
}

function sections(
	data: TaskReportData,
	stationName: string,
	format: "csv" | "print",
): ReportSection[] {
	const { report, scope } = data;
	const ages = visibleQueueAges(data);
	const timing = report.completedTiming;
	const csv = format === "csv";
	const number = (value: number) => (csv ? value : count.format(value));
	const instant = (value: string | null) => {
		if (!value) return csv ? "" : "—";
		return csv || value.length === 10
			? value
			: formatTaskReportDate(value, report.timeZone);
	};
	const duration = (value: number | null) =>
		csv ? (value ?? "") : formatTaskReportDuration(value);
	const period = {
		heading: "نطاق التقرير",
		head: ["البيان", "القيمة"],
		rows: [
			["المحطة", stationName],
			[
				"المنطقة الزمنية",
				report.timeZone +
					(scope.timeZoneSource === "utc-fallback" ? " (توقيت احتياطي)" : ""),
			],
			[csv ? "آخر تحديث (UTC)" : "آخر تحديث", instant(report.asOf)],
			["من تاريخ", timing.from],
			["إلى تاريخ", timing.to],
			[
				"نطاق التغطية",
				report.sourceComplete
					? "المهام المخوّلة ذات المحطة المسجّلة"
					: "البيانات جزئية",
			],
			["عدد الاستثناءات المتاحة", number(report.exceptions.total)],
			["عدد الصفوف المصدّرة", number(report.exceptions.rows.length)],
			["عدد المهام ذات التوقيت الموثق", number(timing.sampleSize)],
		] satisfies Cell[][],
	};
	const stages = {
		heading: "المهام المفتوحة",
		head: ["الحالة", "العدد"],
		rows: Object.entries(report.openByStage).map(([status, value]) => [
			TASK_STATUS_LABELS[status],
			number(value),
		]),
	};
	const ageSection: ReportSection[] = ages
		? [
				{
					heading: csv
						? "العمر في الحالة الحالية (بالثواني)"
						: "العمر في الحالة الحالية",
					head: [
						"الحالة",
						"مدد موثّقة",
						"عدد المهام",
						"الوسيط",
						"المئين ٩٥",
						"مدة غير معروفة",
					],
					rows: queueAgeStages
						.filter((stage) => ages.byStage[stage].total > 0)
						.map((stage) => {
							const row = ages.byStage[stage];
							return [
								TASK_STATUS_LABELS[stage],
								number(row.known),
								number(row.total),
								duration(row.p50Seconds),
								duration(row.p95Seconds),
								number(row.unknown),
							];
						}),
					note: "من آخر دخول موثّق للحالة حتى وقت التقرير، وليس وقت العمل الفعلي. لا يعتمد على الفترة المختارة، والوسيط والمئين ٩٥ يحسبان المدد الموثّقة فقط.",
				},
			]
		: [];
	const exceptions = {
		heading: "الاستثناءات المعروضة",
		head: [
			"عنوان المهمة",
			"الحالة",
			"الاستثناءات",
			csv ? "في الحالة منذ (ISO)" : "في الحالة منذ",
			csv ? "الموعد (ISO)" : "الموعد",
			"سبب التعطّل",
		],
		rows: report.exceptions.rows.map((row) => [
			row.title,
			TASK_STATUS_LABELS[row.stage],
			row.flags.map((flag) => taskExceptionLabels[flag]).join("، "),
			instant(row.stageEnteredAt),
			instant(row.dueDate),
			row.blockedReason ?? (csv ? "" : "—"),
		]),
		note:
			report.exceptions.total > report.exceptions.rows.length
				? "التفاصيل تخصّ الصفوف المعروضة فقط؛ العدد الإجمالي قد يشمل صفوفًا إضافية."
				: report.exceptions.rows.length === 0
					? report.sourceComplete
						? "لا توجد استثناءات ضمن المهام المتاحة."
						: "لا توجد استثناءات في البيانات المتاحة حاليًا."
					: undefined,
	};
	const measurements = {
		heading: csv ? "مدد المهام المكتملة (بالثواني)" : "مدد المهام المكتملة",
		head: ["المدة", "الوسيط", "المئين ٩٥"],
		rows:
			timing.sampleSize === 0
				? []
				: (
						[
							["من بدء العمل إلى الإكمال", timing.elapsedSeconds],
							["وقت العمل الفعلي", timing.activeSeconds],
							["وقت انتظار التنفيذ", timing.waitingSeconds],
							["وقت المراجعة", timing.reviewSeconds],
							["وقت التعطل", timing.blockedSeconds],
						] as const
					).map(([name, value]) => [
						name,
						duration(value.p50),
						duration(value.p95),
					]),
		note:
			timing.sampleSize === 0
				? "لا توجد مدة موثقة تُحتسب لهذه الفترة."
				: undefined,
	};
	const history: ReportSection[] = report.historicalCompletion
		? [
				{
					heading: TASK_HISTORY_TITLE,
					head: ["البيان", "القيمة"],
					note: TASK_HISTORY_NOTE,
					rows: taskHistoricalCompletionRows(report.historicalCompletion).map(
						([label, value]) => [
							label,
							typeof value === "number" ? number(value) : value,
						],
					),
				},
			]
		: [];
	const warning = data.stationWarnings;
	const warningSection: ReportSection[] = warning ? [{
		heading: "حدود متابعة المحطة",
		head: ["البيان", "الحالة", "الحد المضبوط", "الدليل المتاح"],
		rows: [
			["تجاوز الموعد بالدقائق",
				stationTaskWarningLabels[warning.thresholdsValid ? warning.deadline.status : "insufficient"],
				warning.thresholds.overdueMinutes === undefined ? "" : number(warning.thresholds.overdueMinutes),
				warning.deadline.verifiedBreaches > 0
					? "مهام ثبت تجاوزها " + number(warning.deadline.verifiedBreaches)
					: "",
			],
			["عدد المهام المفتوحة",
				stationTaskWarningLabels[warning.thresholdsValid ? warning.capacity.status : "insufficient"],
				warning.thresholds.maxOpenTasks === undefined ? "" : number(warning.thresholds.maxOpenTasks),
				warning.capacity.openTasks === null ? "" : number(warning.capacity.openTasks),
			],
		],
		note: warning.deadline.unknownCutoffs > 0
			? "مهام بلا وقت موعد موثّق " + number(warning.deadline.unknownCutoffs) + "."
			: undefined,
	}] : [];
	const forecastSection: ReportSection[] = warning ? [{
		heading: "توقّع العبء القادم",
		head: ["البيان", "القيمة"],
		rows: [
			["الحالة", stationTaskWarningLabels[warning.forecast.status === "observed" ? "observed" : "insufficient"]],
			...taskWorkloadForecastRows(warning.forecast).map(([label, value]) => [label,
				typeof value === "number" ? number(value) : value] as Cell[]),
		],
		note: taskWorkloadForecastNote,
	}] : [];
	return [period, stages, ...history, ...warningSection, ...forecastSection, ...ageSection, exceptions, measurements];
}

/** Existing CSV writer quotes and adds BOM. Also neutralize formulas hidden behind spacing,
 * control/format characters or full-width compatibility characters, without touching numerics. */
function spreadsheetValue(value: Cell) {
	if (typeof value !== "string") return value;
	return /^[\p{White_Space}\p{Cc}\p{Cf}]*[=+\-@]/u.test(value.normalize("NFKC"))
		? "'" + value
		: value;
}

export function taskExportRows(
	data: TaskReportData,
	stationName: string,
): Cell[][] {
	return [
		[title],
		[definition],
		...sections(data, stationName, "csv").flatMap((section) => [
			[],
			[section.heading],
			section.head,
			...section.rows,
			...(section.note ? [[section.note]] : []),
		]),
	].map((row) => row.map(spreadsheetValue));
}

export function taskExportDocument(
	data: TaskReportData,
	stationName: string,
): DocSpec {
	return {
		title,
		subtitle: definition,
		fileName: fileNameOf(
			"تشغيل المهام",
			stationName,
			data.report.completedTiming.from,
			data.report.completedTiming.to,
		),
		blocks: sections(data, stationName, "print").flatMap(
			(section): DocSpec["blocks"] => [
				{ t: "heading", text: section.heading },
				...(section.rows.length
					? [
							{
								t: "table" as const,
								head: section.head,
								rows: section.rows.map((row) => ({ cells: row.map(String) })),
							},
						]
					: []),
				...(section.note
					? [{ t: "paragraph" as const, text: section.note }]
					: []),
			],
		),
	};
}

/** A new as-of receipt is expected; any data or reporting scope change requires a new view. */
export function sameTaskExportScope(
	a: TaskReportData,
	b: TaskReportData,
): boolean {
	function snapshot({
		scope,
		report: { asOf: _asOf, ...values },
		stationWarnings,
	}: TaskReportData) {
		const warnings = stationWarnings && {
			thresholds: stationWarnings.thresholds,
			thresholdsValid: stationWarnings.thresholdsValid,
			deadline: stationWarnings.deadline,
			capacity: stationWarnings.capacity,
			forecast: stationWarnings.forecast,
		};
		return JSON.stringify({ scope, report: values, warnings });
	}
	if (snapshot(a) !== snapshot(b)) return false;
	const oldAges = visibleQueueAges(a);
	const freshAges = visibleQueueAges(b);
	if (!oldAges || !freshAges) return !oldAges && !freshAges;
	const elapsed =
		(Date.parse(freshAges.asOf) - Date.parse(oldAges.asOf)) / 1_000;
	if (
		!Number.isFinite(elapsed) ||
		JSON.stringify(oldAges.definition) !== JSON.stringify(freshAges.definition)
	)
		return false;
	// The server floors sample ages before computing quantiles. All unchanged ages
	// increase by the recheck interval, with at most a fractional-second quantization
	// difference. A new minute is not a new task; export the reviewed snapshot only.
	const sameQuantile = (before: number | null, after: number | null) =>
		before === null || after === null
			? before === after
			: Math.abs(after - before - elapsed) < 1;
	return queueAgeStages.every((stage) => {
		const before = oldAges.byStage[stage];
		const after = freshAges.byStage[stage];
		return (
			before.label === after.label &&
			before.total === after.total &&
			before.known === after.known &&
			before.unknown === after.unknown &&
			sameQuantile(before.p50Seconds, after.p50Seconds) &&
			sameQuantile(before.p95Seconds, after.p95Seconds)
		);
	});
}
