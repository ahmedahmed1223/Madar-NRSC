import type { AuthContext } from "./auth";
import type { NewsroomDatabase } from "./db";
import type { EntityRow } from "../shared/collections";
import { departmentsOf, findDepartmentId } from "../shared/departments";
import { taskAssigneeId } from "../shared/assignedWork";
import {
	summarizeOperationalWork,
	type OperationalWorkRow,
} from "../shared/operationalReports";

export function operationalReport(
	db: NewsroomDatabase,
	auth: AuthContext,
	visible: (row: EntityRow) => boolean,
	filters: { days: string; category: string; department: string },
) {
	const settings = db.getRow("settings", "singleton")?.d;
	const departments = departmentsOf(settings);
	const users = new Map(
		db.listCollection("users").map((row) => [row.id, row.d]),
	);
	const departmentFor = (id: string | undefined) => {
		const user = id ? users.get(id) : undefined;
		return user
			? findDepartmentId(user, departments) || user.departmentId || ""
			: "";
	};
	const rows: OperationalWorkRow[] = [];
	for (const row of db.listCollection("tasks")) {
		if (!row.d || row.d.deletedAt || !visible(row)) continue;
		const task = row.d;
		rows.push({
			id: `task:${row.id}`,
			category: `task:${task.categoryId || ""}`,
			departmentId: task.departmentId || departmentFor(taskAssigneeId(task)),
			status: task.status,
			start: task.execution?.startedAt,
			end: task.completedAt,
			due: task.dueDate,
			createdAt: task.createdAt,
			blockedReason: task.blockedReason,
		});
	}
	for (const row of db.listCollection("productionCards")) {
		if (!row.d || row.d.deletedAt || !visible(row)) continue;
		for (const step of row.d.steps || [])
			rows.push({
				id: `step:${row.id}:${step.id}`,
				category: `step:${step.type}`,
				departmentId: step.departmentId || departmentFor(step.assigneeId),
				status: step.status,
				start: step.startedAt,
				end: step.doneAt,
				due: step.dueAt,
				createdAt: row.d.createdAt,
				blockedReason: step.blockedReason,
			});
	}
	const cutoff = filters.days
		? Date.now() - Number(filters.days) * 86400000
		: -Infinity;
	const filtered = rows.filter(
		(row) =>
			(!filters.category || row.category === filters.category) &&
			(!filters.department || row.departmentId === filters.department) &&
			(!filters.days ||
				Date.parse(
					(["COMPLETED", "DONE"].includes(row.status)
						? row.end
						: row.createdAt) || "",
				) >= cutoff),
	);
	return {
		summary: summarizeOperationalWork(filtered),
		departmentIds: [
			...new Set(rows.map((row) => row.departmentId).filter(Boolean)),
		],
		categoryIds: [...new Set(rows.map((row) => row.category))],
		complete: true as const,
	};
}
