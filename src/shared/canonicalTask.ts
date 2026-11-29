import type { EditorialTask } from "../types";
import { taskAssigneeId } from "./assignedWork";

/** Normalize incoming task writes while retaining compatibility with old clients/imports. */
export function canonicalTaskPayload<T extends Partial<EditorialTask>>(
	task: T,
): T {
	const {
		assignedToId: _legacyId,
		assignedToName: _legacyName,
		...canonical
	} = task;
	const id = taskAssigneeId(task);
	const name = task.assigneeName || task.assignedToName;
	return {
		...canonical,
		...(id ? { assigneeId: id } : {}),
		...(name ? { assigneeName: name } : {}),
		...(task.status === "DONE" ? { status: "COMPLETED" } : {}),
	} as T;
}
