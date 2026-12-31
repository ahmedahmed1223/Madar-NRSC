import { addDaysIso } from "./dates";
import { rosterHours, type RosterEntry } from "./roster";
import { leaveWindow, type ApprovedLeave } from "./rosterLeaves";
type Span = { start: number; end: number; userId: string };
const minute = (date: string, clock: string) =>
	Date.parse(date + "T" + clock + ":00Z") / 60000;
const window = (date: string, start: string, end: string) => ({
	start: minute(date, start),
	end: minute(end < start ? addDaysIso(date, 1) : date, end),
});
function minimumConcurrent(spans: Span[], start: number, end: number) {
	const events = new Map<number, Map<string, number>>([
		[start, new Map()],
		[end, new Map()],
	]);
	function event(time: number, id: string, delta: number) {
		const at = events.get(time) ?? new Map<string, number>();
		at.set(id, (at.get(id) ?? 0) + delta);
		events.set(time, at);
	}
	for (const span of spans) {
		const a = Math.max(start, span.start),
			b = Math.min(end, span.end);
		if (a >= b) continue;
		event(a, span.userId, 1);
		event(b, span.userId, -1);
	}
	const active = new Map<string, number>();
	let minimum = Number.POSITIVE_INFINITY;
	for (const [time, changes] of [...events].sort(([a], [b]) => a - b)) {
		for (const [id, delta] of changes) {
			const value = (active.get(id) ?? 0) + delta;
			if (value > 0) active.set(id, value);
			else active.delete(id);
		}
		if (time < end) minimum = Math.min(minimum, active.size);
	}
	return Number.isFinite(minimum) ? minimum : 0;
}
/** Minimum concurrently scheduled/available distinct staff in one civil-time station period.
 * Partial leave subtracts only the affected interval; overnight entries may start on the previous day.
 */
export function periodRosterCoverage(
	date: string,
	start: string,
	end: string,
	entries: readonly RosterEntry[],
	leaves: readonly ApprovedLeave[],
	eligible: ReadonlySet<string>,
) {
	const target = window(date, start, end);
	if (
		!Number.isFinite(target.start) ||
		!Number.isFinite(target.end) ||
		target.end <= target.start
	)
		return { planned: 0, available: 0 };
	const spans = entries.flatMap((e) => {
		const hours = rosterHours(e);
		return !e.deletedAt && hours
			? [{ ...window(e.date, hours.start, hours.end), userId: e.userId }]
			: [];
	});
	const blocked = new Map<string, ReturnType<typeof leaveWindow>[]>();
	for (const leave of leaves) {
		const list = blocked.get(leave.userId) ?? [];
		list.push(leaveWindow(leave));
		blocked.set(leave.userId, list);
	}
	const available = spans
		.filter((s) => eligible.has(s.userId))
		.flatMap((s) => {
			let remaining = [s];
			for (const absence of blocked.get(s.userId) ?? []) {
				remaining = remaining.flatMap((part) =>
					part.start >= absence.end || part.end <= absence.start
						? [part]
						: [
								...(part.start < absence.start
									? [{ ...part, end: absence.start }]
									: []),
								...(part.end > absence.end
									? [{ ...part, start: absence.end }]
									: []),
							],
				);
			}
			return remaining;
		});
	return {
		planned: minimumConcurrent(spans, target.start, target.end),
		available: minimumConcurrent(available, target.start, target.end),
	};
}

/** Qualified staff lower and upper bounds. Unknown profiles are never assumed
 * qualified, and a known empty profile is not counted as unknown. */
export function rosterSkillCoverage(date:string,start:string,end:string,entries:readonly RosterEntry[],leaves:readonly ApprovedLeave[],
  eligible:ReadonlySet<string>,profiles:ReadonlyMap<string,ReadonlySet<string>|null>,requirements:readonly {skill:string;minimum:number}[]) {
  return requirements.map(({skill,minimum})=>{
    const known=new Set([...eligible].filter(id=>profiles.get(id)?.has(skill)));
    const possible=new Set([...eligible].filter(id=>!profiles.get(id)||profiles.get(id)?.has(skill)));
    const confirmed=periodRosterCoverage(date,start,end,entries,leaves,known).available;
    const upper=periodRosterCoverage(date,start,end,entries,leaves,possible).available;
    const status=confirmed>=minimum?'met':upper<minimum?'gap':'unknown';
    return {skill,minimum,confirmed,possible:upper,status} as const;
  });
}
