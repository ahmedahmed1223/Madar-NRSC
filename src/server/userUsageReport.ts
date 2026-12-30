import { SESSION_RECENT_MINUTES } from "../shared/adminSessions";
import { bookingDayWindow } from "../shared/bookingDay";
import { addDaysIso, stationTimeZone } from "../shared/dates";
import { departmentsOf, findDepartmentId } from "../shared/departments";
import { stationGroupsOf, stationScope, stationsOf } from "../shared/stations";
import { stationWall } from "../shared/stationTime";
import {
	ALL_USAGE,
	UNASSIGNED_USAGE,
	type UsageFilters,
	type UsageOption,
	type UsageUnit,
	USAGE_UNITS,
	canReadUsageReport,
	type UsageSource,
	validUsageRange,
} from "../shared/userUsageReport";
import type { User } from "../types";
import { currentBusinessActor, type AuthContext } from "./auth";
import { managementAllowed } from "./managementScope";
import type { NewsroomDatabase } from "./db";
import { moduleAllowed } from "./moduleAccess";
import { canRead } from "./policy";

import { reportOversight } from "./reportOversight";
import { usageEvents } from "./usageEvents";
import { usageWork } from "./usageWork";
import type { EffectiveOversight } from "../shared/managementReports";
const MAX_USERS = 5_000;
const isFilter = (v: unknown): v is string =>
	typeof v === "string" && v.length > 0 && v.length <= 210;
export function parseUsageFilters(
	query: Record<string, unknown>,
): UsageFilters | null {
	const { from, to, stationId = ALL_USAGE, departmentId = ALL_USAGE, employeeId, unit } = query;
	const multi = typeof query.stationIds === "string" ? query.stationIds.split(",") : query.stationIds;
	if (multi !== undefined && (stationId !== ALL_USAGE || !Array.isArray(multi) ||
		!multi.length || multi.length > 128 || !multi.every(isFilter))) return null;
	if (typeof from !== "string" || typeof to !== "string" ||
		!(query.history === "1" && from === "" ? validUsageRange(to,to) : validUsageRange(from, to)) ||
		!isFilter(stationId) || !isFilter(departmentId) ||
		(employeeId !== undefined && !isFilter(employeeId)) ||
		(unit !== undefined && (typeof unit !== "string" || !Object.hasOwn(USAGE_UNITS, unit)))) return null;
	return { from, to, stationId, departmentId,
		...(Array.isArray(multi) && {stationIds: [...new Set<string>(multi)].sort()}),
		...(typeof employeeId === "string" && {employeeId}), ...(unit && {unit: unit as UsageUnit}) };
}

