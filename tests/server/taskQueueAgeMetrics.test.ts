import { describe, expect, it, vi } from "vitest";
import type { EditorialTask } from "../../src/types";
import type { EntityRow } from "../../src/shared/collections";
import type { NewsroomDatabase } from "../../src/server/db";
import { operationalTaskReport } from "../../src/server/operationalReports";
import { summarizeOperationalTasks } from "../../src/shared/operationalTaskMetrics";
import { taskReportWarning } from "../../src/services/taskReportWarning";
import { taskQueueAges } from "../../src/server/taskQueueAgeMetrics";
import { sameTaskExportScope } from "../../src/services/operationalTaskExport";

const asOf = "2026-12-08T11:00:00.000Z";
const time = (seconds: number) =>
	new Date(Date.parse(asOf) - seconds * 1_000).toISOString();
const status = (
	value: NonNullable<EditorialTask["statusHistory"]>[number]["status"],
	at: string,
	byId = "fixture-operator",
) => ({ status: value, at, byId });
function task(
	id: string,
	state: EditorialTask["status"],
	history?: EditorialTask["statusHistory"],
): EditorialTask & { deletedAt?: string } {
	return {
		id,
		title: id,
		stationId: "gaza",
		status: state,
		priority: "NORMAL",
		createdAt: time(86_400),
		blockedReason: "سبب داخلي لا يصل للملخص",
		statusHistory: history,
	};
}

