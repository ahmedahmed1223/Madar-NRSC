import { TASK_STATUS_LABELS } from "../shared/labels";
import { type DocSpec, fileNameOf } from "./documents/model";
import type { TaskReportData } from "./operationalTaskReport";

export const taskExceptionLabels = {
	blocked: "معطّلة",
	overdue: "متأخرة",
	review: "تنتظر المراجعة",
};

const title = "تقرير تشغيل المهام حسب المحطة";
const definition =
	"الاستثناءات تعكس وقت تحديث التقرير. فترة القياس تخصّ مدد المهام المكتملة فقط. لا يشمل وقت خارج التنفيذ ما قبل بدء العمل.";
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

function sections(
	{ report, scope }: TaskReportData,
	stationName: string,
	format: "csv" | "print",
): ReportSection[] {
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
							["وقت خارج التنفيذ", timing.waitingSeconds],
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
	return [period, stages, exceptions, measurements];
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
	}: TaskReportData) {
		return JSON.stringify({ scope, report: values });
	}
	return snapshot(a) === snapshot(b);
}
