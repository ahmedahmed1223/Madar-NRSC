import { expect, it } from "vitest";
import { summarizeOperationalWork } from "../src/shared/operationalReports";
it("uses actual start/finish times and only known completed deadlines for rates", () => {
	const result = summarizeOperationalWork([
		{
			id: "1",
			category: "a",
			departmentId: "",
			status: "COMPLETED",
			start: "2026-11-01T10:00:00Z",
			end: "2026-11-01T11:00:00Z",
			due: "2026-11-01T12:00:00Z",
		},
		{
			id: "2",
			category: "a",
			departmentId: "",
			status: "COMPLETED",
			end: "2026-11-01T13:00:00Z",
			due: "2026-11-01T12:00:00Z",
		},
		{
			id: "3",
			category: "b",
			departmentId: "",
			status: "BLOCKED",
			blockedReason: "انتظار مادة",
		},
	]);
	expect(result.meanMinutes).toBe(60);
	expect(result.timedCount).toBe(1);
	expect(result.onTimeRate).toBe(50);
	expect(result.blockedReasons).toEqual([{ name: "انتظار مادة", count: 1 }]);
});

it("does not invent zero averages or perfect deadline rates for missing or invalid times", () => {
	const result = summarizeOperationalWork([
		{
			id: "1",
			category: "a",
			departmentId: "",
			status: "DONE",
			start: "2026-11-01T12:00:00Z",
			end: "2026-11-01T11:00:00Z",
		},
		{
			id: "2",
			category: "a",
			departmentId: "",
			status: "COMPLETED",
			end: "invalid",
			due: "invalid",
		},
	]);
	expect(result.completed).toBe(2);
	expect(result.meanMinutes).toBeNull();
	expect(result.onTimeRate).toBeNull();
	expect(result.timedCount).toBe(0);
	expect(result.deadlineCount).toBe(0);
});
