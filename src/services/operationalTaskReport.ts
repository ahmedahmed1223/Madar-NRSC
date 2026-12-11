import type { taskQueueAges } from "../server/taskQueueAgeMetrics";
import type { operationalTaskReport } from "../server/operationalReports";
import type { StationTaskThresholds } from "../shared/taskReportThresholds";
import type { summarizeOperationalTasks } from "../shared/operationalTaskMetrics";
import { apiFetch } from "./http";

export interface TaskReportFilter {
	station: string;
	from: string;
	to: string;
}

export interface TaskReportData {
	scope: {
		stationId: string;
		attribution: "explicit-task-station-only";
		timeZoneSource: "system" | "utc-fallback";
	};
	report: ReturnType<typeof summarizeOperationalTasks>;
	queueAges?: ReturnType<typeof taskQueueAges>;
	stationWarnings?: ReturnType<typeof operationalTaskReport>["stationWarnings"];
}

export async function saveStationTaskThresholds(
	station: string,
	version: number,
	thresholds: StationTaskThresholds,
) {
	await apiFetch("/api/v1/operational-task-warnings/" + encodeURIComponent(station), {
		method: "PUT", json: { expectedVersion: version, thresholds },
	});
}

export async function loadOperationalTaskReport(
	{ station, from, to }: TaskReportFilter,
	signal?: AbortSignal,
): Promise<TaskReportData> {
	const query = new URLSearchParams({ station, from, to });
	const payload = await apiFetch<{ data: TaskReportData }>(
		`/api/v1/data/operational-task-summary?${query}`,
		{ signal },
	);
	const data = payload?.data;
	if (
		!data ||
		data.scope?.stationId !== station ||
		data.scope?.attribution !== "explicit-task-station-only" ||
		data.report?.unit !== "tasks" ||
		data.report.completedTiming?.from !== from ||
		data.report.completedTiming?.to !== to
	)
		throw new Error("وصل تقرير لا يطابق المحطة والفترة المحددتين.");
	return data;
}
