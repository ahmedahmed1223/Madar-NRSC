import type { TaskReportData } from "./operationalTaskReport";

export const blockageThresholds = {
	"30": "٣٠ دقيقة",
	"120": "ساعتان",
	"1440": "٢٤ ساعة",
} as const;

function signedInstant(value: string | null): number {
	if (
		!value ||
		!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/i.test(
			value,
		)
	)
		return NaN;
	const day = value.slice(0, 10);
	const midnight = Date.parse(day);
	if (
		!Number.isFinite(midnight) ||
		new Date(midnight).toISOString().slice(0, 10) !== day ||
		Number(value.slice(11, 13)) > 23
	)
		return NaN;
	return Date.parse(value);
}

/** Observed threshold only. A verified crossing survives partial coverage; an all-clear does not. */
export function taskReportWarning(
	report: Pick<
		TaskReportData["report"],
		"asOf" | "exceptions" | "sourceComplete"
	>,
	choice: string,
) {
	if (!Object.hasOwn(blockageThresholds, choice)) return null;
	const asOf = signedInstant(report.asOf);

	const elapsedMin = Number(choice);
	const overdueIds: string[] = [];
	const coverageLimited =
		!report.sourceComplete ||
		report.exceptions.total !== report.exceptions.rows.length;
	let knownBlocked = 0;
	let unknownBlocked = 0;
	for (const row of report.exceptions.rows) {
		if (row.stage !== "BLOCKED" || !row.flags.includes("blocked")) continue;
		const entered = signedInstant(row.stageEnteredAt);
		if (!Number.isFinite(asOf) || !Number.isFinite(entered) || entered > asOf)
			unknownBlocked++;
		else {
			knownBlocked++;
			if (asOf - entered >= elapsedMin * 60_000) overdueIds.push(row.taskId);
		}
	}
	const assessment =
		overdueIds.length > 0
			? "reached"
			: unknownBlocked > 0 || coverageLimited || !Number.isFinite(asOf)
				? "insufficient"
				: knownBlocked > 0
					? "below-threshold"
					: "no-blocked";
	return {
		assessment,
		overdueIds,
		knownBlocked,
		unknownBlocked,
		coverageLimited,
	};
}
