import type { User } from "../types";
import { assignedWorkOnly } from "./assignedWork";
import { addDaysIso } from "./dates";
import { rosterDay } from "./roster";

export const USAGE_REPORT_ENDPOINT = "/api/v1/reports/user-usage";
export const ALL_USAGE = "ALL";
export const UNASSIGNED_USAGE = "__none__";
export const USAGE_UNITS = {
	tasks: "المهام", assignments: "التكليفات", workLog: "سجل العمل",
	media: "مكتبة الوسائط", archive: "الأرشيف", news: "الأخبار",
	programs: "البرامج", graphics: "الجرافيك", ai: "المساعد الذكي",
} as const;
export type UsageUnit = keyof typeof USAGE_UNITS;
export const usageUnitKeys = Object.keys(USAGE_UNITS) as UsageUnit[];
export const USAGE_STATION_TITLE = "ملخص نشاط محطة / نقطة";
export const USAGE_SECTIONS = [
	"stationSummary",
	"summary",
	"stations",
	"departments",
	"active",
	"work",
	"activity",
	"modules",
	"method",
] as const;
export type UsageSection = (typeof USAGE_SECTIONS)[number];
export const USAGE_SECTION_LABELS: Record<UsageSection, string> = {
	stationSummary: USAGE_STATION_TITLE,
	modules: "استخدام وحدات مدار",
	summary: "المؤشرات الرئيسية",
	stations: "توزيع المحطات",
	departments: "توزيع الأقسام حسب المحطة",
	active: "المستخدمون النشطون",
	work: "ترتيب سجلات العمل",
	activity: "ترتيب التفاعل مع النظام",
	method: "تعريفات وملاحظات",
};
export interface UsageFilters {
	from: string;
	to: string;
	stationId: string;
	stationIds?: string[];
	departmentId: string;
	employeeId?: string;
	unit?: UsageUnit;
}
export interface UsageOption {
	id: string;
	name: string;
}
export interface UsageUser {
	id: string;
	name: string;
	stationId: string;
	departmentId: string;
	station: string;
	department: string;
	enabled: boolean;
	neverLoggedIn: boolean;
	loggedIn: boolean;
	lastLoginInPeriod: string | null;
	lastLoginRecorded?: string | null;
	active7?: boolean;
	active30?: boolean;
	lastActivity?: string | null;
	modules?: Partial<Record<UsageUnit, number>>;
	signedIn: boolean;
	activeNow: boolean;
	activityCount: number;
	activityDays: number;
	administrative: boolean;
}
export interface UsageSource {
	filters: UsageFilters;
	generatedAt: string;
	zone: string;
	currentScope: true;
	stations: UsageOption[];
	employees?: UsageOption[];
	work?: UsageWork;
	canExport?: boolean;
	activityDateCount?: number;
	notes?: string[];
	departments: UsageOption[];
	users: UsageUser[];
	loginComplete: boolean;
	activityComplete: boolean;
}
export interface UsageWorkRow {
	id: string;
	total: number;
	counted: number;
	recorded: number;
	approved: number;
	pending: number;
	returned: number;
}
export type UsageWork =
	{ available: true; rows: UsageWorkRow[]; departments?: UsageWorkRow[] } | { available: false };
