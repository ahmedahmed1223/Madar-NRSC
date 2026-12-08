import { afterEach, describe, expect, it, vi } from "vitest";
import { loadOperationalTaskReport } from "../../src/services/operationalTaskReport";

const filter = { station: "gaza", from: "2026-01-01", to: "2026-01-31" };
const report = {
	unit: "tasks",
	completedTiming: { from: filter.from, to: filter.to },
};
const scope = {
	stationId: filter.station,
	attribution: "explicit-task-station-only",
};
const json = (data: unknown) =>
	new Response(JSON.stringify({ data }), {
		headers: { "content-type": "application/json" },
	});

afterEach(() => vi.unstubAllGlobals());

describe("task report transport", () => {
	it("requests one exact station and date range through the session transport", async () => {
		const fetch = vi.fn(async () => json({ scope, report }));
		vi.stubGlobal("fetch", fetch);
		const controller = new AbortController();
		await expect(
			loadOperationalTaskReport(filter, controller.signal),
		).resolves.toEqual({ scope, report });
		expect(fetch).toHaveBeenCalledWith(
			"/api/v1/data/operational-task-summary?station=gaza&from=2026-01-01&to=2026-01-31",
			expect.objectContaining({
				credentials: "same-origin",
				signal: controller.signal,
			}),
		);
	});

	it("never accepts an echo belonging to a different scope, date window or type", async () => {
		const replies = [
			{ scope: { ...scope, stationId: "beirut" }, report },
			{ scope, report: { ...report, unit: "mixed" } },
			{
				scope,
				report: {
					...report,
					completedTiming: { from: "2026-01-02", to: filter.to },
				},
			},
		];
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => json(replies.shift())),
		);
		for (let i = 0; i < 3; i++)
			await expect(loadOperationalTaskReport(filter)).rejects.toThrow();
	});
});
