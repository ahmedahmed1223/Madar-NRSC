import { describe, expect, it } from "vitest";
import { periodRosterCoverage } from "../../src/shared/rosterCoverage";
import type { RosterEntry } from "../../src/shared/roster";

const row = (
	id: string,
	userId: string,
	date: string,
	startTime: string,
	endTime: string,
): RosterEntry => ({
	id,
	userId,
	date,
	startTime,
	endTime,
	shiftLabel: "مخصصة",
	shift: "NIGHT",
	departmentId: "newsroom",
	userName: userId,
});
describe("period roster coverage", () => {
	it("counts minimum simultaneous distinct coverage and subtracts partial approved leave", () => {
		const entries = [
			row("a", "a", "2099-01-04", "22:00", "06:00"),
			row("b", "b", "2099-01-05", "06:00", "10:00"),
			row("c", "a", "2099-01-05", "10:00", "14:00"),
		];
		const result = periodRosterCoverage(
			"2099-01-05",
			"06:00",
			"14:00",
			entries,
			[],
			new Set(["a", "b"]),
		);
		expect(result).toEqual({ planned: 1, available: 1 });
		expect(
			periodRosterCoverage(
				"2099-01-05",
				"06:00",
				"14:00",
				entries,
				[
					{
						userId: "b",
						from: "2099-01-05",
						to: "2099-01-05",
						start: "08:00",
						end: "09:00",
					},
				],
				new Set(["a", "b"]),
			),
		).toEqual({ planned: 1, available: 0 });
	});
	it("includes overnight shifts across midnight and never double-counts one employee", () => {
		const entries = [
			row("a", "a", "2099-01-04", "22:00", "06:00"),
			row("duplicate", "a", "2099-01-05", "01:00", "05:00"),
			row("b", "b", "2099-01-05", "00:00", "06:00"),
		];
		expect(
			periodRosterCoverage(
				"2099-01-05",
				"01:00",
				"05:00",
				entries,
				[],
				new Set(["a", "b"]),
			),
		).toEqual({ planned: 2, available: 2 });
		expect(
			periodRosterCoverage(
				"2099-01-04",
				"22:00",
				"06:00",
				entries,
				[],
				new Set(["a", "b"]),
			),
		).toEqual({ planned: 1, available: 1 });
	});
});
