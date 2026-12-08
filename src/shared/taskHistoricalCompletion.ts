export const TASK_HISTORY_TITLE = "الإتمام التاريخي الموثّق";
export const TASK_HISTORY_NOTE =
	"يخص المهام المكتملة المتاحة في هذا التقرير، وفق التوقيت العام للنظام. الأيام بلا إتمام موثّق ليست صفرًا ولا تدخل في المتوسط. لا يقيس الطاقة الاستيعابية، ولا يتوقع الإنتاج أو يقيّم الأشخاص.";
const DAY_MS = 86_400_000;
const minimumDays = 7;
const minimumObservedDays = 3;
const minimumCompletions = 10;

const unknownNotes = {
	"aggregate-scope-required":
		"يلزم إذن عرض أعباء العمل العامة؛ لا يظهر المعدل في العروض الشخصية أو المحصورة بقسم.",
	"time-zone-required": "يلزم ضبط التوقيت العام للنظام لحساب الأيام المحلية.",
	"incomplete-source": "البيانات المتاحة جزئية ولا تكفي لتقديم معدل.",
	"closed-week-required":
		"اختر فترة من سبعة أيام محلية مكتملة على الأقل، دون اليوم الجاري.",
	"insufficient-sample":
		"لا يتوفر عشرة إتمامات موثّقة موزّعة على ثلاثة أيام على الأقل.",
} as const;
type UnknownReason = keyof typeof unknownNotes;

export type TaskHistoricalCompletion =
	| { kind: "unknown"; reason: UnknownReason }
	| {
			kind: "observed";
			unit: "verified-completions-per-observed-calendar-day";
			from: string;
			to: string;
			calendarDays: number;
			observedDays: number;
			daysWithoutVerifiedCompletions: number;
			verifiedCompletions: number;
			rate: number;
	  };

/** Input comes from the task report's de-duplicated, authorized duration samples.
 * Each sample already has a validated end and station day. No employee attributes
 * or counts from finance, staffing, news, production cards or other stations.
 */
export function taskHistoricalCompletion(
	dailyCounts: ReadonlyMap<string, number>,
	options: {
		aggregateAllowed: boolean;
		registeredTimeZone: boolean;
		sourceComplete: boolean;
		stationDay: string;
		from: string;
		to: string;
	},
): TaskHistoricalCompletion {
	const unknown = (reason: UnknownReason) => ({
		kind: "unknown" as const,
		reason,
	});
	if (!options.aggregateAllowed) return unknown("aggregate-scope-required");
	if (!options.registeredTimeZone) return unknown("time-zone-required");
	if (!options.sourceComplete) return unknown("incomplete-source");
	const { from, to, stationDay } = options;
	const calendarDays = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
	if (
		!Number.isSafeInteger(calendarDays) ||
		calendarDays < minimumDays ||
		to >= stationDay
	)
		return unknown("closed-week-required");
	let observedDays = 0;
	let verifiedCompletions = 0;
	for (const [day, count] of dailyCounts) {
		if (day < from || day > to || !Number.isSafeInteger(count) || count < 1)
			continue;
		observedDays++;
		verifiedCompletions += count;
	}
	if (
		observedDays < minimumObservedDays ||
		verifiedCompletions < minimumCompletions
	)
		return unknown("insufficient-sample");
	return {
		kind: "observed",
		unit: "verified-completions-per-observed-calendar-day",
		from,
		to,
		calendarDays,
		observedDays,
		daysWithoutVerifiedCompletions: calendarDays - observedDays,
		verifiedCompletions,
		rate: Math.round((verifiedCompletions * 10) / observedDays) / 10,
	};
}

/** Shared labels/values for the view, CSV and printed report. */
export function taskHistoricalCompletionRows(
	value: TaskHistoricalCompletion,
): [string, string | number][] {
	if (value.kind === "unknown") return [["الحالة", unknownNotes[value.reason]]];
	return [
		["الفترة", value.from + " – " + value.to],
		["الأيام المحلية المكتملة في الفترة", value.calendarDays],
		["الأيام ذات إتمام موثّق (المقام)", value.observedDays],
		[
			"الأيام بلا إتمام موثّق (لا تدخل في المتوسط)",
			value.daysWithoutVerifiedCompletions,
		],
		["عدد الإتمامات الموثّقة (البسط)", value.verifiedCompletions],
		["متوسط الإتمامات في يوم ذي إتمام موثّق", value.rate],
	];
}
