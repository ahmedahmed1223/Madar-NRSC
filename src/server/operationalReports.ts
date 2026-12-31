import { taskInAccountScope } from "./accountStationScope";
import { assignedWorkOnly, taskAssigneeId } from "../shared/assignedWork";
import type { EntityRow } from "../shared/collections";
import { stationTimeZone } from "../shared/dates";
import { departmentsOf, findDepartmentId } from "../shared/departments";
import {
	type OperationalWorkRow,
	summarizeOperationalWork,
	summarizeProductionStages,
} from "../shared/operationalReports";
import { parseRecordedTaskInstant, summarizeOperationalTasks } from "../shared/operationalTaskMetrics";
import type { EditorialTask, SystemSettings } from "../types";
import type { AuthContext } from "./auth";
import type { NewsroomDatabase } from "./db";
import { stationGroupsOf, stationsOf } from "../shared/stations";
import { stationWall } from "../shared/stationTime";
import { findUserRole } from "../shared/rbac";
import { cardWorkflowTrack, workflowAccess } from "../shared/workflowAccess";
import type { WorkflowTrack } from "../shared/workflowTracks";
import { moduleAllowed } from "./moduleAccess";
import { stationBindingVisible } from "./policy";
import { taskQueueAges } from "./taskQueueAgeMetrics";
import { evaluateStationTaskWarnings, isStationTaskThresholds } from "../shared/taskReportThresholds";
import {
	DEFAULT_TASK_WORKLOAD_SAMPLE_THRESHOLDS,
	taskWorkloadForecast,
} from "../shared/taskWorkloadForecast";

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
		if (!row.d || row.d.deletedAt || !visible(row) ||
			!taskInAccountScope(auth.user, row.d, (collection, id) => db.getRow(collection, id)?.d)) continue;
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

export function canEditStationTaskThresholds(auth: AuthContext, station: string, settings?: SystemSettings): boolean {
  const stations = stationsOf(settings);
  if (assignedWorkOnly(auth.can) || !auth.can('tasks.view') || !stations.some(row => row.id === station) ||
      !stationBindingVisible(auth, station, settings) || !moduleAllowed(auth, 'tasks', station) ||
      !moduleAllowed(auth, 'reports', station)) return false;
  if (auth.can('system.settings')) return true;
  if (!auth.can('tasks.create_assign')) return false;
  const role = findUserRole(auth.user, auth.roles)?.roleCode ?? auth.user.role;
  if (role === 'MAIN_STATION_MANAGER' && stations.some(row => row.isMain && row.id === auth.user.stationId)) return true;
  if (role !== 'STATION_MANAGER' && role !== 'GENERAL_MANAGER') return false;
  if (auth.user.stationId === station) return true;
  if (role !== 'GENERAL_MANAGER') return false;
  return auth.user.managedStationIds?.includes(station) === true ||
    stationGroupsOf(settings).some(group => auth.user.managedGroupIds?.includes(group.id) && group.stationIds.includes(station));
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
	actor?: AuthContext,
) {
	const settings = db.getRow("settings", "singleton");
	const configuredZone = stationTimeZone(settings?.d.defaultTimezone);
	// No inferred station from current assignee: transfers must not reattribute older work.
	const allStationTasks = db.listCollection("tasks", { stationId: station }).filter(
		(row) => !row.deleted && row.d?.stationId === station,
	);
	const stationTasks = allStationTasks.filter((row) => !row.d.deletedAt);
	const tasks = stationTasks.flatMap((row) => {
		const task = project(row);
		return task ? [{ ...task, id: row.id }] : [];
	});
	const asOf = new Date().toISOString();
	const savedThresholds: unknown = stationsOf(settings?.d).find(row => row.id === station)?.taskWarnings;
	const configured = isStationTaskThresholds(savedThresholds) ? savedThresholds : {};
	const thresholdsValid = savedThresholds === undefined || isStationTaskThresholds(savedThresholds);
	const canEdit = !!actor && !!settings && canEditStationTaskThresholds(actor, station, settings.d);
	const scopeComplete = (aggregateAllowed || canEdit) && stationTasks.length === tasks.length;
	const warnings = evaluateStationTaskWarnings(tasks, asOf, configured, scopeComplete);
	const forecastZone = configuredZone || "UTC";
	const trashedRecordsAffectWindow = allStationTasks.some((row) => {
		if (!row.d.deletedAt) return false;
		const affectsWindow = (value: unknown) => {
			const timestamp = typeof value === "string" ? parseRecordedTaskInstant(value) : null;
			if (timestamp === null) return true;
			const day = stationWall(timestamp, forecastZone).date;
			return from <= day && day <= to;
		};
		if (affectsWindow(row.d.createdAt)) return true;
		if (!Array.isArray(row.d.statusHistory) || row.d.statusHistory.length >= 100) return true;
		return row.d.statusHistory.some((event: { at?: unknown }) => affectsWindow(event?.at));
	});
	const forecast = taskWorkloadForecast(tasks, {
		from,
		to,
		asOf,
		timeZone: configuredZone || "UTC",
		registeredTimeZone: !!configuredZone,
		aggregateAllowed: aggregateAllowed || canEdit,
		thresholdsValid,
		sourceComplete: scopeComplete && !trashedRecordsAffectWindow,
		sampleThresholds: {
			incomingTasks: configured.forecastIncomingMin ?? DEFAULT_TASK_WORKLOAD_SAMPLE_THRESHOLDS.incomingTasks,
			completedTasks: configured.forecastCompletedMin ?? DEFAULT_TASK_WORKLOAD_SAMPLE_THRESHOLDS.completedTasks,
			activeDays: configured.forecastActiveDaysMin ?? DEFAULT_TASK_WORKLOAD_SAMPLE_THRESHOLDS.activeDays,
		},
	});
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
		stationWarnings: {
			thresholds: configured, thresholdsValid, version: settings?.v ?? 0, canEdit, ...warnings,
			forecast,
		},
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
