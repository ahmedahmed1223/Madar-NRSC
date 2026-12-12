import { isOperationalTaskDateRange, parseRecordedTaskInstant } from "./operationalTaskMetrics";
import { stationWall } from "./stationTime";
import { addDaysIso, stationTimeZone } from "./dates";

const DAY_MS = 86_400_000;
const HISTORY_DAYS = 28;
const HORIZON_DAYS = 7;
const formatNumber = new Intl.NumberFormat("ar");
export const DEFAULT_TASK_WORKLOAD_SAMPLE_THRESHOLDS = {
	incomingTasks: 20,
	completedTasks: 20,
	activeDays: 4,
} as const;
const statuses = new Set([
	"TODO", "IN_PROGRESS", "IN_REVIEW", "BLOCKED", "COMPLETED", "DONE", "CANCELLED",
]);
const openStatuses = new Set(["TODO", "IN_PROGRESS", "IN_REVIEW", "BLOCKED"]);
export const taskWorkloadForecastReasons = {
	"aggregate-scope-required": "يلزم عرض الأعباء المجمعة للمحطة.",
	"registered-time-zone-required": "اضبط توقيت المحطة قبل حساب الأسابيع المحلية.",
	"incomplete-source": "سجل الوارد أو تغيّرات الحالات غير مكتمل أو غير موثّق.",
	"closed-four-week-window-required": "اختر أربعة أسابيع محلية مكتملة قبل الأسبوع الجاري.",
	"insufficient-sample": "العينة المرصودة أقل من الحد المعتمد لهذه المحطة.",
	"invalid-thresholds": "تعذّر التحقق من حدود المحطة المحفوظة. راجع الإعدادات قبل حساب التوقع.",
} as const;

export type TaskWorkloadForecast =
	| {
			status: "insufficient";
		reason: keyof typeof taskWorkloadForecastReasons;
			minimumSample: TaskWorkloadSampleThresholds;
			sample?: { incomingTasks: number; completedTasks: number; incomingDays: number; completionDays: number };
	  }
	| {
			status: "observed";
			window: { from: string; to: string };
			horizonDays: 7;
			minimumSample: TaskWorkloadSampleThresholds;
			currentOpenTasks: number;
			sample: { incomingTasks: number; completedTasks: number; incomingDays: number; completionDays: number };
			weekly: { incoming: number[]; completed: number[] };
			projectedOpenTasks: { minimum: number; maximum: number };
	  };

export type TaskWorkloadSampleThresholds = {
	incomingTasks: number;
	completedTasks: number;
	activeDays: number;
};

type TaskRecord = {
	id: string;
	status: string;
	createdAt?: string;
	deletedAt?: string | null;
	statusHistory?: { status: string; at: string; byId: string }[];
};

export type TaskWorkloadForecastOptions = {
	from: string;
	to: string;
	asOf: string;
	timeZone: string;
	registeredTimeZone: boolean;
	aggregateAllowed: boolean;
	sourceComplete: boolean;
	sampleThresholds?: TaskWorkloadSampleThresholds;
	thresholdsValid?: boolean;
};

function sampleThresholds(value?: TaskWorkloadSampleThresholds): TaskWorkloadSampleThresholds {
	const bounded = (item: number | undefined, fallback: number, minimum: number, maximum: number) =>
		typeof item === "number" && Number.isSafeInteger(item) && item >= minimum && item <= maximum
			? item
			: fallback;
	return {
		incomingTasks: bounded(value?.incomingTasks, DEFAULT_TASK_WORKLOAD_SAMPLE_THRESHOLDS.incomingTasks, 10, 5000),
		completedTasks: bounded(value?.completedTasks, DEFAULT_TASK_WORKLOAD_SAMPLE_THRESHOLDS.completedTasks, 10, 5000),
		activeDays: bounded(value?.activeDays, DEFAULT_TASK_WORKLOAD_SAMPLE_THRESHOLDS.activeDays, 3, 28),
	};
}

const mondayOffset = (date: string) => (new Date(date + "T00:00:00Z").getUTCDay() + 6) % 7;

/** Use the server's station calendar day, including on DST changes and year boundaries. */
export function latestTaskForecastWindow(stationDay: string) {
	if (!isOperationalTaskDateRange(stationDay, stationDay)) return null;
	const monday = addDaysIso(stationDay, -mondayOffset(stationDay));
	return { from: addDaysIso(monday, -HISTORY_DAYS), to: addDaysIso(monday, -1) };
}

