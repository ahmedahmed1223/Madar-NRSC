import { USAGE_UNITS, summarizeUserUsage, type UsageReportConfig, type UsageSource, type UsageWork } from "./userUsageReport";

const format = (n: number) => new Intl.NumberFormat("ar", { maximumFractionDigits: 1 }).format(n);
const names = (items: { name: string }[]) => items.map(i => i.name).join("، ");
export function usageStationSummary(source: UsageSource, work: UsageWork, config: UsageReportConfig) {
	const r = summarizeUserUsage(source, work, config);
	const c = r.counts;
	const at = (date: string) => new Date(date).toLocaleString("ar", {
		timeZone: source.zone, calendar: "gregory", dateStyle: "medium", timeStyle: "short",
	});
	const latest = source.users.map(u => u.lastLoginRecorded || "").sort().at(-1);
	const stationIds = source.filters.stationIds ?? [source.filters.stationId];
	const selected = source.stations.filter(s => stationIds.includes(s.id));
	const department = source.departments.find(o => o.id === source.filters.departmentId);
	const employee = source.employees?.find(o => o.id === source.filters.employeeId);
	const scope = [names(selected) || "كل المحطات والنقاط المتاحة", department?.name, employee?.name,
		source.filters.unit && USAGE_UNITS[source.filters.unit]].filter(Boolean).join(" · ");
	const labels = [
		scope + "، " + (source.filters.from || "منذ أول سجل متاح") + " إلى " + source.filters.to + " (" + source.zone + ")",
		"الحسابات المفعّلة " + format(c.enabled) + " من " + format(c.total),
		source.loginComplete
			? "دخل خلال الفترة " + format(c.logged) + " من المفعّلين (" +
				(r.loginPercent === null ? "—" : format(r.loginPercent) + "٪") + ")، ولم يدخل خلالها " + format(r.noLoginInPeriod.length)
			: "سجل الدخول جزئي، رُصد دخول " + format(c.logged) + " على الأقل",
		source.loginComplete ? "بلا دخول محفوظ " + format(r.noLogin.length) + (r.noLogin.length ? " · " + names(r.noLogin) : "")
			: "يتعذّر حصر من لا دخول محفوظ لهم",
		"آخر دخول محفوظ " + (latest ? at(latest) : "غير متاح"),
		"مفعّلون لهم نشاط وظيفي في آخر ٧ أيام " + format(c.active7) + "، وفي آخر ٣٠ يومًا " + format(c.active30) +
			(source.activityComplete ? "" : " (تغطية جزئية)"),
		"العمليات الوظيفية المرصودة " + format(r.activityTotal) + (source.activityDateCount === undefined ? "" :
			"، في " + format(source.activityDateCount) + " يومًا مختلفًا"),
	];
	if (r.workTotals) {
		labels.push("سجلات العمل " + format(r.workTotals.total) + " لدى " + format(r.workAccounts) + " حساب، والإنجازات المحتسبة " +
			format(r.workTotals.counted) + " لدى " + format(r.countedAccounts) + " حساب",
			"مفعّلون بلا سجل " + format(r.noRecords.length) + "، وبلا إنجاز محتسب " + format(r.noCounted.length));
		if (r.countedRank.length) labels.push("ترتيب الإنجازات المحتسبة للموظفين (حتى " + format(config.top) + ") · " +
			r.countedRank.map(row => row.name + " " + format(row.counted)).join("، "));
		if (work.available && work.departments?.length) labels.push("الإنجازات المحتسبة حسب القسم · " +
			work.departments.map(row => (source.departments.find(d => d.id === row.id)?.name || "غير منسوب") + " " + format(row.counted)).join("، "));
	} else labels.push("سجل العمل غير متاح لهذا النطاق");
	if (r.departments.length) labels.push("توزيع الحسابات المفعّلة · " +
		r.departments.map(d => d.station + " / " + d.department + " " + format(d.enabled)).join("، "));
	return [...labels, ...(source.notes || []), "النشاط المسجّل لا يقيس دوام الموظف أو جودة أدائه."];
}
