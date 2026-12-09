import { assistantSourceInstant } from "../shared/assistantSourceTime";
import { taskAssignedTo } from "../shared/assignedWork";
import { ENTITY_ID_PATTERN } from "../shared/collections";
import { stationTimeZone } from "../shared/dates";
import { departmentMemberStation, departmentsOf } from "../shared/departments";
import { stationWall } from "../shared/stationTime";
import {
	type WorkLogDraftEntry,
	workLogDateError,
	workLogEntriesError,
	workLogFieldVisible,
} from "../shared/workLogBatch";
import {
	type CompletedWorkLogItem,
	completedTaskWorkLog,
} from "../shared/workLogCompletedWork";
import type { EditorialTask } from "../types";
import type { AuthContext } from "./auth";
import type { NewsroomDatabase } from "./db";
import { moduleAllowed } from "./moduleAccess";
import { canRead } from "./policy";
import { activeWorkLogDepartment, workLogDepartmentConfig } from "./workLog";
import { workLogCompletionKey } from "./workLogCompletions";

const intent = "achievement-draft" as const;

/** Returns a proposed manual supplement, never an achievement record or a submit capability. */
export function previewAssistantAchievement(
	db: NewsroomDatabase,
	auth: AuthContext,
	taskId: unknown,
	templateId: unknown,
	now: number,
) {
	const unavailable = { kind: "unavailable" as const, intent };
	const unconfirmed = {
		kind: "achievement-blocked" as const,
		reason: "unconfirmed" as const,
	};
	if (!auth.can("tasks.view") || !moduleAllowed(auth, "tasks"))
		return unavailable;
	if (taskId === undefined)
		return { kind: "context-required" as const, intent };
	if (typeof taskId !== "string" || !ENTITY_ID_PATTERN.test(taskId))
		return unavailable;

	const lookup = (
		collection: Parameters<NewsroomDatabase["getRow"]>[0],
		id: string,
	) => db.getRow(collection, id)?.d;
	const settings = lookup("settings", "singleton");
	const departments = departmentsOf(settings);
	const ownDepartment = activeWorkLogDepartment(auth.user, departments);
	if (
		!ownDepartment ||
		!moduleAllowed(
			auth,
			"tasks",
			departmentMemberStation(auth.user.stationId, ownDepartment, departments),
		)
	)
		return unavailable;
	const task = lookup("tasks", taskId) as
		| (EditorialTask & { deletedAt?: string })
		| undefined;
	if (
		!task ||
		task.id !== taskId ||
		task.deletedAt ||
		!taskAssignedTo(task, auth.user.id) ||
		!canRead(auth, "tasks", task, lookup)
	)
		return unavailable;

	const candidate = completedTaskWorkLog(task);
	if (!candidate || candidate.source.kind !== "task") return unconfirmed;
	// A client-supplied status/date or a reassigned task alone is not a completion receipt.
	const recorded = lookup(
		"workLogCompletions",
		workLogCompletionKey(candidate),
	) as CompletedWorkLogItem | undefined;
	if (
		!recorded ||
		recorded.employeeId !== auth.user.id ||
		recorded.source?.kind !== "task" ||
		recorded.source.id !== taskId ||
		recorded.completedAt !== candidate.completedAt ||
		!moduleAllowed(auth, "tasks", recorded.stationId)
	)
		return unconfirmed;
	const completedAt = Date.parse(recorded.completedAt);
	if (!Number.isFinite(completedAt) || completedAt > now) return unconfirmed;

	const config = workLogDepartmentConfig(db, ownDepartment);
	const timeZone = stationTimeZone(settings?.defaultTimezone) || "UTC";
	const workDate = recorded.workDate || stationWall(completedAt, timeZone).date;
	const dateError = workLogDateError(
		workDate,
		config.graceDays,
		timeZone,
		new Date(now),
	);
	if (dateError)
		return {
			kind: "achievement-blocked" as const,
			reason: "date" as const,
			message: dateError,
		};
	const templates = config.templates.map(({ id, title }) => ({ id, title }));
	const selected =
		templateId === undefined && config.templates.length === 1
			? config.templates[0]
			: config.templates.find((template) => template.id === templateId);
	const title =
		typeof task.title === "string" ? task.title.trim().slice(0, 240) : "";
	const source = {
		id: taskId,
		title: title || "المهمة المرتبطة",
		path: "/tasks/" + encodeURIComponent(taskId),
		completedAt: assistantSourceInstant(recorded.completedAt),
	};
	if (!selected)
		return {
			kind: "achievement-template-required" as const,
			source,
			workDate,
			timeZone,
			templates,
		};

	const draft: WorkLogDraftEntry = {
		templateId: selected.id,
		values: {},
		source: { kind: "task", id: taskId },
	};
	const titleField = selected.fields.find(
		(field) =>
			field.id === selected.titleFieldId &&
			field.kind === "text" &&
			!field.managerOnly,
	);
	if (title && titleField && workLogFieldVisible(titleField, draft.values))
		draft.values[titleField.id] = title;
	const missingFields = selected.fields
		.filter(
			(field) =>
				field.required &&
				!field.managerOnly &&
				field.kind !== "duration" &&
				!Object.hasOwn(draft.values, field.id) &&
				workLogFieldVisible(field, draft.values),
		)
		.map((field) => field.label);
	return {
		kind: "achievement-preview" as const,
		source,
		timeZone,
		workDate,
		draft,
		templates,
		template: { id: selected.id, title: selected.title },
		prefilledTitle: Object.keys(draft.values).length ? title : undefined,
		missingFields,
		validationIssue: workLogEntriesError([draft], config.templates),
	};
}
