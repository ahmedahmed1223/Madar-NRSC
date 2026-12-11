import { taskHistoricalCompletion } from "./taskHistoricalCompletion";
import type { EditorialTask } from "../types";
import { ENTITY_ID_PATTERN } from "./collections";
import { stationTimeZone } from "./dates";
import { stationWall } from "./stationTime";
import type { CanonicalTaskStatus } from "./taskWorkflow";

type CoverageTask = Pick<
	EditorialTask,
	| "id"
	| "title"
	| "status"
	| "dueDate"
	| "blockedReason"
	| "statusHistory"
	| "execution"
> & { deletedAt?: string | null };
type OpenStage = Exclude<CanonicalTaskStatus, "COMPLETED" | "CANCELLED">;
type ExceptionFlag = "blocked" | "overdue" | "review";
interface TaskException {
	taskId: string;
	title: string;
	path: string;
	stage: OpenStage;
	flags: ExceptionFlag[];
	stageEnteredAt: string | null;
	dueDate: string | null;
	blockedReason?: string;
}

const QUEUE_LIMIT = 50;
const DAY_MS = 86_400_000;
const exceptionPriority: Record<ExceptionFlag, number> = {
	blocked: 0,
	overdue: 1,
	review: 2,
};

function calendarDay(value?: string): boolean {
	if (!value || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
	const d = new Date(value);
	return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function isOperationalTaskDateRange(
	from: unknown,
	to: unknown,
): boolean {
	return (
		typeof from === "string" &&
		typeof to === "string" &&
		calendarDay(from) &&
		calendarDay(to) &&
		from <= to &&
		Date.parse(to) - Date.parse(from) < 366 * DAY_MS
	);
}

function instant(value?: string): number | null {
	if (
		!value ||
		!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/i.test(
			value,
		) ||
		!calendarDay(value.slice(0, 10)) ||
		Number(value.slice(11, 13)) > 23
	)
		return null;
	const time = Date.parse(value);
	return Number.isFinite(time) ? time : null;
}

const canonicalTaskStages = new Set<CanonicalTaskStatus>([
	"TODO",
	"IN_PROGRESS",
	"IN_REVIEW",
	"BLOCKED",
	"COMPLETED",
	"CANCELLED",
]);
const statusHistoryLimit = 100;

/** One documentary test for both the measured age and the live exception badge. */
export function recordedCurrentTaskStageEntry(
	task: Pick<CoverageTask, "statusHistory">,
	stage: OpenStage,
	asOf: number,
): { at: string; timestamp: number } | null {
	const history = task.statusHistory;
	if (
		!Array.isArray(history) ||
		!history.length ||
		history.length > statusHistoryLimit
	)
		return null;
	let previous = -Infinity;
	let lastStage: CanonicalTaskStatus | undefined;
	let startIndex = 0;
	let entry: { at: string; timestamp: number } | null = null;
	for (const [index, record] of history.entries()) {
		if (
			!record ||
			!canonicalTaskStages.has(record.status) ||
			typeof record.at !== "string" ||
			typeof record.byId !== "string" ||
			!record.byId.trim()
		)
			return null;
		const timestamp = instant(record.at);
		if (timestamp === null || timestamp > asOf || timestamp < previous)
			return null;
		if (record.status !== lastStage) {
			entry = { at: record.at, timestamp };
			startIndex = index;
			lastStage = record.status;
		}
		previous = timestamp;
	}
	// The first event in a full retained history may not be the true beginning.
	return lastStage === stage &&
		!(history.length === statusHistoryLimit && startIndex === 0)
		? entry
		: null;
}

function timing(task: CoverageTask, asOf: number) {
	const history = task.statusHistory ?? [];
	const execution = task.execution;
	const start = instant(execution?.startedAt);
	const end = instant(execution?.endedAt);
	const active = execution?.activeSeconds;
	if (
		start === null ||
		end === null ||
		end < start ||
		end > asOf ||
		execution?.runningSince ||
		active === undefined ||
		!Number.isSafeInteger(active) ||
		active < 0 ||
		history.length >= 100 ||
		history.at(-1)?.status !== "COMPLETED" ||
		instant(history.at(-1)?.at) !== end ||
		instant(history.find((record) => record.status === "IN_PROGRESS")?.at) !==
			start
	)
		return null;
	let last = -Infinity;
	let measuredActive = 0;
	let measuredBlocked = 0;
	let measuredReview = 0;
	let startIndex = -1;
	const timestamps: number[] = [];
	for (const [i, record] of history.entries()) {
		const timestamp = instant(record.at);
		if (
			!record.byId?.trim() ||
			!canonicalTaskStages.has(record.status) ||
			timestamp === null ||
			timestamp < last ||
			(i < history.length - 1 &&
				(record.status === "COMPLETED" || record.status === "CANCELLED"))
		)
			return null;
		last = timestamp;
		timestamps.push(timestamp);
		if (record.status === "IN_PROGRESS" && startIndex < 0) startIndex = i;
	}
	if (startIndex < 0) return null;
	for (let i = startIndex; i < history.length - 1; i++) {
		const seconds = Math.floor((timestamps[i + 1] - timestamps[i]) / 1_000);
		switch (history[i].status) {
			case "IN_PROGRESS":
				measuredActive += seconds;
				break;
			case "BLOCKED": measuredBlocked += seconds; break;
			case "IN_REVIEW": measuredReview += seconds; break;
			case "TODO": break; // The remainder is the known waiting interval.
			default: return null;
		}
	}
	const elapsed = Math.floor((end - start) / 1_000);
	if (active !== measuredActive || active > elapsed || measuredBlocked + measuredReview > elapsed - active) return null;
	// Waiting is only TODO time here. Review and blocked intervals are reported separately.
	return { end, active, elapsed, waiting: elapsed - active - measuredBlocked - measuredReview, blocked: measuredBlocked, review: measuredReview };
}

function percentiles(samples: number[]) {
	if (!samples.length) return { p50: null, p95: null };
	const sorted = samples.sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return {
		p50:
			sorted.length % 2 === 0
				? (sorted[middle - 1] + sorted[middle]) / 2
				: sorted[middle],
		p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
	};
}

export {
	instant as parseRecordedTaskInstant,
	percentiles as taskSamplePercentiles,
};

/**
 * Task-only summary. Supply one canonical, already-authorized and server-confirmed snapshot
 * per task. This helper never loads data or expands the caller's scope. Live counts use asOf;
 * the historical timing sample uses completion dates in [from, to], in the stated station zone.
 */
export function summarizeOperationalTasks(
	tasks: readonly CoverageTask[],
	options: {
		asOf: string;
		timeZone: string;
		from: string;
		to: string;
		complete: boolean;
		historicalScope?: {
			aggregateAllowed: boolean;
			registeredTimeZone: boolean;
		};
	},
) {
	const asOf = instant(options.asOf);
	const zone = stationTimeZone(options.timeZone);
	if (
		asOf === null ||
		!zone ||
		!isOperationalTaskDateRange(options.from, options.to)
	) {
		throw new RangeError(
			"Expected an explicit as-of instant, station time zone and a valid report range up to 366 days",
		);
	}
	const stationDay = stationWall(asOf, zone).date;
	const openByStage = { TODO: 0, IN_PROGRESS: 0, IN_REVIEW: 0, BLOCKED: 0 };
	const exceptions: TaskException[] = [];
	const samples: NonNullable<ReturnType<typeof timing>>[] = [];
	const seen = new Set<string>();
	const dailyCompletions = new Map<string, number>();
	let datedCompletions = 0;

	for (const task of tasks) {
		if (
			task.deletedAt ||
			!ENTITY_ID_PATTERN.test(task.id) ||
			task.id === "." ||
			task.id === ".." ||
			seen.has(task.id)
		)
			continue;
		seen.add(task.id);
		if (task.status === "COMPLETED" || task.status === "DONE") {
			const sample = timing(task, asOf);
			// A dated final transition can place the task in the report period without
			// establishing when it started or how much time was spent working.
			const last = Array.isArray(task.statusHistory)
				? task.statusHistory.at(-1)
				: undefined;
			const completionAt =
				sample?.end ??
				(last?.status === "COMPLETED" &&
				typeof last.at === "string" &&
				typeof last.byId === "string" &&
				last.byId.trim()
					? instant(last.at)
					: null);
			if (completionAt !== null && completionAt <= asOf) {
				const day = stationWall(completionAt, zone).date;
				if (options.from <= day && day <= options.to) {
					datedCompletions++;
					if (!sample) continue;
					samples.push(sample);
					if (options.historicalScope)
						dailyCompletions.set(day, (dailyCompletions.get(day) ?? 0) + 1);
				}
			}
			continue;
		}
		if (
			task.status !== "TODO" &&
			task.status !== "IN_PROGRESS" &&
			task.status !== "IN_REVIEW" &&
			task.status !== "BLOCKED"
		)
			continue;
		const stage = task.status;
		openByStage[stage]++;
		const cutoff = instant(task.dueDate);
		const isDay = calendarDay(task.dueDate);
		const overdue =
			cutoff !== null ? cutoff < asOf : isDay && task.dueDate! < stationDay;
		const flags: ExceptionFlag[] = [];
		if (stage === "BLOCKED") flags.push("blocked");
		if (overdue) flags.push("overdue");
		if (stage === "IN_REVIEW") flags.push("review");
		if (!flags.length) continue;
		const blockedReason =
			stage === "BLOCKED" ? task.blockedReason?.trim() : undefined;
		exceptions.push({
			taskId: task.id,
			title: task.title,
			path: "/tasks/" + encodeURIComponent(task.id),
			stage,
			flags,
			stageEnteredAt:
				recordedCurrentTaskStageEntry(task, stage, asOf)?.at ?? null,
			dueDate: cutoff !== null || isDay ? (task.dueDate ?? null) : null,
			...(blockedReason ? { blockedReason } : {}),
		});
	}

	exceptions.sort(
		(a, b) =>
			exceptionPriority[a.flags[0]] - exceptionPriority[b.flags[0]] ||
			(instant(a.stageEnteredAt ?? undefined) ?? Infinity) -
				(instant(b.stageEnteredAt ?? undefined) ?? Infinity) ||
			(a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0),
	);
	return {
		unit: "tasks" as const,
		asOf: options.asOf,
		timeZone: zone,
		stationDay,
		sourceComplete: options.complete,
		openByStage,
		exceptions: {
			total: exceptions.length,
			rows: exceptions.slice(0, QUEUE_LIMIT),
		},
		...(options.historicalScope
			? {
					historicalCompletion: taskHistoricalCompletion(dailyCompletions, {
						...options.historicalScope,
						from: options.from,
						to: options.to,
						sourceComplete: options.complete,
						stationDay,
					}),
				}
			: {}),
		completedTiming: {
			from: options.from,
			to: options.to,
			sampleSize: samples.length,
			...(options.complete
				? {
						coverage: {
							datedTotal: datedCompletions,
							missingTiming: datedCompletions - samples.length,
							ratio: datedCompletions
								? samples.length / datedCompletions
								: null,
						},
					}
				: {}),
			elapsedSeconds: percentiles(samples.map((sample) => sample.elapsed)),
			activeSeconds: percentiles(samples.map((sample) => sample.active)),
			waitingSeconds: percentiles(samples.map((sample) => sample.waiting)),
			blockedSeconds: percentiles(samples.map((sample) => sample.blocked)),
			reviewSeconds: percentiles(samples.map((sample) => sample.review)),
		},
	};
}
