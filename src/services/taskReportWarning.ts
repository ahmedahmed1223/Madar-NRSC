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
	return Date.parse(value);
}

/** Never extrapolates from missing times or returns any row outside the reviewed report. */
export function taskReportWarning(
	report: Pick<
		TaskReportData["report"],
		"asOf" | "exceptions" | "sourceComplete"
	>,
	choice: string,
) {
	if (!Object.hasOwn(blockageThresholds, choice)) return null;
	const asOf = signedInstant(report.asOf);
	if (!Number.isFinite(asOf)) return null;
	const elapsedMin = Number(choice);
	const overdueIds: string[] = [];
	let unknownBlocked = 0;
	for (const row of report.exceptions.rows) {
		if (row.stage !== "BLOCKED" || !row.flags.includes("blocked")) continue;
		const entered = signedInstant(row.stageEnteredAt);
		if (!Number.isFinite(entered) || entered > asOf) unknownBlocked++;
		else if (asOf - entered >= elapsedMin * 60_000) overdueIds.push(row.taskId);
	}
	return {
		overdueIds,
		unknownBlocked,
		coverageLimited:
			!report.sourceComplete ||
			report.exceptions.total > report.exceptions.rows.length,
	};
}