export interface UsageReportConfig {
	title: string;
	sections: UsageSection[];
	top: number;
	includeAdministrators: boolean;
}
export const DEFAULT_USAGE_CONFIG: UsageReportConfig = {
	title: "تقرير استخدام النظام ونشاط الموظفين",
	sections: USAGE_SECTIONS.filter(s => s !== "stationSummary"),
	top: 10,
	includeAdministrators: false,
};
export function validUsageRange(from: unknown, to: unknown): from is string {
	return (
		rosterDay(from) &&
		rosterDay(to) &&
		from <= to &&
		to <= addDaysIso(from, 365)
	);
}
/** Named rankings are sensitive. Reuse existing global account/audit permissions, never expand them. */
export function canReadUsageReport(
	user: User | null | undefined,
	can: (p: string) => boolean,
) {
	return (
		!!user?.isActive &&
		!user.deletedAt &&
		["SUPER_ADMIN", "ADMIN"].includes(user.role) &&
		!assignedWorkOnly(can) &&
		(can("reports.export") || can("reports.view_admin")) &&
		["users.view", "audit.view", "audit.view_all"].every(can)
	);
}
const count = (users: UsageUser[]) => ({
	total: users.length,
	enabled: users.filter((user) => user.enabled).length,
	logged: users.filter((user) => user.enabled && user.loggedIn).length,
	never: users.filter((user) => user.enabled && user.neverLoggedIn).length,
	active7: users.filter((user) => user.enabled && user.active7).length,
	active30: users.filter((user) => user.enabled && user.active30).length,
	signedIn: users.filter((user) => user.signedIn).length,
	activeNow: users.filter((user) => user.activeNow).length,
});
export function summarizeUserUsage(
	source: UsageSource,
	work: UsageWork,
	config: UsageReportConfig,
) {
	const groups = (department: boolean) => {
		const rows = new Map<
			string,
			{ station: string; department: string; users: UsageUser[] }
		>();
		for (const user of source.users) {
			const key = JSON.stringify([
				user.stationId,
				department ? user.departmentId : "",
			]);
			const group = rows.get(key) ?? {
				station: user.station,
				department: department ? user.department : "",
				users: [],
			};
			group.users.push(user);
			rows.set(key, group);
		}
		if (!department && source.filters.departmentId === ALL_USAGE)
			for (const station of source.stations) {
				if (source.filters.stationIds?.length && !source.filters.stationIds.includes(station.id)) continue;
				if (
					source.filters.stationId !== ALL_USAGE &&
					station.id !== source.filters.stationId
				)
					continue;
				const key = JSON.stringify([station.id, ""]);
				if (!rows.has(key))
					rows.set(key, { station: station.name, department: "", users: [] });
			}
		return [...rows.values()]
			.map(({ station, department, users }) => ({
				station,
				department,
				...count(users),
				activity: users.reduce((n, u) => n + u.activityCount, 0),
			}))
			.sort(
				(a, b) =>
					a.station.localeCompare(b.station, "ar") ||
					a.department.localeCompare(b.department, "ar"),
			);
	};
	const byId = new Map(source.users.map((u) => [u.id, u]));
	const allWork = work.available
		? work.rows.filter((row) => byId.has(row.id))
		: [];
	const workRank = allWork
		.filter(
			(row) =>
				row.total > 0 &&
				(config.includeAdministrators || !byId.get(row.id)!.administrative),
		)
		.map((row) => ({
			...row,
			name: byId.get(row.id)!.name,
			department: byId.get(row.id)!.department,
			station: byId.get(row.id)!.station,
		}))
		.sort(
			(a, b) =>
				b.total - a.total ||
				a.name.localeCompare(b.name, "ar") ||
				a.id.localeCompare(b.id),
			);
	const countedRank = workRank.filter(r => r.counted > 0).sort((a, b) =>
		b.counted - a.counted || a.name.localeCompare(b.name, "ar") || a.id.localeCompare(b.id));
	const workById = new Map(allWork.map(u => [u.id, u]));
	const counts = count(source.users);
	const activityRank = source.users
		.filter(
			(u) =>
				u.activityCount > 0 &&
				(config.includeAdministrators || !u.administrative),
		)
		.sort(
			(a, b) =>
				b.activityCount - a.activityCount ||
				b.activityDays - a.activityDays ||
				a.name.localeCompare(b.name, "ar") ||
				a.id.localeCompare(b.id),
		)
		.slice(0, config.top);
	return {
		counts,
		loginPercent: counts.enabled && source.loginComplete
			? Math.round(counts.logged / counts.enabled * 1000) / 10 : null,
		noLogin: source.loginComplete ? source.users.filter(u => u.enabled && u.neverLoggedIn) : [],
		noLoginInPeriod: source.loginComplete ? source.users.filter(u => u.enabled && !u.loggedIn) : [],
		noRecords: work.available ? source.users.filter(u => u.enabled && !workById.get(u.id)?.total) : [],
		noCounted: work.available ? source.users.filter(u => u.enabled && !workById.get(u.id)?.counted) : [],
		countedAccounts: allWork.filter(r => r.counted > 0).length,
		countedRank: countedRank.slice(0, config.top),
		moduleStats: usageUnitKeys.filter(key => !source.filters.unit || source.filters.unit === key).map(key => {
			const users = source.users.filter(u => u.modules?.[key]);
			return { key, name: USAGE_UNITS[key], accounts: users.length,
				total: users.reduce((n, u) => n + (u.modules?.[key] ?? 0), 0) };
		}),
		stations: groups(false),
		departments: groups(true),
		active: source.users
			.filter((u) => u.loggedIn || u.activeNow)
			.sort(
				(a, b) =>
					Number(b.activeNow) - Number(a.activeNow) ||
					(b.lastLoginInPeriod || "").localeCompare(
						a.lastLoginInPeriod || "",
					) ||
					a.name.localeCompare(b.name, "ar"),
			),
		activityRank,
		activityTotal: source.users.reduce((n, u) => n + u.activityCount, 0),
		workRank: workRank.slice(0, config.top),
		workAvailable: work.available,
		workAccounts: allWork.filter((r) => r.total > 0).length,
		workTotals: work.available
			? allWork.reduce(
					(acc, r) => ({
						total: acc.total + r.total,
						counted: acc.counted + r.counted,
						recorded: acc.recorded + r.recorded,
						approved: acc.approved + r.approved,
						pending: acc.pending + r.pending,
						returned: acc.returned + r.returned,
					}),
					{
						total: 0,
						counted: 0,
						recorded: 0,
						approved: 0,
						pending: 0,
						returned: 0,
					},
				)
			: null,
	};
}
