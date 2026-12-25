import { addDaysIso } from "./dates";
import {
	isOperationalTaskDateRange,
	type summarizeOperationalTasks,
} from "./operationalTaskMetrics";
import type { NewsReport } from "./newsReport";
import type { summarizeOperationalWork } from "./operationalReports";
import { TASK_STATUS_LABELS } from "./labels";

type Metric = { id: string; label: string };
type Definition = {
	title: string;
	source: "news" | "tasks" | "operations";
	dimension: string;
	metrics: readonly Metric[];
	unit: string;
	chartPartition: boolean;
	date: "range" | "today" | "rolling";
};
const count = [{ id: "count", label: "العدد" }];
export const CUSTOM_REPORT_TEMPLATES = {
	"news-station": {
		title: "الأخبار حسب المحطة",
		source: "news",
		dimension: "محطة الكاتب",
		metrics: [
			{ id: "total", label: "إجمالي الأخبار" },
			{ id: "published", label: "منشورة" },
			{ id: "approved", label: "معتمدة" },
			{ id: "review", label: "قيد المراجعة" },
			{ id: "drafts", label: "مسودات" },
		],
		unit: "خبر",
		chartPartition: false,
		date: "range",
	},
	"news-category": {
		title: "الأخبار حسب التصنيف",
		source: "news",
		dimension: "التصنيف",
		metrics: count,
		unit: "خبر",
		chartPartition: true,
		date: "range",
	},
	"news-stage": {
		title: "الأخبار حسب المرحلة التحريرية",
		source: "news",
		dimension: "المرحلة التحريرية",
		metrics: count,
		unit: "خبر",
		chartPartition: true,
		date: "range",
	},
	"task-open": {
		title: "المهام المفتوحة الآن",
		source: "tasks",
		dimension: "الحالة الحالية",
		metrics: count,
		unit: "مهمة",
		chartPartition: true,
		date: "today",
	},
	"task-duration": {
		title: "مدد تنفيذ المهام المكتملة",
		source: "tasks",
		dimension: "نوع المدة",
		metrics: [
			{ id: "p50", label: "الوسيط (P50)" },
			{ id: "p95", label: "المئين 95 (P95)" },
		],
		unit: "دقيقة",
		chartPartition: false,
		date: "range",
	},
	"operations-status": {
		title: "إنجاز المهام وخطوات التكليفات",
		source: "operations",
		dimension: "حالة الإنجاز",
		metrics: count,
		unit: "عمل",
		chartPartition: true,
		date: "rolling",
	},
	"operations-category": {
		title: "الأعمال حسب التصنيف",
		source: "operations",
		dimension: "التصنيف",
		metrics: count,
		unit: "عمل",
		chartPartition: true,
		date: "rolling",
	},
	"operations-blocked": {
		title: "الأعمال حسب سبب التعطل",
		source: "operations",
		dimension: "سبب التعطل",
		metrics: count,
		unit: "عمل متعطل",
		chartPartition: true,
		date: "rolling",
	},
} as const satisfies Record<string, Definition>;
export type CustomReportTemplate = keyof typeof CUSTOM_REPORT_TEMPLATES;
export type CustomReportChart = "comparison" | "distribution" | "table";
export interface CustomReportDraft {
	template: CustomReportTemplate;
	from: string;
	to: string;
	days: string;
	station: string;
	category: string;
	department: string;
	metrics: string[];
	chart: CustomReportChart;
}
export interface CustomReportRow {
	id: string;
	label: string;
	values: Record<string, number | null>;
}
export interface CustomReportProjection {
	rows: CustomReportRow[];
	note: string;
}
export interface CustomReportPreset {
	name: string;
	draft: CustomReportDraft;
}
export const customTemplate = (id: CustomReportTemplate): Definition =>
	CUSTOM_REPORT_TEMPLATES[id];

export function customReportDraft(
	template: CustomReportTemplate,
	today: string,
): CustomReportDraft {
	const d = customTemplate(template);
	return {
		template,
		from: addDaysIso(today, -6),
		to: today,
		days: "30",
		station: d.source === "tasks" ? "" : "ALL",
		category: "",
		department: "",
		metrics: d.metrics.map((m) => m.id),
		chart: "comparison",
	};
}