export async function readUserUsageReport(
	db: NewsroomDatabase, auth: AuthContext, filters: UsageFilters,
	now = Date.now(), aiEnabled = false, delegation?: EffectiveOversight, zoneOverride?: string,
): Promise<UsageSource | "scope" | "large"> {
	// Re-read all dependent grants after asynchronous event/AI scans, including a revocation while reading.
	const stamp=(ctx:AuthContext)=>JSON.stringify([
		ctx.user.id,ctx.user.role,ctx.user.customRoleId,ctx.user.departmentId,ctx.user.stationId,ctx.user.stationScopeIds,
		ctx.user.managedStationIds,ctx.user.managedGroupIds,ctx.permissions,db.getRow("settings","singleton")?.v,
		...(["usage","graphics","tasks","production","workLog"] as const).map(source=>reportOversight(db,ctx,source)?.version),
	]);
	const before=stamp(auth);
	const rule = reportOversight(db,auth,"usage");
	const workRule = reportOversight(db,auth,"workLog");
	if ((rule && !rule.active) || (delegation && (!rule?.active || rule.version !== delegation.version ||
		rule.supervisor !== auth.user.id || !auth.can("users.view"))) ||
		(!delegation && !canReadUsageReport(auth.user, auth.can))) return "scope";
	const notes: string[] = [];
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
	const directory = db.listCollection("users", {limit: MAX_USERS + 1});
	if (directory.length > MAX_USERS) return "large";
	const accounts = directory
		.map((row) => row.d as User)
		.filter(
			(u) =>
				u &&
				!u.deletedAt &&
				(delegation || canRead(auth, "users", u)) &&
				(!rule || rule.allows(u.stationId, findDepartmentId(u, depts))) &&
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
				(s) => (rule ? rule.stations.includes(s.id) : stationReach.has(s.id)) && moduleAllowed(auth, "reports", s.id),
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
		filters.stationIds?.some(id => !stationOptions.some(s => s.id === id)) ||
		(filters.stationId !== ALL_USAGE &&
			!stationOptions.some((x) => x.id === filters.stationId)) ||
		(filters.departmentId !== ALL_USAGE &&
			!deptOptions.some((x) => x.id === filters.departmentId))
	)
		return "scope";
	const members = accounts.filter(
		(u) =>
			(!filters.stationIds?.length || filters.stationIds.includes(stationKey(u))) &&
			(filters.stationId === ALL_USAGE ||
				stationKey(u) === filters.stationId) &&
			(filters.departmentId === ALL_USAGE ||
				deptKey(u) === filters.departmentId),
	);
	if (filters.employeeId && !members.some(u => u.id === filters.employeeId)) return "scope";
	const selected = filters.employeeId ? members.filter(u => u.id === filters.employeeId) : members;
	const ids = selected.map((u) => u.id);
	const zone = zoneOverride || stationTimeZone(settings?.defaultTimezone) || "UTC";
	const from = filters.from ? bookingDayWindow(filters.from, zone).start : 0;
	const until = Math.min(now + 1, bookingDayWindow(filters.to, zone).end);
	const endDate = stationWall(until - 1, zone).date;
	const since7 = bookingDayWindow(addDaysIso(endDate, -6), zone).start;
	const since30 = bookingDayWindow(addDaysIso(endDate, -29), zone).start;
	const generatedAt = new Date(now).toISOString();
	const login = new Map(db.usageLoginTimes(ids,new Date(from).toISOString(),new Date(until).toISOString(),generatedAt)
		.map(row => [row.user_id,row]));
	const sessions = new Map(db.usageSessions(ids,generatedAt).map(row => [row.user_id,row.latest]));
	const data = await usageEvents(db, auth, selected, {from, until, since7, since30, zone}, filters, aiEnabled, rule, workRule, notes);
	if (!data) return "scope";
	const active=currentBusinessActor(db,{userId:auth.user.id,sessionId:auth.sessionId});
	if(!active||!managementAllowed(db,active)||(!delegation&&!canReadUsageReport(active.user,active.can))||
		stamp(active)!==before)return "scope";
	const {activity,days:dates}=data;
	const work = rule && !workRule ? {available:false as const} :
		usageWork(db,auth,new Set(ids),filters,zone,now,workRule,rule,notes);
	const canExport = auth.can("reports.export") && (!rule || rule.exportable) && data.sourcesExportable &&
		(!work.available || (auth.can("workLog.export") && (!workRule || workRule.exportable)));
	const loginComplete = true;
	const recentSince = now - SESSION_RECENT_MINUTES * 60_000;
	return {
		filters,
		generatedAt,
		zone,
		currentScope: true,
		stations: stationOptions,
		departments: deptOptions,
		employees: options(new Map(members.map(u => [u.id, u.fullName]))),
		loginComplete, activityComplete: data.complete, activityDateCount: dates.size, work, canExport, notes,
		users: selected.map((u) => {
			const latest = Date.parse(u.lastLogin || "");
			const candidate =
				Number.isFinite(latest) && latest >= from && latest < until
					? new Date(latest).toISOString()
					: null;
			const event = login.get(u.id)?.period_login || null;
			const lastLoginRecorded = [Number.isFinite(latest) && latest <= now ? new Date(latest).toISOString() : "",
				login.get(u.id)?.last_login || ""].sort().at(-1) || null;
			const group = activity.get(u.id);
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
				neverLoggedIn: loginComplete && !lastLoginRecorded && !hasSession,
				lastLoginRecorded, lastActivity: group?.last ? new Date(group.last).toISOString() : null,
				active7: !!group?.active7, active30: !!group?.active30, modules: group?.units || {},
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
