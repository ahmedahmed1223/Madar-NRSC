import type { EditorialTask } from "../types";
import { ENTITY_ID_PATTERN } from "./collections";

export const LAUNCHER_CATALOG_SOURCES = ['episodes', 'guests'] as const;

export const EXTENDED_LAUNCHER_SOURCES = {
  bulletins: { group: 'النشرات', screen: 'bulletins' },
  productionCards: { group: 'التكليفات', screen: 'cards' },
  media: { group: 'الوسائط', screen: 'media' },
} as const;
export type ExtendedLauncherSource = keyof typeof EXTENDED_LAUNCHER_SOURCES;
export type ExtendedLauncherHit = { id: string; title: string };
export type ExtendedLauncherResults = { hits: ExtendedLauncherHit[]; incomplete: boolean };
export const EXTENDED_LAUNCHER_RESULT_LIMIT = 40;

export function isExtendedLauncherSource(value: unknown): value is ExtendedLauncherSource {
  return typeof value === 'string' && Object.hasOwn(EXTENDED_LAUNCHER_SOURCES, value);
}

export const TASK_LAUNCHER_LIMIT = 100;
export const TASK_LAUNCHER_QUERY_LENGTH = 120;
export type TaskLauncherHit = {
	id: string;
	title: string;
	status: EditorialTask["status"];
	assignee: string;
};

export function taskLauncherHit(task: Pick<EditorialTask, 'id' | 'title' | 'status' | 'assigneeName' | 'assignedToName'>): TaskLauncherHit | null {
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
