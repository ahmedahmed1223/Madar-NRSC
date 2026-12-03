import {
	fromLocalInputValue,
	zoneOffsetMinutes,
	stationTimeZone,
} from "./dates";
import type { EditorialTask } from "../types";

export const TASK_RECURRENCE_LABELS = {
	DAILY: "يومي",
	WEEKDAYS: "أيام العمل",
	WEEKLY: "أسبوعي",
	MONTHLY: "شهري",
} as const;

export type TaskRecurrenceFrequency = keyof typeof TASK_RECURRENCE_LABELS;

export interface TaskRecurrence {
	frequency: TaskRecurrenceFrequency;
	until?: string;
}

export function taskScheduleError(task: EditorialTask): string | null {
	const rule = task.recurrence;
	if (
		rule !== undefined &&
		(!rule ||
			typeof rule !== "object" ||
			typeof rule.frequency !== 'string' ||
			!Object.hasOwn(TASK_RECURRENCE_LABELS, rule.frequency) ||
			Object.keys(rule).some((key) => !["frequency", "until"].includes(key)) ||
			!Number.isFinite(Date.parse(task.dueDate || "")) ||
			(rule.until !== undefined &&
				(!/^\d{4}-\d{2}-\d{2}$/.test(rule.until) ||
					!Number.isFinite(Date.parse(rule.until)) ||
					new Date(rule.until).toISOString().slice(0, 10) !== rule.until)))
	)
		return "جدولة تكرار المهمة غير صالحة";
	const ids = task.dependsOnTaskIds;
	if (
		ids !== undefined &&
		(!Array.isArray(ids) ||
			ids.length > 30 ||
			ids.some(
				(id) =>
					typeof id !== "string" ||
					!/^[a-zA-Z0-9_-]{1,120}$/.test(id) ||
					id === task.id,
			) ||
			new Set(ids).size !== ids.length)
	)
		return "متطلبات المهمة غير صالحة";
	return null;
}

/** Advance station wall time, retaining local deadlines through daylight saving changes. */
export function nextTaskOccurrence(
	dueDate: string,
	rule: TaskRecurrence,
	timezone = "UTC",
	anchorDate = dueDate,
): string | null {
	const source = new Date(dueDate);
	if (!Number.isFinite(source.getTime())) return null;
	const zone = stationTimeZone(timezone) || "UTC";
	const date = new Date(
		source.getTime() + zoneOffsetMinutes(zone, source) * 60_000,
	);
	if (!Number.isFinite(date.getTime())) return null;
	if (rule.frequency === "MONTHLY") {
		const anchor = new Date(anchorDate);
		if (!Number.isFinite(anchor.getTime())) return null;
		const day = new Date(
			anchor.getTime() + zoneOffsetMinutes(zone, anchor) * 60_000,
		).getUTCDate();
		date.setUTCDate(1);
		date.setUTCMonth(date.getUTCMonth() + 1);
		const end = new Date(
			Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
		).getUTCDate();
		date.setUTCDate(Math.min(day, end));
	} else {
		date.setUTCDate(date.getUTCDate() + (rule.frequency === "WEEKLY" ? 7 : 1));
		if (rule.frequency === "WEEKDAYS") {
			while (date.getUTCDay() === 5 || date.getUTCDay() === 6)
				date.setUTCDate(date.getUTCDate() + 1);
		}
	}
	const local = date.toISOString().slice(0, 16);
	if (rule.until && local.slice(0, 10) > rule.until) return null;
	return fromLocalInputValue(local, zone);
}

export function taskDependencyError(
	task: EditorialTask,
	all: EditorialTask[],
	starting: boolean,
): string | null {
	const records = new Map(
		all
			.filter(
				(item) => !(item as EditorialTask & { deletedAt?: string }).deletedAt,
			)
			.map((item) => [item.id, item]),
	);
	const visit = (id: string, seen: Set<string>): boolean => {
		if (id === task.id) return true;
		if (seen.has(id)) return false;
		seen.add(id);
		return (records.get(id)?.dependsOnTaskIds || []).some((next) =>
			visit(next, seen),
		);
	};
	for (const id of task.dependsOnTaskIds || []) {
		const dependency = records.get(id);
		if (!dependency) return "أحد متطلبات المهمة غير متاح";
		if (visit(id, new Set())) return "تبعيات المهام لا تسمح بدائرة مغلقة";
		if (starting && !["COMPLETED", "DONE"].includes(dependency.status))
			return "أكمل متطلبات المهمة قبل بدء العمل أو تسليمه";
	}
	return null;
}
