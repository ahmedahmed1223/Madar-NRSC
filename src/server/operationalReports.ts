import { assignedWorkOnly, taskAssigneeId } from "../shared/assignedWork";
import type { EntityRow } from "../shared/collections";
import { stationTimeZone } from "../shared/dates";
import { departmentsOf, findDepartmentId } from "../shared/departments";
import {
	type OperationalWorkRow,
	summarizeOperationalWork,
	summarizeProductionStages,
} from "../shared/operationalReports";
import { summarizeOperationalTasks } from "../shared/operationalTaskMetrics";
import type { EditorialTask } from "../types";
import type { AuthContext } from "./auth";
import type { NewsroomDatabase } from "./db";
import { stationsOf } from "../shared/stations";
import { cardWorkflowTrack, workflowAccess } from "../shared/workflowAccess";
import type { WorkflowTrack } from "../shared/workflowTracks";
import { moduleAllowed } from "./moduleAccess";
import { stationBindingVisible } from "./policy";
import { taskQueueAges } from "./taskQueueAgeMetrics";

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
	const rows: (OperationalWorkRow & {
		productionStage?: { identity: string; track: WorkflowTrack };
	})[] = [];
	const stations = new Set(stationsOf(settings).map((station) => station.id));
	const legacy = {
		view: auth.can("cards.view"),
		manage: auth.can("cards.manage"),
		work: auth.can("cards.work"),
	};
	const assignedOnly = assignedWorkOnly(auth.can);
	const canReadTrack = (track: WorkflowTrack) =>
		workflowAccess(auth.user, track, legacy).view;
	const allowedStageStation = new Set(
		[...stations].filter(
			(station) =>
				stationBindingVisible(auth, station, settings) &&
				moduleAllowed(auth, "assignments", station) &&
				moduleAllowed(auth, "reports", station),
		),
	);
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
		const track = cardWorkflowTrack(row.d);
		if (!canReadTrack(track)) continue;
		const seen = new Set<string>();
		for (const step of row.d.steps || []) {
			// A readable card can still contain steps from another station or workflow track.
			if (
				typeof step?.id !== "string" ||
				!step.id ||
				seen.has(step.id) ||
				!allowedStageStation.has(step.stationId) ||
				(step.executionTrack && !canReadTrack(step.executionTrack)) ||
				(assignedOnly && step.assigneeId !== auth.user.id)
			)
				continue;
			seen.add(step.id);
			rows.push({
				id: `step:${row.id}:${step.id}`,
				productionStage: { identity: JSON.stringify([row.id, step.id]), track },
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
		productionStages: summarizeProductionStages(
			filtered.flatMap((row) =>
				row.productionStage
					? [{ ...row.productionStage, status: row.status }]
					: [],
			),
		),
		departmentIds: [
			...new Set(rows.map((row) => row.departmentId).filter(Boolean)),
		],
		categoryIds: [...new Set(rows.map((row) => row.category))],
		complete: true as const,
	};
}

export interface TaskOperationalFilter {
	station: string;
	from: string;
	to: string;
}

/** Task-only projection for a station already selected and authorized by SyncService. */
export function operationalTaskReport(
	db: NewsroomDatabase,
	project: (row: EntityRow) => EditorialTask | null,
	{ station, from, to }: TaskOperationalFilter,
	aggregateAllowed = false,
) {
	const configuredZone = stationTimeZone(
		db.getRow("settings", "singleton")?.d.defaultTimezone,
	);
	const tasks = db.listCollection("tasks").flatMap((row) => {
		// No inferred station from current assignee: transfers must not reattribute older work.
		if (row.deleted || row.d?.stationId !== station || row.d.deletedAt)
			return [];
		const task = project(row);
		return task ? [{ ...task, id: row.id }] : [];
	});
	const asOf = new Date().toISOString();
	return {
		scope: {
			stationId: station,
			attribution: "explicit-task-station-only" as const,
			timeZoneSource: configuredZone
				? ("system" as const)
				: ("utc-fallback" as const),
		},
		// The report and its queue ages share one clock; exports require a matching snapshot.
		queueAges: taskQueueAges(tasks, asOf),
		report: summarizeOperationalTasks(tasks, {
			asOf,
			timeZone: configuredZone || "UTC",
			from,
			to,
			complete: true,
			historicalScope: {
				aggregateAllowed,
				registeredTimeZone: !!configuredZone,
			},
		}),
	};
}
