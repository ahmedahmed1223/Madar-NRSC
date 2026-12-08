import { STEP_STATUSES, type StepStatus } from "./productionCards";
import { WORKFLOW_TRACKS, type WorkflowTrack } from "./workflowTracks";

export interface OperationalWorkRow {
	id: string;
	category: string;
	departmentId: string;
	status: string;
	start?: string;
	end?: string;
	due?: string;
	createdAt?: string;
	blockedReason?: string;
}
const instant = (value?: string) => (value ? Date.parse(value) : NaN);
export function summarizeOperationalWork(rows: OperationalWorkRow[]) {
	const completed = rows.filter(
		(row) => row.status === "COMPLETED" || row.status === "DONE",
	);
	const durations = completed
		.map((row) => (instant(row.end) - instant(row.start)) / 60000)
		.filter((value) => Number.isFinite(value) && value >= 0);
	const deadlineRows = completed.filter(
		(row) =>
			Number.isFinite(instant(row.end)) && Number.isFinite(instant(row.due)),
	);
	const group = (values: string[]) =>
		[
			...values.reduce(
				(map, value) => map.set(value, (map.get(value) || 0) + 1),
				new Map<string, number>(),
			),
		]
			.map(([name, count]) => ({ name, count }))
			.sort((a, b) => b.count - a.count);
	return {
		total: rows.length,
		completed: completed.length,
		meanMinutes: durations.length
			? durations.reduce((sum, value) => sum + value, 0) / durations.length
			: null,
		timedCount: durations.length,
		deadlineCount: deadlineRows.length,
		onTimeRate: deadlineRows.length
			? (100 *
					deadlineRows.filter((row) => instant(row.end) <= instant(row.due))
						.length) /
				deadlineRows.length
			: null,
		blockedReasons: group(
			rows
				.filter((row) => row.status === "BLOCKED")
				.map((row) => row.blockedReason?.trim() || "سبب غير موثق"),
		),
		categories: group(rows.map((row) => row.category)),
	};
}

/** Report domain metadata for production steps only; never serialize identity or station. */
export function summarizeProductionStages(
	rows: readonly {
		identity: string;
		track: WorkflowTrack;
		status: string;
	}[],
) {
	const seen = new Set<string>();
	const counts = new Map<WorkflowTrack, Map<StepStatus | "UNKNOWN", number>>();
	for (const { identity, track, status } of rows) {
		if (seen.has(identity)) continue;
		seen.add(identity);
		const stage =
			STEP_STATUSES.find((option) => option.id === status)?.id ?? "UNKNOWN";
		const bucket =
			counts.get(track) ?? new Map<StepStatus | "UNKNOWN", number>();
		bucket.set(stage, (bucket.get(stage) ?? 0) + 1);
		counts.set(track, bucket);
	}
	return {
		unit: "production-steps" as const,
		tracks: WORKFLOW_TRACKS.flatMap((track) => {
			const bucket = counts.get(track);
			if (!bucket) return [];
			const stages = [
				...STEP_STATUSES.map((option) => option.id),
				"UNKNOWN" as const,
			].flatMap((stage) => {
				const count = bucket.get(stage);
				return count ? [{ stage, count }] : [];
			});
			return [
				{
					track,
					stages,
					total: stages.reduce((total, item) => total + item.count, 0),
				},
			];
		}),
	};
}

export type ProductionStagesReport = ReturnType<
	typeof summarizeProductionStages
>;
