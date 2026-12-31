import { describe, expect, it } from "vitest";
import {
	buildWorkCalendar,
	dayWorkload,
	calendarEventOnDay,
	workCalendarDays,
	workCalendarIcs,
	type WorkCalendarAccess,
	type WorkCalendarData,
	type WorkCalendarEvent,
} from "../../src/shared/workCalendar";
import { canOpenScreen } from "../../src/shared/screens";
import { NAV_SECTIONS } from "../../src/shared/navigation";
it("counts estimated time against merged shift windows", () => {
	const shift = { kind: 'roster', assigneeId: 'a', start: '2026-01-01T08:00:00Z', end: '2026-01-01T14:00:00Z' } as WorkCalendarEvent;
	const tasks = (n: number, estimateMinutes: number) => Array.from({ length: n }, () => ({ kind: 'tasks', estimateMinutes } as WorkCalendarEvent));
	expect(dayWorkload([shift, ...tasks(6, 10)])).toMatchObject({ minutes: 60, capacity: 360, excess: 0, percent: 17 });
	expect(dayWorkload([shift, shift, ...tasks(2, 240)])).toMatchObject({ minutes: 480, capacity: 360, excess: 120, percent: 133 });
});
it("splits a night shift at station midnight without counting hours twice", () => {
	const night = { kind: 'roster', assigneeId: 'a', start: '2026-01-01T19:00:00Z', end: '2026-01-02T03:00:00Z' } as WorkCalendarEvent;
	expect(dayWorkload([night], '2026-01-01', 'Asia/Riyadh').capacity).toBe(120);
	expect(dayWorkload([night], '2026-01-02', 'Asia/Riyadh').capacity).toBe(360);
});
const access: WorkCalendarAccess = {
	userId: "me",
	assignedOnly: false,
	canOpen: () => true,
	scope: "personal",
	timezone: "Asia/Hebron",
};
const empty: WorkCalendarData = {
	tasks: [],
	personalTasks: [],
	cards: [],
	requests: [],
	roster: [],
	bookings: [],
};
const task = (id: string, assigneeId: string) =>
	({
		id,
		title: id,
		assigneeId,
		dueDate: "2026-11-29",
		departmentId: "montage",
		status: "TODO",
		priority: "NORMAL",
	}) as WorkCalendarData["tasks"][number];
