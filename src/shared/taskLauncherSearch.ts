import type { EditorialTask } from "../types";
import { ENTITY_ID_PATTERN } from "./collections";

export const LAUNCHER_CATALOG_SOURCES = ['episodes', 'guests'] as const;

export const TASK_LAUNCHER_LIMIT = 100;
export const TASK_LAUNCHER_QUERY_LENGTH = 120;
export type TaskLauncherHit = {
	id: string;
	title: string;
	status: EditorialTask["status"];
	assignee: string;
};

export function taskLauncherHit(task: EditorialTask): TaskLauncherHit | null {
	if (
		!task ||
		!ENTITY_ID_PATTERN.test(task.id) ||
		typeof task.title !== "string" ||
		!task.title.trim() ||
		typeof task.status !== "string"
	)
		return null;
	const assignee = task.assigneeName || task.assignedToName;
	return {
		id: task.id,
		title: task.title,
		status: task.status,
		assignee: typeof assignee === "string" ? assignee : "",
	};
}

export const sameTaskLauncherHit = (a: TaskLauncherHit, b: TaskLauncherHit) =>
	a.id === b.id &&
	a.title === b.title &&
	a.status === b.status &&
	a.assignee === b.assignee;