/** Accept a finite allowlist of templates and columns, never a query or arbitrary expression. */
export function parseCustomReportDraft(raw: unknown): CustomReportDraft | null {
	if (!raw || typeof raw !== "object") return null;
	const x = raw as Record<string, unknown>;
	if (
		typeof x.template !== "string" ||
		!Object.hasOwn(CUSTOM_REPORT_TEMPLATES, x.template)
	)
		return null;
	const template = x.template as CustomReportTemplate,
		d = customTemplate(template);
	const { from, to, days, station, category, department, metrics, chart } = x;
	if (
		typeof from !== "string" ||
		typeof to !== "string" ||
		!isOperationalTaskDateRange(from, to) ||
		typeof days !== "string" ||
		!["7", "30", "90", "365"].includes(days) ||
		typeof station !== "string" ||
		station.length > 210 ||
		typeof category !== "string" ||
		category.length > 160 ||
		typeof department !== "string" ||
		department.length > 128 ||
		!Array.isArray(metrics) ||
		!metrics.length ||
		new Set(metrics).size !== metrics.length ||
		!metrics.every((id) => d.metrics.some((m) => m.id === id)) ||
		(chart !== "table" &&
			chart !== "comparison" &&
			(chart !== "distribution" || !d.chartPartition || metrics.length !== 1))
	)
		return null;
	return {
		template,
		from,
		to,
		days,
		station,
		category,
		department,
		metrics: d.metrics.filter((m) => metrics.includes(m.id)).map((m) => m.id),
		chart,
	};
}
export function parseCustomReportPresets(raw: unknown): CustomReportPreset[] {
	if (!Array.isArray(raw)) return [];
	const names = new Set<string>();
	return raw.slice(0, 20).flatMap((item) => {
		if (
			!item ||
			typeof item.name !== "string" ||
			!item.name.trim() ||
			item.name.trim().length > 80 ||
			names.has(item.name.trim())
		)
			return [];
		const draft = parseCustomReportDraft(item.draft);
		if (!draft) return [];
		names.add(item.name.trim());
		return [{ name: item.name.trim(), draft }];
	});
}
const numeric = (value: unknown) =>
	typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: null;
const row = (id: string, label: string, value: unknown): CustomReportRow => ({
	id,
	label,
	values: { count: numeric(value) },
});
function remaining(total: number, values: unknown[]) {
	const known = values.map(numeric);
	if (numeric(total) === null || known.some((v) => v === null)) return null;
	const other = total - known.reduce<number>((sum, v) => sum + (v ?? 0), 0);
	return other >= 0 ? other : null;
}
const ownLabel = (
	values: Record<string, string>,
	id: string,
	fallback: string,
) => (Object.hasOwn(values, id) ? values[id] : fallback);

