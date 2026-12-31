import type { EditorialTask } from "../types";
import type { PersonalTask } from "./personalTasks";
import type { ProductionCard } from "./productionCards";
import type { DeptRequest } from "./production";
import type { RosterEntry } from "./roster";
import type { Booking } from "./planning";
import { rosterEntryWindow, rosterHours } from "./roster";
import { addDaysIso, fromLocalInputValue, stationTimeZone } from "./dates";
import { stationWorkDay } from "./myWork";
import { taskAssigneeId } from "./assignedWork";

export type WorkCalendarKind =
	| "tasks"
	| "personal-tasks"
	| "cards"
	| "requests"
	| "roster"
	| "bookings"
	| "editorial";
export interface WorkCalendarEvent {
	estimateMinutes?: number;
	id: string;
	title: string;
	kind: WorkCalendarKind;
	start: string;
	end?: string;
	allDay: boolean;
	assigneeId?: string;
	departmentId?: string;
	status: string;
	completed: boolean;
	priority?: string;
	path: string;
}
export function dayWorkload(events: WorkCalendarEvent[], day?: string, timezone?: string) {
	const zone = stationTimeZone(timezone);
	const midnight = (date: string) => Date.parse(fromLocalInputValue(date + "T00:00", zone));
	const from = day ? midnight(day) : -Infinity;
	const to = day ? midnight(addDaysIso(day, 1)) : Infinity;
	const shifts = new Map<string, { start: number; end: number }[]>();
	let minutes = 0, unknown = 0, capacity = 0;
	for (const item of events) {
		if (item.kind === 'roster' && item.assigneeId && item.end) {
			const start = Math.max(from, Date.parse(item.start)), end = Math.min(to, Date.parse(item.end));
			if (!(end > start)) continue;
			if (!shifts.has(item.assigneeId)) shifts.set(item.assigneeId, []);
			shifts.get(item.assigneeId)!.push({ start, end });
		} else if (!item.completed && ['tasks', 'cards', 'requests', 'personal-tasks'].includes(item.kind)) {
			if (item.estimateMinutes == null) unknown++;
			else minutes += item.estimateMinutes;
		}
	}
	for (const periods of shifts.values()) {
		let until = -Infinity;
		for (const slot of periods.sort((a, b) => a.start - b.start)) {
			capacity += Math.max(0, slot.end - Math.max(slot.start, until)) / 60000;
			until = Math.max(until, slot.end);
		}
	}
	return { minutes, unknown, capacity, excess: Math.max(0, minutes - capacity), percent: capacity ? Math.round(minutes * 100 / capacity) : null };
}

export interface WorkCalendarData {
	users?: { id: string; departmentId?: string }[];
	tasks: EditorialTask[];
	personalTasks: PersonalTask[];
	cards: ProductionCard[];
	requests: DeptRequest[];
	roster: RosterEntry[];
	bookings: Booking[];
}
export interface WorkCalendarAccess {
	userId: string;
	assignedOnly: boolean;
	canOpen: (kind: WorkCalendarKind) => boolean;
	scope: "personal" | "department";
	departmentId?: string;
	timezone?: string;
}
export const WORK_CALENDAR_LABELS: Record<WorkCalendarKind, string> = {
	tasks: "مهام",
	"personal-tasks": "مهام شخصية",
	cards: "خطوات التكليفات",
	requests: "طلبات",
	roster: "مناوبات",
	bookings: "حجوزات",
	editorial: "التخطيط التحريري",
};
const done = (status: string) =>
	["DONE", "COMPLETED", "CLOSED", "CANCELLED", "REJECTED", "SKIPPED"].includes(
		status,
	);
const live = (value: unknown) => !(value as { deletedAt?: string })?.deletedAt;
const validDate = (value?: string | null): value is string =>
	!!value && Number.isFinite(Date.parse(value));

