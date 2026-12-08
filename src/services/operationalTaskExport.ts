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
): ReportSection[] {
	const timing = report.completedTiming;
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
			["آخر تحديث (UTC)", report.asOf],
			["من تاريخ", timing.from],
			["إلى تاريخ", timing.to],
			[
				"نطاق التغطية",
				report.sourceComplete
					? "المهام المخوّلة ذات المحطة المسجّلة"
					: "البيانات جزئية",
			],
			["عدد الاستثناءات المتاحة", report.exceptions.total],
			["عدد الصفوف المصدّرة", report.exceptions.rows.length],
			["عدد المهام ذات التوقيت الموثق", timing.sampleSize],
		] satisfies Cell[][],
	};
	const stages = {
		heading: "المهام المفتوحة",
		head: ["الحالة", "العدد"],
		rows: Object.entries(report.openByStage).map(([status, count]) => [
			TASK_STATUS_LABELS[status],
			count,
		]),
	};
	const exceptions = {
		heading: "الاستثناءات المعروضة",
		head: ["عنوان المهمة", "الحالة", "الاستثناءات", "الموعد", "سبب التعطل"],
		rows: report.exceptions.rows.map((row) => [
			row.title,
			TASK_STATUS_LABELS[row.stage],
			row.flags.map((flag) => taskExceptionLabels[flag]).join("، "),
			row.dueDate ?? "",
			row.blockedReason ?? "",
		]),
		note:
			report.exceptions.total > report.exceptions.rows.length
				? "التفاصيل تخصّ الصفوف المعروضة فقط؛ العدد الإجمالي قد يشمل صفوفًا إضافية."
				: undefined,
	};
	const measurements = {
		heading: "مدد المهام المكتملة (بالثواني)",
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
					).map(([name, value]) => [name, value.p50 ?? "", value.p95 ?? ""]),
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
		...sections(data, stationName).flatMap((section) => [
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
		blocks: sections(data, stationName).flatMap(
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
