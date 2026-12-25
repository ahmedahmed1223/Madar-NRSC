import type { NewsReport } from "./newsReport";
import type { summarizeOperationalWork } from "./operationalReports";
import type { summarizeOperationalTasks } from "./operationalTaskMetrics";
import type { workLogReportTotals } from "./workLogReport";

export type QualityMetric = {
	id: string;
	label: string;
	value: number | null;
	unit: string;
	note: string;
	lowerBound?: boolean;
	numerator?: number;
	denominator?: number;
};
export type QualityProjection = {
	metrics: QualityMetric[];
	breakdown?: { id: string; label: string; value: number }[];
	note: string;
};
const measure = (
	id: string,
	label: string,
	value: unknown,
	unit: string,
	note: string,
): QualityMetric => ({
	id,
	label,
	value:
		typeof value === "number" && Number.isFinite(value) && value >= 0
			? value
			: null,
	unit,
	note,
});
const minutes = (seconds: number | null | undefined) =>
	typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0
		? seconds / 60
		: null;
export function qualityTaskMetrics(
	report: ReturnType<typeof summarizeOperationalTasks>,
): QualityProjection {
	const queue = report.exceptions;
	const overdue = queue.rows.filter((r) => r.flags.includes("overdue")).length;
	const truncated = queue.total > queue.rows.length;
	const metrics = [
		measure(
			"exceptions",
			"مهام تحتاج متابعة",
			queue.total,
			"مهمة",
			"تشمل أي حالة تأخر أو تعطل أو مراجعة؛ المهمة تحسب مرة واحدة.",
		),
		measure(
			"blocked",
			"مهام متوقفة الآن",
			report.openByStage.BLOCKED,
			"مهمة",
			"الحالة الحالية، لا مجموع تاريخي.",
		),
		{
			...measure(
				"overdue",
				"مهام متأخرة الآن",
				overdue,
				"مهمة",
				truncated
					? "حد أدنى من أول 50 استثناء؛ العدد الكامل غير متاح من المصدر."
					: "مهام مفتوحة تجاوزت موعدها حسب توقيت التقرير.",
			),
			lowerBound: truncated,
		},
		measure(
			"review",
			"مهام قيد المراجعة الآن",
			report.openByStage.IN_REVIEW,
			"مهمة",
			"الحالة الحالية، لا عدد المراجعات التاريخية.",
		),
		measure(
			"reviewP50",
			"وسيط زمن المراجعة",
			minutes(report.completedTiming.reviewSeconds.p50),
			"دقيقة",
			`مدة المراجعة التراكمية في ${report.completedTiming.sampleSize} مهمة مكتملة ذات قياس موثق ضمن الفترة.`,
		),
		measure(
			"reviewP95",
			"المئين 95 لزمن المراجعة",
			minutes(report.completedTiming.reviewSeconds.p95),
			"دقيقة",
			`العينة الموثقة: ${report.completedTiming.sampleSize} مهمة مكتملة؛ لا قياس إن كانت العينة فارغة.`,
		),
	];
	return {
		metrics,
		note: "عدادات الحالة الحالية لحظة القراءة ضمن نطاق المستخدم المسموح؛ فترة التاريخ تخص مدد المهام المكتملة فقط. المؤشرات قد تتداخل، فلا تُجمع.",
		breakdown: [
			{ id: "blocked", label: "متوقفة", value: report.openByStage.BLOCKED },
			{
				id: "review",
				label: "قيد المراجعة",
				value: report.openByStage.IN_REVIEW,
			},
		],
	};
}
export function qualityOperationalMetrics(
	summary: ReturnType<typeof summarizeOperationalWork>,
): QualityProjection {
	const denominator = summary.deadlineCount;
	const candidate =
		summary.onTimeRate === null
			? NaN
			: (summary.onTimeRate * denominator) / 100;
	// This is the existing server's ratio: 100 * on-time completed / measured due+end.
	// Only reconstruct the integer numerator if it is exactly consistent with that aggregate.
	const rateValid =
		Number.isSafeInteger(denominator) &&
		denominator > 0 &&
		Number.isFinite(candidate) &&
		candidate >= 0 &&
		candidate <= denominator + 1e-7 &&
		Math.abs(candidate - Math.round(candidate)) < 1e-7;
	const onTime = {
		...measure(
			"onTime",
			"الالتزام بالمواعيد",
			rateValid ? summary.onTimeRate : null,
			"%",
			rateValid
				? "من الأعمال المكتملة التي لها موعد تسليم ونهاية موثقان فقط."
				: "لا تتوفر عينة مواعيد مكتملة قابلة للقياس.",
		),
		...(rateValid ? { numerator: Math.round(candidate), denominator } : {}),
	};
	return {
		metrics: [
			onTime,
			measure(
				"completed",
				"الأعمال المكتملة",
				summary.completed,
				"عمل",
				"المهام وخطوات التكليف وحدتان مستقلتان.",
			),
			measure(
				"blocked",
				"الأعمال المتوقفة",
				summary.blockedReasons.reduce((sum, r) => sum + r.count, 0),
				"عمل",
				"الحالة المتوقفة في مجموعة التقرير المحددة.",
			),
			measure(
				"deadlineCoverage",
				"الأعمال المكتملة ذات موعد ونهاية",
				denominator,
				"عمل",
				"حجم عينة الالتزام؛ الباقي لا يدخل في النسبة.",
			),
		],
		breakdown: summary.blockedReasons.map((r, i) => ({
			id: `reason-${i}`,
			label: r.name,
			value: r.count,
		})),
		note: "الأعمال المفتوحة تُرشح بتاريخ إنشائها والمكتملة بتاريخ إتمامها، حسب تعريف التقرير التشغيلي؛ لا يُجمع هذا المصدر مع تقرير المهام.",
	};
}
export function qualityWorkLogMetrics(
	totals: ReturnType<typeof workLogReportTotals>,
): QualityProjection {
	return {
		metrics: [
			measure(
				"returned",
				"سجلات معادة للتعديل",
				totals.returned,
				"سجل",
				"الحالة الحالية للسجلات المطابقة للفترة؛ ليست عدد مرات الإرجاع.",
			),
			measure(
				"pending",
				"سجلات بانتظار الاعتماد",
				totals.pending,
				"سجل",
				"الحالة الحالية.",
			),
			measure(
				"approved",
				"سجلات معتمدة",
				totals.approved,
				"سجل",
				"حالة الاعتماد الحالية؛ ليست نسبة الاعتماد من المحاولة الأولى.",
			),
			measure(
				"counted",
				"إنجازات محتسبة",
				totals.counted,
				"إنجاز",
				"تُستبعد الازدواجية المثبتة وفق سجل العمل.",
			),
			measure(
				"total",
				"السجلات المطابقة",
				totals.total,
				"سجل",
				"قد يحتوي السجل على تسليم مكرر.",
			),
		],
		breakdown: [
			{ id: "recorded", label: "مسجلة", value: totals.recorded },
			{ id: "pending", label: "بانتظار الاعتماد", value: totals.pending },
			{ id: "approved", label: "معتمدة", value: totals.approved },
			{ id: "returned", label: "معادة للتعديل", value: totals.returned },
		],
		note: "رقابة السجلات داخل نطاق المدير فقط. تعتمد الفترة على تاريخ العمل؛ لا تُقاس مرات الإرجاع أو نتيجة المحاولة الأولى.",
	};
}
export function qualityNewsMetrics(report: NewsReport): QualityProjection {
	return {
		metrics: [
			measure(
				"review",
				"أخبار قيد المراجعة",
				report.totals.review,
				"خبر",
				"الوضع الحالي ضمن الفترة.",
			),
			measure(
				"approved",
				"أخبار معتمدة",
				report.totals.approved,
				"خبر",
				"الحالة الحالية، لا معدل اعتماد.",
			),
			measure(
				"published",
				"أخبار منشورة",
				report.totals.published,
				"خبر",
				"الحالة الحالية ضمن الفترة.",
			),
			measure(
				"approvalMinutes",
				"متوسط زمن الاعتماد",
				report.avgApprovalMinutes,
				"دقيقة",
				"قياس متاح من تقرير الأخبار فقط؛ حجم العينة غير متاح، ولا يعد مؤشر جودة فردي.",
			),
		],
		note: "الفترة تعتمد على آخر تحديث أو تاريخ الإنشاء وفق تقرير الأخبار الحالي؛ حالات المواد الحالية لا تمثل انتقالاتها التاريخية.",
	};
}