/** Receives only the server's visible projection. Never fetches or joins hidden source records. */
export function buildWorkCalendar(
	data: WorkCalendarData,
	access: WorkCalendarAccess,
): WorkCalendarEvent[] {
	const out: WorkCalendarEvent[] = [];
	const departmentOf = (userId?: string) =>
		data.users?.find((user) => user.id === userId)?.departmentId;
	const add = (event: WorkCalendarEvent, personal: boolean) => {
		if (!access.canOpen(event.kind) || !validDate(event.start)) return;
		// An assigned-only colleague never broadens scope by selecting a department.
		if (access.assignedOnly || access.scope === "personal") {
			if (!personal) return;
		} else if (
			event.kind === "personal-tasks" ||
			!access.departmentId ||
			event.departmentId !== access.departmentId
		)
			return;
		out.push(event);
	};
	for (const t of data.tasks.filter(live))
		if (validDate(t.dueDate || t.startDate)) {
			const start = (t.dueDate || t.startDate)!;
			add(
				{
					id: `task:${t.id}`,
					title: t.title,
					kind: "tasks",
					estimateMinutes: t.estimateMinutes,
					start,
					allDay: start.length === 10,
					assigneeId: taskAssigneeId(t),
					departmentId: t.departmentId || departmentOf(taskAssigneeId(t)),
					status: t.status,
					priority: String(t.priority),
					completed: done(t.status),
					path: `/tasks/${encodeURIComponent(t.id)}`,
				},
				taskAssigneeId(t) === access.userId,
			);
		}
	for (const t of data.personalTasks.filter(live))
		if (t.ownerId === access.userId && validDate(t.dueAt))
			add(
				{
					id: `personal:${t.id}`,
					title: t.title,
					kind: "personal-tasks",
					start: t.dueAt,
					allDay: false,
					assigneeId: t.ownerId,
					status: t.completed ? "DONE" : "TODO",
					completed: t.completed,
					path: `/personal-tasks/${encodeURIComponent(t.id)}`,
				},
				true,
			);
	for (const c of data.cards.filter(live))
		for (const s of c.steps || [])
			if (s.status !== "SKIPPED" && validDate(s.dueAt || c.dueAt)) {
				add(
					{
						id: `step:${c.id}:${s.id}`,
						title: `${c.title} — ${s.title || s.type}`,
						kind: "cards",
						estimateMinutes: s.estimateMinutes ? Math.max(0, s.estimateMinutes - (s.spentMinutes || 0)) : undefined,
						start: (s.dueAt || c.dueAt)!,
						allDay: false,
						assigneeId: s.assigneeId,
						departmentId: s.departmentId || departmentOf(s.assigneeId),
						status: c.status === "OPEN" ? s.status : c.status,
						completed: c.status !== "OPEN" || done(s.status),
						path: `/cards/${encodeURIComponent(c.id)}`,
					},
					s.assigneeId === access.userId || c.ownerId === access.userId,
				);
			}
	for (const r of data.requests.filter(live))
		if (validDate(r.dueAt))
			add(
				{
					id: `request:${r.id}`,
					title: r.title,
					kind: "requests",
					start: r.dueAt,
					allDay: false,
					assigneeId: r.assigneeId || r.addressedToId,
					departmentId: r.departmentId,
					status: r.status,
					priority: r.priority,
					completed: done(r.status),
					path: "/requests",
				},
				[r.assigneeId, r.addressedToId, r.requesterId].includes(access.userId),
			);
	const rosterZone = stationTimeZone(access.timezone) ?? "UTC";
	for (const r of data.roster.filter(live)) {
		const shift = rosterHours(r);
		const window = rosterEntryWindow(r, rosterZone);
		if (!shift || !window) continue;
		add(
			{
				id: `roster:${r.id}`,
				title: `مناوبة ${r.userName} — ${shift.label}`,
				kind: "roster",
				start: new Date(window.start).toISOString(),
				end: new Date(window.end).toISOString(),
				allDay: false,
				assigneeId: r.userId,
				departmentId: r.departmentId,
				status: "SHIFT",
				completed: false,
				path: "/roster",
			},
			r.userId === access.userId,
		);
	}
	for (const b of data.bookings.filter(live))
		add(
			{
				id: `booking:${b.id}`,
				title: b.title,
				kind: "bookings",
				start: b.start,
				end: b.end,
				allDay: false,
				assigneeId: b.assigneeId || b.bookedById,
				departmentId: departmentOf(b.assigneeId || b.bookedById),
				status: b.status,
				completed: done(b.status),
				path: `/bookings/${encodeURIComponent(b.id)}`,
			},
			(b.assigneeId || b.bookedById) === access.userId,
		);
	return out.sort(
		(a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id),
	);
}
export function workCalendarDays(
	day: string,
	mode: "day" | "week" | "month",
): string[] {
	if (mode === "day") return [day];
	const anchor = mode === "month" ? `${day.slice(0, 7)}-01` : day;
	const start = addDaysIso(
		anchor,
		-((new Date(`${anchor}T12:00:00Z`).getUTCDay() + 1) % 7),
	);
	const length =
		mode === "week"
			? 7
			: Math.ceil(
					(((new Date(`${anchor}T12:00:00Z`).getUTCDay() + 1) % 7) +
						new Date(
							Date.UTC(+day.slice(0, 4), +day.slice(5, 7), 0),
						).getUTCDate()) /
						7,
				) * 7;
	return Array.from({ length }, (_, i) => addDaysIso(start, i));
}
export function calendarEventOnDay(
	event: WorkCalendarEvent,
	day: string,
	timezone?: string,
): boolean {
	const start = event.allDay
		? event.start.slice(0, 10)
		: stationWorkDay(new Date(event.start), timezone);
	const end =
		event.end && validDate(event.end)
			? stationWorkDay(new Date(Date.parse(event.end) - 1), timezone)
			: start;
	return start <= day && end >= day;
}
const escapeIcs = (value: string) =>
	value
		.replace(/\\/g, "\\\\")
		.replace(/\r\n|\r|\n/g, "\\n")
		.replace(/;/g, "\\;")
		.replace(/,/g, "\\,");
