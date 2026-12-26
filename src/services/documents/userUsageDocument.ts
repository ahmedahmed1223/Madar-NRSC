import { APP_NAME } from "../../shared/brand";
import {
	summarizeUserUsage,
	USAGE_SECTION_LABELS,
	ALL_USAGE,
	type UsageSource,
	type UsageWork,
	type UsageReportConfig,
} from "../../shared/userUsageReport";
import { fileNameOf, type DocBlock, type DocSpec } from "./model";

const fmt = (n: number) => new Intl.NumberFormat("ar").format(n);
const periodLabel = (source: UsageSource) =>
	source.filters.from + " إلى " + source.filters.to;
const scopeName = (source: UsageSource, type: "stationId" | "departmentId") => {
	const id = source.filters[type];
	const options = type === "stationId" ? source.stations : source.departments;
	return id === ALL_USAGE
		? "الكل"
		: options.find((x) => x.id === id)?.name || "النطاق المحدد";
};
export function userUsageDocument(
	source: UsageSource,
	work: UsageWork,
	config: UsageReportConfig,
): DocSpec {
	const r = summarizeUserUsage(source, work, config);
	const blocks: DocBlock[] = [
		{
			t: "meta",
			rows: [
				["الفترة", periodLabel(source)],
				["المنطقة الزمنية", source.zone],
				["المحطة", scopeName(source, "stationId")],
				["القسم", scopeName(source, "departmentId")],
				[
					"وقت القراءة",
					new Date(source.generatedAt).toLocaleString("ar", {
						timeZone: source.zone,
						calendar: "gregory",
					}),
				],
				["النطاق", "انتساب الحسابات الحالي؛ بيانات الدخول والنشاط المحفوظة"],
			],
		},
	];
	const h = (text: string) => blocks.push({ t: "heading", text });
	const p = (text: string) =>
		blocks.push({ t: "paragraph", text, muted: true });
	const t = (head: string[], rows: (string | number)[][], widths?: number[]) =>
		blocks.push({
			t: "table",
			head,
			rows: rows.map((cells) => ({
				cells: cells.map((v) => (typeof v === "number" ? fmt(v) : v)),
			})),
			widths,
		});
	for (const section of config.sections) {
		h(USAGE_SECTION_LABELS[section]);
		if (section === "summary") {
			blocks.push({
				t: "metrics",
				items: [
					{ label: "إجمالي الحسابات", value: fmt(r.counts.total) },
					{ label: "الحسابات المفعّلة", value: fmt(r.counts.enabled) },
					{
						label: "دخول مسجل خلال الفترة",
						value: fmt(r.counts.logged),
						note: source.loginComplete
							? "من بيانات الدخول المتاحة"
							: "حد أدنى؛ السجل محدود",
					},
					{ label: "لا دخول محفوظ", value: fmt(r.counts.never) },
					{ label: "جلسات حالية", value: fmt(r.counts.signedIn) },
					{ label: "نشطون الآن (5 دقائق)", value: fmt(r.counts.activeNow) },
					{
						label: "سجلات العمل",
						value: r.workTotals ? fmt(r.workTotals.total) : "غير متاح",
					},
					{
						label: "عمليات النشاط",
						value: fmt(r.activityTotal),
						note: source.activityComplete
							? "سجل النشاط المحفوظ"
							: "سجل محدود؛ حد أدنى",
					},
				],
			});
		} else if (section === "stations" || section === "departments") {
			const rows = section === "stations" ? r.stations : r.departments;
			t(
				section === "stations"
					? ["المحطة", "الحسابات", "مفعّل", "دخلوا", "لا دخول محفوظ", "نشط الآن"]
					: ["المحطة", "القسم", "الحسابات", "مفعّل", "دخلوا", "لا دخول محفوظ"],
				rows.map((x) =>
					section === "stations"
						? [x.station, x.total, x.enabled, x.logged, x.never, x.activeNow]
						: [x.station, x.department, x.total, x.enabled, x.logged, x.never],
				),
				section === "stations"
					? [35, 13, 13, 13, 15, 11]
					: [23, 33, 11, 10, 10, 13],
			);
		} else if (section === "active") {
			p(
				"الدخول خلال الفترة، أو النشاط اللحظي خلال آخر خمس دقائق؛ القائمة ليست قياسًا لدوام الموظف.",
			);
			t(
				["المستخدم", "المحطة", "القسم", "آخر دخول في الفترة", "نشط الآن"],
				r.active.map((u) => [
					u.name,
					u.station,
					u.department,
					u.lastLoginInPeriod
						? new Date(u.lastLoginInPeriod).toLocaleString("ar", {
								timeZone: source.zone,
								calendar: "gregory",
							})
						: "—",
					u.activeNow ? "نعم" : "لا",
				]),
				[24, 18, 21, 25, 12],
			);
		} else if (section === "work") {
			if (!r.workTotals) p("سجل العمل غير متاح أو تعذر تحميله؛ لا يُحسب صفرًا.");
			else {
				blocks.push({
					t: "meta",
					rows: [
						["السجلات", fmt(r.workTotals.total)],
						["المحتسبة", fmt(r.workTotals.counted)],
						["حسابات لها سجلات", fmt(r.workAccounts)],
						["معتمد", fmt(r.workTotals.approved)],
					],
				});
				t(
					["الموظف", "المحطة", "القسم", "عدد السجلات", "المحتسبة"],
					r.workRank.map((x) => [
						x.name,
						x.station,
						x.department,
						x.total,
						x.counted,
					]),
					[26, 19, 27, 14, 14],
				);
				p(
					"الترتيب حسب السجلات المنسوبة للحسابات الحالية، لا يعني جودة الإنجاز ولا يفترض أن الموظف أدخلها بنفسه.",
				);
			}
		} else if (section === "activity") {
			if (!source.activityComplete)
				p(
					"تم بلوغ حد قراءة السجل؛ الأعداد حد أدنى والترتيب غير نهائي. ضيّق النطاق أو الفترة.",
				);
			t(
				["المستخدم", "المحطة", "القسم", "عمليات مسجلة", "أيام نشاط"],
				r.activityRank.map((u) => [
					u.name,
					u.station,
					u.department,
					u.activityCount,
					u.activityDays,
				]),
				[26, 19, 25, 17, 13],
			);
		} else if (section === "method") {
			blocks.push({
				t: "list",
				items: [
					"راجع ربط الحسابات بالمحطات والأقسام وادعم الحسابات التي لا يظهر لها دخول.",
					"تابع جودة الإنجاز ومناسبته لطبيعة الوظيفة، ولا تعتمد على عدد السجلات أو العمليات وحده.",
					"الجلسات والنشطون الآن لقطة وقت توليد التقرير، وليست جزءًا من الفترة التاريخية.",
				],
			});
		}
	}
	p(
		"حدود التقرير: يعتمد على السجلات المحفوظة وتوقيت النظام، وقد تكون بيانات أقدم محذوفة وفق سياسة الاحتفاظ. الانتماء حسب الحساب الحالي، لا المحطة التي كان فيها تاريخيًا. الحسابات الإدارية " +
			(config.includeAdministrators ? "مشمولة" : "مستبعدة") +
			" من قوائم الترتيب فقط. التفاعل هو الأحداث المسجلة وليس وقت الاستخدام أو كل النقرات.",
	);
	if (!source.loginComplete || !source.activityComplete)
		p(
			"قراءة السجل محدودة؛ الأعداد المتأثرة حد أدنى ولا يجوز اعتبار الترتيب نهائيًا.",
		);
	return {
		brand: "madar",
		organization: APP_NAME,
		title: config.title.trim() || "تقرير استخدام النظام ونشاط الموظفين",
		subtitle: periodLabel(source),
		fileName: fileNameOf(
			"مدار",
			config.title,
			source.filters.from,
			source.filters.to,
		),
		footerNote: "للاستخدام الإداري الداخلي",
		blocks,
	};
}
