import { APP_NAME } from "../../shared/brand";
import {
	summarizeUserUsage,
	USAGE_SECTION_LABELS,
	USAGE_UNITS,
	ALL_USAGE,
	type UsageSource,
	type UsageWork,
	type UsageReportConfig,
} from "../../shared/userUsageReport";
import { fileNameOf, type DocBlock, type DocSpec } from "./model";
import { usageStationSummary } from "../../shared/usageStationSummary";

const fmt = (n: number) => new Intl.NumberFormat("ar").format(n);
const periodLabel = (source: UsageSource) =>
	(source.filters.from || "منذ أول سجل متاح") + " إلى " + source.filters.to;
const scopeName = (source: UsageSource, type: "stationId" | "departmentId") => {
	if (type === "stationId" && source.filters.stationIds?.length)
		return source.stations.filter(s => source.filters.stationIds?.includes(s.id)).map(s => s.name).join("، ");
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
				["الموظف", source.employees?.find(u => u.id === source.filters.employeeId)?.name || "الكل"],
				["وحدة النشاط", source.filters.unit ? USAGE_UNITS[source.filters.unit] : "كل الوحدات"],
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
		if (section === "stationSummary") {
			blocks.push({t:"list",items:usageStationSummary(source, work, config)});
		} else if (section === "modules") {
			p("عدد العمليات المرصودة حسب الوحدة. لا يثبت سجل إنشاء مشروع أرشيف أو تحديثه عدد المشاهدات.");
			t(["الوحدة", "الحسابات", "العمليات"], r.moduleStats.map(m =>
				[m.name, m.accounts || "—", m.total || "غير متاح"]));
			const byDepartment = r.departments.map(d => [d.station,d.department,d.enabled,d.activity]);
			t(["المحطة الحالية","القسم الحالي","المفعّلون","عمليات الحسابات"], byDepartment);
		} else if (section === "summary") {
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
					{ label: "نسبة دخول المفعّلين", value: r.loginPercent === null ? "—" : fmt(r.loginPercent) + "٪" },
					{ label: "بلا دخول محفوظ", value: source.loginComplete ? fmt(r.counts.never) : "—" },
					{ label: "نشاط وظيفي خلال ٧ أيام", value: fmt(r.counts.active7) },
					{ label: "نشاط وظيفي خلال ٣٠ يومًا", value: fmt(r.counts.active30) },
					{ label: "إنجازات محتسبة", value: r.workTotals ? fmt(r.workTotals.counted) : "غير متاح" },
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
				["المستخدم", "المحطة", "القسم", "آخر دخول في الفترة", "آخر دخول محفوظ", "نشط الآن"],
				source.users.map((u) => [
					u.name,
					u.station,
					u.department,
					u.lastLoginInPeriod
						? new Date(u.lastLoginInPeriod).toLocaleString("ar", {
								timeZone: source.zone,
								calendar: "gregory",
							})
						: "—",
					u.lastLoginRecorded ? new Date(u.lastLoginRecorded).toLocaleString("ar", {
						timeZone: source.zone, calendar: "gregory",
					}) : "—",
					u.activeNow ? "نعم" : "لا",
				]),
				[20, 14, 16, 19, 19, 12],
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
						["حسابات لها إنجاز محتسب", fmt(r.countedAccounts)],
						["مفعّلون بلا سجل", fmt(r.noRecords.length)],
						["مفعّلون بلا إنجاز محتسب", fmt(r.noCounted.length)],
						["معتمد", fmt(r.workTotals.approved)],
					],
				});
				h("ترتيب الإنجازات المحتسبة");
				t(["الموظف", "المحتسبة", "إجمالي السجلات"],r.countedRank.map(x => [x.name,x.counted,x.total]));
				if (work.available && work.departments?.length)
					t(["القسم وقت التسجيل","الإنجازات المحتسبة"],work.departments.map(d =>
						[source.departments.find(o => o.id === d.id)?.name || "غير منسوب", d.counted]));
				h("الترتيب بإجمالي السجلات");
				t(
					["الموظف", "المحطة الحالية", "القسم الحالي", "عدد السجلات", "المحتسبة"],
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
	if (!config.sections.includes("stationSummary"))
		for (const note of source.notes || []) p(note);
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