export function projectNewsReport(
	template: CustomReportTemplate,
	data: NewsReport,
	stations: Record<string, string>,
	categories: Record<string, string>,
): CustomReportProjection {
	const counts = data.totals;
	if (template === "news-station")
		return {
			note: "آخر تحديث أو تاريخ إنشاء الخبر. المحطات المنسوبة إلى كاتبي الأخبار فقط؛ لا تُنسب المواد مجهولة المحطة إلى محطة افتراضية.",
			rows: Object.entries(data.byStation).map(([id, values]) => ({
				id,
				label: ownLabel(stations, id, "محطة سابقة"),
				values: Object.fromEntries(
					customTemplate(template).metrics.map((m) => [
						m.id,
						numeric(values[m.id as keyof typeof values]),
					]),
				),
			})),
		};
	if (template === "news-category") {
		const rows = Object.entries(data.byCategory).map(([id, value]) =>
			row("category:" + id, ownLabel(categories, id, "تصنيف سابق"), value),
		);
		const uncategorized = remaining(
			data.categoryTotal,
			Object.values(data.byCategory),
		);
		if (uncategorized !== null && uncategorized > 0)
			rows.push(row("uncategorized", "بلا تصنيف", uncategorized));
		if (uncategorized === null) throw new Error("بيانات التصنيفات غير مكتملة");
		return {
			rows,
			note: "تشمل جميع تصنيفات الأخبار ضمن المحطة والفترة المحددتين، وتُعرض المواد بلا تصنيف بشكل منفصل.",
		};
	}
	if (template === "news-stage") {
		const rows = [
			row("published", "منشورة", counts.published),
			row("approved", "معتمدة", counts.approved),
			row("review", "قيد المراجعة", counts.review),
			row("drafts", "مسودات", counts.drafts),
		];
		const other = remaining(counts.total, [
			counts.published,
			counts.approved,
			counts.review,
			counts.drafts,
		]);
		if (other === null) throw new Error("بيانات المراحل غير مكتملة");
		if (other > 0) rows.push(row("other", "حالات أخرى", other));
		return {
			rows,
			note: "الحالة الحالية للأخبار التي يقع آخر تحديثها أو إنشاؤها ضمن الفترة المحددة؛ الحالات الأخرى منفصلة.",
		};
	}
	throw new Error("نوع التقرير غير صالح");
}
export function projectTaskReport(
	template: CustomReportTemplate,
	data: ReturnType<typeof summarizeOperationalTasks>,
): CustomReportProjection {
	if (template === "task-open")
		return {
			rows: Object.entries(data.openByStage).map(([id, value]) =>
				row(
					id,
					TASK_STATUS_LABELS[id as keyof typeof TASK_STATUS_LABELS] || id,
					value,
				),
			),
			note: "الحالة الحالية للمهام المخوّلة ذات المحطة المسجلة، وليس حالة تاريخية أو إجماليًا لكل الموظفين.",
		};
	const t = data.completedTiming;
	const series = [
		["elapsedSeconds", "زمن الدورة"],
		["activeSeconds", "وقت العمل الفعلي"],
		["waitingSeconds", "وقت الانتظار"],
		["reviewSeconds", "وقت المراجعة"],
		["blockedSeconds", "وقت التعطل"],
	] as const;
	const minutes = (v: unknown) => {
		const n = numeric(v);
		return n === null ? null : Math.round((n / 60) * 100) / 100;
	};
	return {
		rows: series.map(([id, label]) => ({
			id,
			label,
			values: { p50: minutes(t[id]?.p50), p95: minutes(t[id]?.p95) },
		})),
		note:
			"المدد بالدقائق للمهام المكتملة ذات القياسات الموثقة فقط. عدد القياسات: " +
			t.sampleSize +
			"؛ غياب القياس ليس صفرًا.",
	};
}
export function projectOperationsReport(
	template: CustomReportTemplate,
	summary: ReturnType<typeof summarizeOperationalWork>,
	labels: Record<string, string>,
): CustomReportProjection {
	const note =
		"تُحسب المهمة وخطوة التكليف كوحدتين مستقلتين؛ المكتملة بحسب تاريخ إتمامها، والباقية بحسب تاريخ إنشائها. ضمن نطاق الوصول الحالي.";
	if (template === "operations-status")
		return {
			rows: [
				row("complete", "مكتملة", summary.completed),
				row(
					"incomplete",
					"غير مكتملة",
					remaining(summary.total, [summary.completed]),
				),
			],
			note,
		};
	if (template === "operations-category")
		return {
			rows: summary.categories.map((r) =>
				row(r.name, ownLabel(labels, r.name, "تصنيف سابق"), r.count),
			),
			note,
		};
	return {
		rows: summary.blockedReasons.map((r) => row(r.name, r.name, r.count)),
		note: note + " تشمل المعطّلات فقط.",
	};
}
export function reportCsvRows(
	draft: CustomReportDraft,
	data: CustomReportProjection,
	scope: [string, string],
): unknown[][] {
	const def = customTemplate(draft.template);
	const metrics = def.metrics.filter((m) => draft.metrics.includes(m.id));
	return [
		[def.title],
		[scope[0], scope[1]],
		["تعريف القياس", data.note],
		["الوحدة", def.unit],
		[],
		[def.dimension, ...metrics.map((m) => m.label)],
		...data.rows.map((r) => [
			r.label,
			...metrics.map((m) => r.values[m.id] ?? "غير متاح"),
		]),
	];
}
