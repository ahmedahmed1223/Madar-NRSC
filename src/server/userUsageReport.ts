import { SESSION_RECENT_MINUTES } from "../shared/adminSessions";
import { bookingDayWindow } from "../shared/bookingDay";
import { stationTimeZone } from "../shared/dates";
import { departmentsOf, findDepartmentId } from "../shared/departments";
import { stationGroupsOf, stationScope, stationsOf } from "../shared/stations";
import { stationWall } from "../shared/stationTime";
import {
	ALL_USAGE,
	UNASSIGNED_USAGE,
	type UsageFilters,
	type UsageOption,
	type UsageSource,
	validUsageRange,
} from "../shared/userUsageReport";
import type { User } from "../types";
import type { AuthContext } from "./auth";
import type { NewsroomDatabase } from "./db";
import { moduleAllowed } from "./moduleAccess";
import { canRead } from "./policy";

const MAX_EVENTS = 50_000;
const MAX_USERS = 5_000;
const isFilter = (v: unknown): v is string =>
	typeof v === "string" && v.length > 0 && v.length <= 210;
export function parseUsageFilters(
	query: Record<string, unknown>,
): UsageFilters | null {
	const { from, to, stationId = ALL_USAGE, departmentId = ALL_USAGE } = query;
	return typeof from === "string" &&
		typeof to === "string" &&
		validUsageRange(from, to) &&
		isFilter(stationId) &&
		isFilter(departmentId)
		? { from, to, stationId, departmentId }
		: null;
}

export function readUserUsageReport(
	db: NewsroomDatabase,
	auth: AuthContext,
	filters: UsageFilters,
	now = Date.now(),
): UsageSource | "scope" | "large" {
	const settings = db.getRow("settings", "singleton")?.d;
	const stations = stationsOf(settings);
	const depts = departmentsOf(settings);
	const stationNames = new Map(stations.map((s) => [s.id, s.name]));
	const departmentNames = new Map(depts.map((d) => [d.id, d.name]));
	const stationReach = stationScope(
		stations,
		auth.user,
		stationGroupsOf(settings),
	);
	const restricted = Array.isArray(auth.user.stationScopeIds);
	const accounts = db
		.listCollection("users")
		.map((row) => row.d as User)
		.filter(
			(u) =>
				u &&
				!u.deletedAt &&
				canRead(auth, "users", u) &&
				moduleAllowed(auth, "reports", u.stationId) &&
				(u.id === auth.user.id ||
					auth.user.role === "SUPER_ADMIN" ||
					!["ADMIN", "SUPER_ADMIN"].includes(u.role)) &&
				(!restricted || (!!u.stationId && stationReach.has(u.stationId))),
		);
	const stationKey = (u: User) => u.stationId || UNASSIGNED_USAGE;
	// Resolve legacy membership against this database's settings, without a default desk.
	// Unknown or ambiguous names must never inherit another account's department label.
	const deptKey = (u: User) => findDepartmentId(u, depts) || UNASSIGNED_USAGE;
	const stationLabel = (u: User) =>
		stationNames.get(stationKey(u)) ??
		(u.stationId ? "محطة غير معرّفة" : "بلا محطة");
	const deptLabel = (u: User) =>
		departmentNames.get(deptKey(u)) ?? "بلا قسم محدد";
	const options = (map: Map<string, string>): UsageOption[] =>
		[...map]
			.map(([id, name]) => ({ id, name }))
			.sort((a, b) => a.name.localeCompare(b.name, "ar"));
	const availableStationNames = new Map(
		stations
			.filter(
				(s) => stationReach.has(s.id) && moduleAllowed(auth, "reports", s.id),
			)
			.map((s) => [s.id, s.name]),
	);
	for (const account of accounts)
		availableStationNames.set(stationKey(account), stationLabel(account));
	const stationOptions = options(availableStationNames);
	const deptOptions = options(
		new Map(accounts.map((u) => [deptKey(u), deptLabel(u)])),
	);
	if (
		(filters.stationId !== ALL_USAGE &&
			!stationOptions.some((x) => x.id === filters.stationId)) ||
		(filters.departmentId !== ALL_USAGE &&
			!deptOptions.some((x) => x.id === filters.departmentId))
	)
		return "scope";
	const selected = accounts.filter(
		(u) =>
			(filters.stationId === ALL_USAGE ||
				stationKey(u) === filters.stationId) &&
			(filters.departmentId === ALL_USAGE ||
				deptKey(u) === filters.departmentId),
	);
	if (selected.length > MAX_USERS) return "large";
	const ids = selected.map((u) => u.id);
	const zone = stationTimeZone(settings?.defaultTimezone) || "UTC";
	const from = bookingDayWindow(filters.from, zone).start;
	const until = Math.min(now + 1, bookingDayWindow(filters.to, zone).end);
	const generatedAt = new Date(now).toISOString();
	const loginEvents = db.listUserUsageEvents(
		"auditLogs",
		ids,
		new Date(from).toISOString(),
		new Date(until).toISOString(),
		MAX_EVENTS + 1,
	);
	const activityEvents = db.listUserUsageEvents(
		"activityLogs",
		ids,
		new Date(from).toISOString(),
		new Date(until).toISOString(),
		MAX_EVENTS + 1,
	);
	const login = new Map<string, string>();
	for (const row of loginEvents.slice(0, MAX_EVENTS))
		if (!login.has(row.user_id)) login.set(row.user_id, row.timestamp);
	const activity = new Map<string, { count: number; days: Set<string> }>();
	for (const row of activityEvents.slice(0, MAX_EVENTS)) {
		const at = Date.parse(row.timestamp);
		if (!Number.isFinite(at)) continue;
		const group = activity.get(row.user_id) ?? {
			count: 0,
			days: new Set<string>(),
		};
		group.count++;
		group.days.add(stationWall(at, zone).date);
		activity.set(row.user_id, group);
	}
	const sessions = new Map<string, string>();
	const selectedIds = new Set(ids);
	for (const session of db.listSessions(generatedAt)) {
		if (selectedIds.has(session.userId) && !sessions.has(session.userId))
			sessions.set(session.userId, session.lastSeenAt);
	}
	const recentSince = now - SESSION_RECENT_MINUTES * 60_000;
	return {
		filters,
		generatedAt,
		zone,
		currentScope: true,
		stations: stationOptions,
		departments: deptOptions,
		loginComplete: loginEvents.length <= MAX_EVENTS,
		activityComplete: activityEvents.length <= MAX_EVENTS,
		users: selected.map((u) => {
			const latest = Date.parse(u.lastLogin || "");
			const candidate =
				Number.isFinite(latest) && latest >= from && latest < until
					? new Date(latest).toISOString()
					: null;
			const event = login.get(u.id) || null;
			const lastLoginInPeriod =
				candidate && (!event || candidate > event) ? candidate : event;
			const hasSession = u.isActive !== false && sessions.has(u.id);
			return {
				id: u.id,
				name: u.fullName,
				stationId: stationKey(u),
				departmentId: deptKey(u),
				station: stationLabel(u),
				department: deptLabel(u),
				enabled: u.isActive !== false,
				neverLoggedIn: !Number.isFinite(latest) && !event && !hasSession,
				loggedIn: !!lastLoginInPeriod,
				lastLoginInPeriod,
				signedIn: hasSession,
				activeNow:
					hasSession && Date.parse(sessions.get(u.id) || "") >= recentSince,
				activityCount: activity.get(u.id)?.count || 0,
				activityDays: activity.get(u.id)?.days.size || 0,
				administrative: ["ADMIN", "SUPER_ADMIN"].includes(u.role),
			};
		}),
	};
}