function weekIndex(date: string, from: string) {
	return Math.floor((Date.parse(date + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / (7 * DAY_MS));
}

/**
 * A bounded, station-level count projection from four closed local weeks. It is a
 * scenario envelope of retained task events, not a staffing-capacity estimate,
 * individual performance score, deadline promise, or automatic decision.
 */
export function taskWorkloadForecast(tasks: readonly TaskRecord[], options: TaskWorkloadForecastOptions): TaskWorkloadForecast {
	const minimumSample = sampleThresholds(options.sampleThresholds);
	const unknown = (reason: keyof typeof taskWorkloadForecastReasons): TaskWorkloadForecast => ({ status: "insufficient", reason, minimumSample });
	if (!options.aggregateAllowed) return unknown("aggregate-scope-required");
	const zone = stationTimeZone(options.timeZone);
	const asOf = parseRecordedTaskInstant(options.asOf);
	if (!options.registeredTimeZone || !zone || asOf === null) return unknown("registered-time-zone-required");
	if (options.thresholdsValid === false) return unknown("invalid-thresholds");
	if (!options.sourceComplete) return unknown("incomplete-source");
	if (!isOperationalTaskDateRange(options.from, options.to))
		return unknown("closed-four-week-window-required");
	const fromMs = Date.parse(options.from + "T00:00:00Z");
	const toMs = Date.parse(options.to + "T00:00:00Z");
	const latest = latestTaskForecastWindow(stationWall(asOf, zone).date);
	if (toMs - fromMs !== (HISTORY_DAYS - 1) * DAY_MS || mondayOffset(options.from) !== 0 ||
		!latest || options.to > latest.to)
		return unknown("closed-four-week-window-required");

	const incoming = [0, 0, 0, 0];
	const completed = [0, 0, 0, 0];
	const incomingDays = new Set<string>();
	const completionDays = new Set<string>();
	const ids = new Set<string>();
	let currentOpenTasks = 0;
	for (const task of tasks) {
		if (!task || typeof task.id !== "string" || !task.id || ids.has(task.id) ||
			task.deletedAt || !statuses.has(task.status)) return unknown("incomplete-source");
		ids.add(task.id);
		const createdAt = parseRecordedTaskInstant(task.createdAt);
		const history = task.statusHistory;
		if (createdAt === null || createdAt > asOf || !Array.isArray(history) || !history.length || history.length >= 100)
			return unknown("incomplete-source");
		let previous = -Infinity;
		for (const event of history) {
			const at = parseRecordedTaskInstant(event?.at);
			if (!event || !statuses.has(event.status) || typeof event.byId !== "string" || !event.byId.trim() ||
				at === null || at > asOf || at < previous) return unknown("incomplete-source");
			previous = at;
		}
		const first = history[0];
		if (parseRecordedTaskInstant(first.at) !== createdAt) return unknown("incomplete-source");
		const lastStatus = history.at(-1)?.status === "DONE" ? "COMPLETED" : history.at(-1)?.status;
		const status = task.status === "DONE" ? "COMPLETED" : task.status;
		if (lastStatus !== status) return unknown("incomplete-source");
		if (openStatuses.has(status)) currentOpenTasks++;
		const createdDay = stationWall(createdAt, zone).date;
		if (createdDay >= options.from && createdDay <= options.to) {
			const index = weekIndex(createdDay, options.from);
			if (index < 0 || index > 3) return unknown("incomplete-source");
			incoming[index]++;
			incomingDays.add(createdDay);
		}
		// A repeated legacy DONE/COMPLETED snapshot is not another completion.
		// Walk the full history so an event before the window also fences duplicates.
		let previouslyCompleted = false;
		for (const event of history) {
			const completedNow = event.status === "DONE" || event.status === "COMPLETED";
			const enteredCompletion = completedNow && !previouslyCompleted;
			previouslyCompleted = completedNow;
			if (!enteredCompletion) continue;
			const at = parseRecordedTaskInstant(event.at)!;
			const completedDay = stationWall(at, zone).date;
			if (completedDay < options.from || completedDay > options.to) continue;
			const index = weekIndex(completedDay, options.from);
			if (index < 0 || index > 3) return unknown("incomplete-source");
			completed[index]++;
			completionDays.add(completedDay);
		}
	}
	const incomingTasks = incoming.reduce((sum, n) => sum + n, 0);
	const completedTasks = completed.reduce((sum, n) => sum + n, 0);
	if (incomingTasks < minimumSample.incomingTasks || completedTasks < minimumSample.completedTasks ||
		incomingDays.size < minimumSample.activeDays || completionDays.size < minimumSample.activeDays)
		return { ...unknown("insufficient-sample"), sample: { incomingTasks, completedTasks, incomingDays: incomingDays.size, completionDays: completionDays.size } };
	const arrivalsMin = Math.min(...incoming);
	const arrivalsMax = Math.max(...incoming);
	const completionsMin = Math.min(...completed);
	const completionsMax = Math.max(...completed);
	return {
		status: "observed",
		window: { from: options.from, to: options.to },
		horizonDays: HORIZON_DAYS,
		minimumSample,
		currentOpenTasks,
		sample: { incomingTasks, completedTasks, incomingDays: incomingDays.size, completionDays: completionDays.size },
		weekly: { incoming, completed },
		projectedOpenTasks: {
			minimum: Math.max(0, currentOpenTasks + arrivalsMin - completionsMax),
			maximum: Math.max(0, currentOpenTasks + arrivalsMax - completionsMin),
		},
	};
}

export function taskWorkloadForecastRows(value: TaskWorkloadForecast): [string, string | number][] {
	if (value.status === "insufficient" && value.reason === "invalid-thresholds")
		return [["سبب نقص البيانات", taskWorkloadForecastReasons[value.reason]]];
	if (value.status === "insufficient") return [
		["حد العينة المعتمد للمحطة", `وارد ${formatNumber.format(value.minimumSample.incomingTasks)}، إتمام ${formatNumber.format(value.minimumSample.completedTasks)}، أيام نشاط ${formatNumber.format(value.minimumSample.activeDays)}`],
		...(value.sample ? [
			["الوارد المتوفر / المطلوب", `${formatNumber.format(value.sample.incomingTasks)} / ${formatNumber.format(value.minimumSample.incomingTasks)}`],
			["الإتمام المتوفر / المطلوب", `${formatNumber.format(value.sample.completedTasks)} / ${formatNumber.format(value.minimumSample.completedTasks)}`],
			["أيام ورود موثقة ضمن العينة", formatNumber.format(value.sample.incomingDays)],
			["أيام إتمام موثقة ضمن العينة", formatNumber.format(value.sample.completionDays)],
			["أيام النشاط المتاحة / المطلوبة", `${formatNumber.format(Math.min(value.sample.incomingDays, value.sample.completionDays))} / ${formatNumber.format(value.minimumSample.activeDays)}`],
		] as [string, string][] : []),
		["سبب نقص البيانات", taskWorkloadForecastReasons[value.reason]],
	];
	return [
		["فترة القياس المحلية", `${value.window.from} – ${value.window.to}`],
		["حد العينة المعتمد للمحطة", `وارد ${formatNumber.format(value.minimumSample.incomingTasks)}، إتمام ${formatNumber.format(value.minimumSample.completedTasks)}، أيام نشاط ${formatNumber.format(value.minimumSample.activeDays)}`],
		["العينة: المهام الواردة الموثقة", value.sample.incomingTasks],
		["العينة: إتمامات الحالة الموثقة", value.sample.completedTasks],
		["أيام ورود موثقة ضمن العينة", value.sample.incomingDays],
		["أيام إتمام موثقة ضمن العينة", value.sample.completionDays],
		["الوارد المرصود أسبوعيًا", value.weekly.incoming.join("، ")],
		["الإتمامات المرصودة أسبوعيًا", value.weekly.completed.join("، ")],
		["المهام المفتوحة الآن", value.currentOpenTasks],
		["العبء المتوقع بعد ٧ أيام", `${value.projectedOpenTasks.minimum} – ${value.projectedOpenTasks.maximum} مهمة`],
	];
}

export const taskWorkloadForecastNote = "يعتمد التوقع على أربعة أسابيع مكتملة من الاثنين إلى الأحد بتوقيت المحطة. يُحتسب الإتمام مرة واحدة حتى تُفتح المهمة مجددًا. نضيف إلى المفتوح الآن أقل وارد أسبوعي ونطرح أكبر عدد إتمامات للحد الأدنى، ونعكس الاختيار للحد الأعلى. يقتصر التقدير على أعداد المهام المحفوظة في مدار. هذا النطاق ليس فترة ثقة إحصائية ولا يقيس طاقة الأفراد أو يضمن موعدًا. لا ينفّذ التقرير أي إجراء تلقائي.";
