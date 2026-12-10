import { createHash } from "node:crypto";
import { taskAssigneeId } from "../shared/assignedWork";
import {
	type Department,
	departmentHead,
	findDepartmentId,
} from "../shared/departments";
import type { EditorialTask, User } from "../types";

export const taskEscalationNoticeId = (
	taskId: string,
	dueDate: string | undefined,
	recipientId: string,
) =>
	"sla-" +
	createHash("sha256")
		.update(taskId + ":" + dueDate + ":" + recipientId)
		.digest("hex")
		.slice(0, 32);
export const taskEscalationNoticeKey = (id: string) => "task-escalation:" + id;

export function taskEscalationContext(
	task: EditorialTask,
	departments: readonly Department[],
	getUser: (id: string) => User | undefined,
) {
	const assigneeId = taskAssigneeId(task);
	const assignee = assigneeId ? getUser(assigneeId) : undefined;
	const departmentId =
		task.departmentId || (assignee && findDepartmentId(assignee, departments));
	return {
		override: departments.find((department) => department.id === departmentId)
			?.taskEscalationMinutes,
		head: departmentHead(departmentId, departments),
		station: task.stationId || assignee?.stationId,
	};
}

export function isTaskEscalationRecipient(
	user: User,
	scope: ReturnType<typeof taskEscalationContext>,
) {
	return (
		scope.head === user.id ||
		(user.role === "STATION_MANAGER" &&
			!!user.stationId &&
			user.stationId === scope.station)
	);
}
