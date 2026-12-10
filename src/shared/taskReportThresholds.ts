import { parseRecordedTaskInstant } from "./operationalTaskMetrics";

export type StationTaskThresholds = {
	overdueMinutes?: number;
	maxOpenTasks?: number;
	forecastIncomingMin?: number;
	forecastCompletedMin?: number;
	forecastActiveDaysMin?: number;
};

const positiveInteger = (value: unknown): value is number =>
	typeof value === "number" && Number.isSafeInteger(value) && value > 0;

export function isStationTaskThresholds(value: unknown): value is StationTaskThresholds {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	return Object.entries(value).every(([key, threshold]) =>
		(key === "overdueMinutes" || key === "maxOpenTasks") && positiveInteger(threshold) ||
		(key === "forecastIncomingMin" || key === "forecastCompletedMin") && boundedInteger(threshold, 10, 5000) ||
		key === "forecastActiveDaysMin" && boundedInteger(threshold, 3, 28));
}

function boundedInteger(value: unknown, minimum: number, maximum: number): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

export const stationTaskWarningLabels = {
	unconfigured: "الحد غير مضبوط",
	insufficient: "بيانات غير كافية",
	observed: "تقدير مرصود",
	clear: "ضمن الحد",
	breached: "تجاوز الحد",
} as const;
type Status = Exclude<keyof typeof stationTaskWarningLabels, "observed">;
const open = new Set(["TODO", "IN_PROGRESS", "IN_REVIEW", "BLOCKED"]);
const closed = new Set(["DONE", "COMPLETED", "CANCELLED"]);

/** Evaluates the current authorized task snapshot without extrapolating deadlines or demand. */
export function evaluateStationTaskWarnings(
	tasks: readonly { status: string; dueDate?: string }[],
	asOf: string,
	thresholds: StationTaskThresholds,
	scopeComplete: boolean,
) {
	const current = parseRecordedTaskInstant(asOf);
	const { overdueMinutes, maxOpenTasks } = thresholds;
	let complete = scopeComplete;
	let openTasks = 0;
	let verifiedBreaches = 0;
	let unknownCutoffs = 0;
	for (const task of tasks) {
		if (closed.has(task.status)) continue;
		if (!open.has(task.status)) {
			complete = false;
			continue;
		}
		openTasks++;
		if (overdueMinutes === undefined) continue;
		const cutoff = parseRecordedTaskInstant(task.dueDate);
		if (cutoff === null) unknownCutoffs++;
		else if (current !== null && Math.floor((current - cutoff) / 60_000) >= overdueMinutes) {
			verifiedBreaches++;
		}
	}

	const deadline: Status = overdueMinutes === undefined ? "unconfigured"
		: verifiedBreaches > 0 ? "breached"
		: !complete || current === null || unknownCutoffs > 0 ? "insufficient" : "clear";
	const capacity: Status = maxOpenTasks === undefined ? "unconfigured"
		: !complete || current === null ? "insufficient" : openTasks > maxOpenTasks ? "breached" : "clear";
	return {
		deadline: { status: deadline, verifiedBreaches, unknownCutoffs },
		capacity: { status: capacity, openTasks: capacity === "breached" || capacity === "clear" ? openTasks : null },
	};
}