const event: WorkCalendarEvent = {
	id: "test",
	title: "عنوان",
	kind: "tasks",
	start: "2026-11-28T22:30:00Z",
	allDay: false,
	status: "TODO",
	completed: false,
	path: "/tasks/test",
};
describe("work calendar boundaries", () => {
	it("uses the custom duty hours across the station's midnight", () => {
		const [shift] = buildWorkCalendar({
			...empty,
			roster: [{ id: "custom", date: "2026-11-29", departmentId: "montage",
				shift: "NIGHT", userId: "me", userName: "ليان", startTime: "21:30", endTime: "04:15",
				shiftLabel: "وردية التغطية", generatedFrom: "plan" }],
		}, access);
		expect(shift.title).toContain("وردية التغطية");
		expect(Date.parse(shift.start)).toBe(Date.parse("2026-11-29T19:30:00Z"));
		expect(Date.parse(shift.end!)).toBe(Date.parse("2026-11-30T02:15:00Z"));
		expect(calendarEventOnDay(shift, "2026-11-30", access.timezone)).toBe(true);
	});
	it("opens in Work for an assigned-only role without opening source screens", () => {
		expect(NAV_SECTIONS.work.items).toContain("work-calendar");
		expect(
			canOpenScreen("work-calendar", { screens: ["tasks"] }, () => false),
		).toBe(true);
		expect(canOpenScreen("cards", { screens: ["tasks"] }, () => false)).toBe(
			false,
		);
	});
	it("restricts assigned-only scope even if department mode is injected", () => {
		const result = buildWorkCalendar(
			{ ...empty, tasks: [task("mine", "me"), task("other", "them")] },
			{
				...access,
				assignedOnly: true,
				scope: "department",
				departmentId: "montage",
			},
		);
		expect(result.map((e) => e.title)).toEqual(["mine"]);
	});
	it("excludes disabled sources, deleted records and another owner personal task", () => {
		expect(
			buildWorkCalendar(
				{ ...empty, tasks: [task("mine", "me")] },
				{ ...access, canOpen: () => false },
			),
		).toEqual([]);
		const data = {
			...empty,
			tasks: [{ ...task("deleted", "me"), deletedAt: "now" }],
			personalTasks: [
				{
					id: "private",
					ownerId: "them",
					title: "secret",
					dueAt: "2026-11-29T10:00:00Z",
					completed: false,
				},
			],
		} as unknown as WorkCalendarData;
		expect(buildWorkCalendar(data, access)).toEqual([]);
	});
	it("department scope shows only visible department items and never personal tasks", () => {
		const result = buildWorkCalendar(
			{
				...empty,
				tasks: [
					task("visible", "them"),
					{ ...task("outside", "them"), departmentId: "news" },
				],
			},
			{ ...access, scope: "department", departmentId: "montage" },
		);
		expect(result.map((e) => e.title)).toEqual(["visible"]);
	});
	it("attributes visible bookings and card steps to the visible assignee department", () => {
		const data = {
			...empty,
			users: [{ id: "them", departmentId: "montage" }],
			bookings: [
				{
					id: "b",
					title: "room",
					start: "2026-11-29T08:00:00Z",
					end: "2026-11-29T09:00:00Z",
					assigneeId: "them",
					status: "CONFIRMED",
				},
			],
			cards: [
				{
					id: "c",
					title: "card",
					status: "OPEN",
					steps: [
						{
							id: "s",
							title: "step",
							type: "edit",
							status: "TODO",
							assigneeId: "them",
							dueAt: "2026-11-29T08:00:00Z",
						},
					],
				},
			],
		} as unknown as WorkCalendarData;
		expect(
			buildWorkCalendar(data, {
				...access,
				scope: "department",
				departmentId: "montage",
			})
				.map((e) => e.kind)
				.sort(),
		).toEqual(["bookings", "cards"]);
	});
});
describe("station calendar time and export", () => {
	it("starts every week and month grid on Saturday across year boundaries", () => {
		expect(workCalendarDays("2026-01-01", "week")).toEqual([
			"2025-12-27",
			"2025-12-28",
			"2025-12-29",
			"2025-12-30",
			"2025-12-31",
			"2026-01-01",
			"2026-01-02",
		]);
		expect(workCalendarDays("2026-02-17", "month")).toHaveLength(35);
		expect(workCalendarDays("2026-02-17", "month")[0]).toBe("2026-01-31");
	});
	it("groups instants using station day, preserves plain due dates", () => {
		expect(calendarEventOnDay(event, "2026-11-29", "Asia/Hebron")).toBe(true);
		expect(calendarEventOnDay(event, "2026-11-28", "Asia/Hebron")).toBe(false);
		expect(
			calendarEventOnDay(
				{ ...event, start: "2026-11-29", allDay: true },
				"2026-11-29",
				"America/Los_Angeles",
			),
		).toBe(true);
	});
	it("keeps overnight shifts through the station next day, excludes exact end midnight", () => {
		const shift = buildWorkCalendar(
			{
				...empty,
				roster: [
					{
						id: "r",
						date: "2026-11-29",
						userId: "me",
						userName: "me",
						departmentId: "montage",
						shift: "NIGHT",
					},
				],
			},
			access,
		)[0];
		expect(shift.start).toBe("2026-11-29T20:00:00.000Z");
		expect(shift.end).toBe("2026-11-30T04:00:00.000Z");
		expect(calendarEventOnDay(shift, "2026-11-30", access.timezone)).toBe(true);
		expect(
			calendarEventOnDay(
				{
					...event,
					start: "2026-11-29T20:00:00Z",
					end: "2026-11-29T22:00:00Z",
				},
				"2026-11-30",
				access.timezone,
			),
		).toBe(false);
	});
	it("escapes injection, folds Arabic octets and emits only public summary fields", () => {
		const text = workCalendarIcs(
			[
				{
					...event,
					title: "عنوان طويل".repeat(30) + "\r\nATTENDEE:evil@example.com",
					path: "/private",
				},
			],
			new Date("2026-11-29T00:00:00Z"),
		);
		expect(text).toContain("DTSTART:20261128T223000Z");
		expect(text).not.toContain("\r\nATTENDEE:");
		expect(text).not.toContain("/private");
		expect(
			text
				.split("\r\n")
				.every((line) => new TextEncoder().encode(line).length <= 75),
		).toBe(true);
		expect(
			workCalendarIcs([{ ...event, start: "2026-12-31", allDay: true }]),
		).toContain("DTEND;VALUE=DATE:20270101");
	});
});

it('detects only explicit overlapping timed editorial and booking commitments, not deadlines or shift attendance', async () => {
  const { editorialCalendarConflicts } = await import('../../src/shared/workCalendar');
  const event=(id:string,kind:WorkCalendarEvent['kind'],start:string,end:string,extra:Partial<WorkCalendarEvent>={})=>({id,kind,title:id,assigneeId:'a',start,end,allDay:false,completed:false,path:'/diary/'+id,status:'OPEN',...extra});
  const from='2026-12-31T10:00:00Z',to='2026-12-31T11:00:00Z';
  expect(editorialCalendarConflicts([
    event('one','editorial',from,to),event('booking','bookings','2026-12-31T10:30:00Z',to),
    event('other-person','editorial',from,to,{assigneeId:'b'}),event('shift','roster',from,to),
    event('deadline','tasks',from,to),event('all-day','editorial',from,to,{allDay:true}),
    event('adjacent','editorial',to,'2026-12-31T12:00:00Z'),
  ])).toMatchObject({complete:true,pairs:[{first:{id:'one'},second:{id:'booking'}}]});
});