describe("grounded open task queue ages", () => {
	it("separates a documented zero-second current-stage age from an unknown completed duration", () => {
		const row = task("just-entered", "TODO", [status("TODO", asOf)]);
		const result = taskQueueAges([row], asOf);
		expect(result.byStage.TODO).toMatchObject({ total: 1, known: 1, unknown: 0, p50Seconds: 0, p95Seconds: 0 });
		const report = summarizeOperationalTasks([row], { asOf, timeZone: "Asia/Gaza", from: "2026-12-01", to: "2026-12-08", complete: true });
		expect(report.completedTiming.sampleSize).toBe(0);
		expect(report.completedTiming.activeSeconds).toMatchObject({p50:null,p95:null});
	});

	it("uses median and nearest-rank p95 for documented current-stage ages only", () => {
		const waiting = Array.from({ length: 20 }, (_, index) =>
			task("waiting-" + index, "TODO", [status("TODO", time(index * 60))]),
		);
		const result = taskQueueAges(
			[
				...waiting,
				task("reopened-review", "IN_REVIEW", [
					status("COMPLETED", time(600)),
					status("IN_PROGRESS", time(500)),
					status("IN_REVIEW", time(90)),
				]),
				task("reason-update", "BLOCKED", [
					status("IN_PROGRESS", time(240)),
					status("BLOCKED", time(200)),
					status("BLOCKED", time(5)),
				]),
				task("active", "IN_PROGRESS", [status("IN_PROGRESS", time(500))]),
				task("finished", "COMPLETED", [status("COMPLETED", time(20))]),
			],
			asOf,
		);
		expect(result.definition).toMatchObject({
			basis: "current-stage-at-as-of",
			p50: "median",
			p95: "nearest-rank",
			label: expect.stringContaining("الحالة الحالية"),
		});
		expect(result.byStage).toMatchObject({
			TODO: {
				total: 20,
				known: 20,
				unknown: 0,
				p50Seconds: 570,
				p95Seconds: 1080,
			},
			IN_REVIEW: {
				total: 1,
				known: 1,
				unknown: 0,
				p50Seconds: 90,
				p95Seconds: 90,
			},
			BLOCKED: {
				total: 1,
				known: 1,
				unknown: 0,
				p50Seconds: 200,
				p95Seconds: 200,
			},
		});
		expect(Object.keys(result.byStage)).toEqual([
			"TODO",
			"IN_REVIEW",
			"BLOCKED",
		]);
		expect(JSON.stringify(result)).not.toMatch(
			/reopened-review|fixture-operator|سبب داخلي/,
		);
	});

	it("does not extrapolate from creation, incomplete retained history or untrustworthy clocks", () => {
		const samples = [
			task("missing", "BLOCKED"),
			task("future", "BLOCKED", [status("BLOCKED", time(-1))]),
			task("future-duplicate", "BLOCKED", [
				status("BLOCKED", time(1)),
				status("BLOCKED", time(-1)),
			]),
			task("local-clock", "BLOCKED", [
				status("BLOCKED", "2026-12-08T10:30:00"),
			]),
			task("wrong-order", "BLOCKED", [
				status("IN_PROGRESS", time(1)),
				status("BLOCKED", time(9)),
			]),
			task("invalid-date", "BLOCKED", [
				status("BLOCKED", "2026-02-30T10:30:00Z"),
			]),
			task("unknown-author", "BLOCKED", [status("BLOCKED", time(12), " ")]),
			task("wrong-last-state", "BLOCKED", [status("TODO", time(12))]),
			task(
				"truncated",
				"BLOCKED",
				Array.from({ length: 100 }, (_, i) => status("BLOCKED", time(100 - i))),
			),
		];
		expect(taskQueueAges(samples, asOf).byStage.BLOCKED).toMatchObject({
			total: 9,
			known: 0,
			unknown: 9,
			p50Seconds: null,
			p95Seconds: null,
		});
		expect(() => taskQueueAges(samples, "not-an-instant")).toThrow(RangeError);
	});

	it("does not mark suspect history measured in the exception warning while queue age treats it as unknown", () => {
		const samples = [
			task("future-duplicate", "BLOCKED", [
				status("BLOCKED", time(7_200)),
				status("BLOCKED", time(-1)),
			]),
			task("wrong-order", "BLOCKED", [
				status("IN_PROGRESS", time(1)),
				status("BLOCKED", time(7_200)),
			]),
			task("bad-author", "BLOCKED", [
				status("BLOCKED", time(7_200)),
				status("BLOCKED", time(100), " "),
			]),
			task("known-recent", "BLOCKED", [status("BLOCKED", time(60))]),
		];
		const report = summarizeOperationalTasks(samples, {
			asOf,
			timeZone: "Asia/Gaza",
			from: "2026-12-01",
			to: "2026-12-08",
			complete: true,
		});
		const ages = taskQueueAges(samples, asOf);
		expect(ages.byStage.BLOCKED).toMatchObject({
			known: 1,
			unknown: 3,
			p95Seconds: 60,
		});
		expect(
			report.exceptions.rows
				.filter((row) => row.stageEnteredAt !== null)
				.map((row) => row.taskId),
		).toEqual(["known-recent"]);
		expect(taskReportWarning(report, "30")).toMatchObject({
			assessment: "insufficient",
			overdueIds: [],
			knownBlocked: 1,
			unknownBlocked: 3,
		});

		const valid = task("verified-crossing", "BLOCKED", [
			status("IN_PROGRESS", time(8_000)),
			status("BLOCKED", time(7_200)),
			status("BLOCKED", time(100)),
		]);
		const withCrossing = summarizeOperationalTasks([...samples, valid], {
			asOf,
			timeZone: "Asia/Gaza",
			from: "2026-12-01",
			to: "2026-12-08",
			complete: true,
		});
		expect(taskReportWarning(withCrossing, "30")).toMatchObject({
			assessment: "reached",
			overdueIds: ["verified-crossing"],
			knownBlocked: 2,
			unknownBlocked: 3,
		});
	});

	it("measures the complete authorized station projection without raising the 50-row cap or querying per task", () => {
		const fixtureBase = Date.now();
		const past = (seconds: number) =>
			new Date(fixtureBase - seconds * 1_000).toISOString();
		const rows = Array.from({ length: 54 }, (_, i) =>
			task("public-" + i, "BLOCKED", [status("BLOCKED", past(120 + i))]),
		);
		rows.push(
			task("hidden-same-station", "BLOCKED", [status("BLOCKED", past(90_000))]),
		);
		rows.push({ ...task("other-station", "BLOCKED"), stationId: "beirut" });
		rows.push({ ...task("deleted-task", "BLOCKED"), deletedAt: asOf });
		const entities = rows.map(
			(row) => ({ id: row.id, d: row, deleted: false }) as EntityRow,
		);
		const listCollection = vi.fn(() => entities);
		const getRow = vi.fn(() => ({ d: { defaultTimezone: "Asia/Gaza" } }));
		const db = { listCollection, getRow } as unknown as NewsroomDatabase;
		const project = vi.fn((row: EntityRow) =>
			row.id === "hidden-same-station" ? null : row.d,
		);
		const result = operationalTaskReport(db, project, {
			station: "gaza",
			from: "1900-01-01",
			to: "1900-01-01",
		});
		expect(result.report.exceptions.total).toBe(54);
		expect(result.report.exceptions.rows).toHaveLength(50);
		expect(result.queueAges.byStage.BLOCKED).toMatchObject({
			total: 54,
			known: 54,
			unknown: 0,
		});
		expect(result.queueAges.asOf).toBe(result.report.asOf);
		const laterAsOf = new Date(
			Date.parse(result.report.asOf) + 5_000,
		).toISOString();
		const laterAges = taskQueueAges(rows.slice(0, 54), laterAsOf);
		const later = {
			...result,
			report: { ...result.report, asOf: laterAsOf },
			queueAges: laterAges,
		};
		expect(later.queueAges.byStage.BLOCKED.p95Seconds).toBeGreaterThan(
			result.queueAges.byStage.BLOCKED.p95Seconds!,
		);
		expect(sameTaskExportScope(result, later)).toBe(true);
		// Updating just one timestamp does not represent a single reviewed snapshot.
		expect(
			sameTaskExportScope(result, { ...result, queueAges: laterAges }),
		).toBe(false);
		expect(JSON.stringify(result)).not.toMatch(
			/hidden-same-station|other-station|deleted-task/,
		);
		expect(listCollection.mock.calls).toHaveLength(1);
		expect(getRow.mock.calls).toHaveLength(1);
		expect(project.mock.calls).toHaveLength(55);
	});
});
