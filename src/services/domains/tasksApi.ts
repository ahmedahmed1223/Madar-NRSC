import type { EditorialTask, User } from "../../types";
import { canonicalTaskPayload } from "../../shared/canonicalTask";
import { assignmentScope } from "../../shared/assignmentScope";
import { departmentsOf, departmentWorkScope } from "../../shared/departments";
import {
	assignedWorkOnly,
	taskAssigneeId,
	taskAssigneeName,
} from "../../shared/assignedWork";
import { normalizeTaskStatus } from "../../shared/taskWorkflow";
import { newId } from "../../shared/ids";
import { RbacService } from "../rbacService";
import {
	getStored,
	getSnapshot,
	setStored,
	STORAGE_KEYS,
	type ApiDomainDeps,
} from "./storeContext";

/** Assignment mutations retain the public API facade while owning their domain rules. */
export function createTasksApi(deps: ApiDomainDeps) {
	// --- TASKS ---
	function getTasks(): EditorialTask[] {
		return getSnapshot<EditorialTask[]>(STORAGE_KEYS.TASKS, []);
	}

	function saveTask(task: Partial<EditorialTask>, user?: User): EditorialTask {
		const all = getStored<EditorialTask[]>(STORAGE_KEYS.TASKS, []);
		const currentUser = user || deps.getCurrentUser();
		const existingTask = task.id
			? all.find((t) => t.id === task.id)
			: undefined;
		const existingAssignee = taskAssigneeId(existingTask);
		const nextAssignee =
			taskAssigneeId(task) || existingAssignee || currentUser.id;
		const users = deps.getUsers();
		const recipient = users.find((member) => member.id === nextAssignee);
		const settings = deps.getSettings();
		const team =
			RbacService.leadsDepartment(currentUser) &&
			currentUser.role !== "ADMIN" &&
			currentUser.role !== "SUPER_ADMIN"
				? departmentWorkScope(currentUser.id, departmentsOf(settings))
				: null;
		const isInTeam = (id?: string) => {
			const member = users.find((candidate) => candidate.id === id);
			return !!member && !!team?.departmentFor(member);
		};
		const canAssign = team
			? (!existingTask || isInTeam(existingAssignee)) && isInTeam(nextAssignee)
			: RbacService.hasPermission(currentUser, "tasks.create_assign");
		const canCreateOwn =
			!existingTask &&
			settings.taskWorkflow?.allowAssigneeCreateOwn === true &&
			RbacService.hasPermission(currentUser, "tasks.view") &&
			!assignedWorkOnly((permission) =>
				RbacService.hasPermission(currentUser, permission),
			) &&
			nextAssignee === currentUser.id;
		if (
			!canAssign &&
			!canCreateOwn &&
			!(existingAssignee === currentUser.id && nextAssignee === currentUser.id)
		) {
			throw new Error("صلاحياتك لا تسمح بإنشاء المهام أو تعديلها");
		}
		if (nextAssignee !== existingAssignee) {
			const error = assignmentScope(currentUser, settings).errorFor(recipient);
			if (error) throw new Error(error);
		}
		const now = new Date().toISOString();
		const cleanTask = canonicalTaskPayload(task);
		const nextAssigneeName =
			recipient?.fullName ||
			taskAssigneeName(task) ||
			taskAssigneeName(existingTask) ||
			currentUser.fullName;

		if (task.id) {
			const idx = all.findIndex((t) => t.id === task.id);
			if (idx !== -1) {
				const existingClean = canonicalTaskPayload(all[idx]);
				all[idx] = {
					...existingClean,
					...cleanTask,
					status: normalizeTaskStatus(cleanTask.status ?? existingClean.status),
					assigneeId: nextAssignee,
					assigneeName: nextAssigneeName,
				};
				setStored(STORAGE_KEYS.TASKS, all);
				deps.logActivity(
					"تحديث مهمة",
					"TASK",
					task.id,
					all[idx].title,
					`تحديث حالة المهمة إلى: ${all[idx].status}`,
				);
				return all[idx];
			}
		}

		const newTask: EditorialTask = {
			id: task.id || newId("tsk"),
			title: task.title || "مهمة جديدة",
			description: task.description || "",
			assigneeId: nextAssignee,
			assigneeName: nextAssigneeName,
			assigneeAvatar: task.assigneeAvatar,
			creatorId: currentUser.id,
			creatorName: currentUser.fullName,
			priority: task.priority || "MEDIUM",
			status: normalizeTaskStatus(task.status),
			startDate: task.startDate || now,
			dueDate:
				task.dueDate ||
				new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
			reminderOptions: task.reminderOptions,
			recurrence: task.recurrence,
			dependsOnTaskIds: task.dependsOnTaskIds,
			categoryId: task.categoryId,
			departmentId: task.departmentId,
			checklist: task.checklist,
			customFieldValues: task.customFieldValues,
			deliveryNote: task.deliveryNote,
			blockedReason: task.blockedReason,
			relatedEntityType: task.relatedEntityType || "GENERAL",
			relatedEntityId: task.relatedEntityId,
			relatedEntityTitle: task.relatedEntityTitle,
			notes: task.notes || "",
			createdAt: now,
		};

		all.unshift(newTask);
		setStored(STORAGE_KEYS.TASKS, all);
		deps.logActivity(
			"إنشاء مهمة",
			"TASK",
			newTask.id,
			newTask.title,
			`تم إسناد مهمة جديدة إلى ${newTask.assigneeName}`,
		);

		// Assignment notifications are written by the server after accepting the task.

		return newTask;
	}

	function deleteTask(taskId: string, user?: User): void {
		const currentUser = user || deps.getCurrentUser();
		if (
			!RbacService.hasPermission(currentUser, "tasks.create_assign") &&
			!RbacService.leadsDepartment(currentUser)
		) {
			throw new Error("صلاحياتك لا تسمح بحذف المهام");
		}
		const all = getTasks();
		const filtered = all.filter((t) => t.id !== taskId);
		setStored(STORAGE_KEYS.TASKS, filtered);
		deps.logActivity(
			"حذف مهمة",
			"TASK",
			taskId,
			"مهمة محذوفة",
			`قام ${currentUser.fullName} بحذف المهمة.`,
		);
	}

	return { getTasks, saveTask, deleteTask };
}