const utc = (value: string) =>
	new Date(value)
		.toISOString()
		.replace(/[-:]/g, "")
		.replace(/\.\d{3}Z$/, "Z");
/** Export only selected, already-visible events; no notes, links, attendees or hidden context. */
export function workCalendarIcs(
	events: WorkCalendarEvent[],
	now = new Date(),
): string {
	const lines = [
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//Madar//Work calendar//AR",
		"CALSCALE:GREGORIAN",
	];
	for (const e of events) {
		if (!validDate(e.start)) continue;
		lines.push(
			"BEGIN:VEVENT",
			`UID:${encodeURIComponent(e.id)}@madar-work`,
			`DTSTAMP:${utc(now.toISOString())}`,
			`SUMMARY:${escapeIcs(e.title)}`,
		);
		if (e.allDay)
			lines.push(
				`DTSTART;VALUE=DATE:${e.start.slice(0, 10).replace(/-/g, "")}`,
				`DTEND;VALUE=DATE:${addDaysIso(e.start.slice(0, 10), 1).replace(/-/g, "")}`,
			);
		else {
			lines.push(`DTSTART:${utc(e.start)}`);
			if (e.end && validDate(e.end)) lines.push(`DTEND:${utc(e.end)}`);
		}
		lines.push("END:VEVENT");
	}
	lines.push("END:VCALENDAR");
	// RFC 5545: fold by UTF-8 octets, never in the middle of an Arabic code point.
	return (
		lines
			.map((line) => {
				let folded = "";
				let size = 0;
				for (const char of line) {
					const bytes = new TextEncoder().encode(char).length;
					if (size + bytes > 75) {
						folded += "\r\n ";
						size = 1;
					}
					folded += char;
					size += bytes;
				}
				return folded;
			})
			.join("\r\n") + "\r\n"
	);
}

/** Detect only known timed commitments for the same person; all-day/deadline-only items, shifts and missing end times are not collisions. */
export function editorialCalendarConflicts(events: WorkCalendarEvent[]) {
  const rows=[...new Map(events.filter(e=>(e.kind==='editorial'||e.kind==='bookings')&&!e.completed&&!e.allDay&&e.assigneeId&&
    Number.isFinite(Date.parse(e.start))&&Date.parse(e.end??'')>Date.parse(e.start)).map(e=>[e.id,e])).values()];
  const pairs:{first:WorkCalendarEvent;second:WorkCalendarEvent}[]=[];
  const complete=rows.length<=1500;
  const active=new Map<string,WorkCalendarEvent[]>();
  for(const row of rows.slice(0,1500).sort((a,b)=>Date.parse(a.start)-Date.parse(b.start)||a.id.localeCompare(b.id))){
    const pending=(active.get(row.assigneeId!)??[]).filter(e=>Date.parse(e.end!)>Date.parse(row.start));
    for(const prior of pending){
      pairs.push({first:prior,second:row});
      if(pairs.length>=20)return {pairs,complete:false};
    }
    active.set(row.assigneeId!,[...pending,row]);
  }
  return {pairs,complete};
}
