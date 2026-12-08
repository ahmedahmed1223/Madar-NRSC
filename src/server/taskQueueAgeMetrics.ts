import type { EditorialTask } from "../types";
import { ENTITY_ID_PATTERN } from "../shared/collections";
import {
	parseRecordedTaskInstant,
	recordedCurrentTaskStageEntry,
	taskSamplePercentiles,
} from "../shared/operationalTaskMetrics";

const labels = {
	TODO: "العمر في حالة مطلوبة",
	IN_REVIEW: "العمر في حالة قيد المراجعة",
	BLOCKED: "العمر في حالة متوقفة",
} as const;
type QueueStage = keyof typeof labels;
type QueueTask = Pick<EditorialTask, "id" | "status" | "statusHistory"> & {
	deletedAt?: string | null;
};

/** The caller supplies today's authorized task projection, never a database or candidate queue slice. */
export function taskQueueAges(tasks: readonly QueueTask[], asOf: string) {
	const at = parseRecordedTaskInstant(asOf);
	if (at === null)
		throw new RangeError("Expected an explicit report as-of instant");
	const samples = {
		TODO: { total: 0, ages: [] as number[] },
		IN_REVIEW: { total: 0, ages: [] as number[] },
		BLOCKED: { total: 0, ages: [] as number[] },
	};
	const seen = new Set<string>();
	for (const task of tasks) {
		if (
			task.deletedAt ||
			typeof task.id !== "string" ||
			!ENTITY_ID_PATTERN.test(task.id) ||
			task.id === "." ||
			task.id === ".." ||
			seen.has(task.id)
		)
			continue;
		seen.add(task.id);
		const stage = task.status;
		if (stage !== "TODO" && stage !== "IN_REVIEW" && stage !== "BLOCKED")
			continue;
		const bucket = samples[stage];
		bucket.total++;
		const entry = recordedCurrentTaskStageEntry(task, stage, at);
		if (entry) bucket.ages.push(Math.floor((at - entry.timestamp) / 1_000));
	}
	const summarize = (stage: QueueStage) => {
		const { total, ages } = samples[stage];
		const { p50, p95 } = taskSamplePercentiles(ages);
		return {
			label: labels[stage],
			total,
			known: ages.length,
			unknown: total - ages.length,
			p50Seconds: p50,
			p95Seconds: p95,
		};
	};
	return {
		asOf,
		definition: {
			label: "العمر في الحالة الحالية للمهام المفتوحة",
			note: "مدة من آخر دخول موثّق للحالة حتى وقت التقرير؛ ليست زمن انتظار تراكميًا ولا وقت عمل فعليًا. فترة التقرير تخصّ مدد المهام المكتملة فقط.",
			basis: "current-stage-at-as-of",
			p50: "median",
			p95: "nearest-rank",
		} as const,
		byStage: {
			TODO: summarize("TODO"),
			IN_REVIEW: summarize("IN_REVIEW"),
			BLOCKED: summarize("BLOCKED"),
		},
	};
}
