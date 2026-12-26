import type { User } from "../types";
import { assignedWorkOnly } from "./assignedWork";
import { addDaysIso } from "./dates";
import { rosterDay } from "./roster";

export const USAGE_REPORT_ENDPOINT = "/api/v1/reports/user-usage";
export const ALL_USAGE = "ALL";
export const UNASSIGNED_USAGE = "__none__";
export const USAGE_SECTIONS = [
	"summary",
	"stations",
	"departments",
	"active",
	"work",
	"activity",
	"method",
] as const;
export type UsageSection = (typeof USAGE_SECTIONS)[number];
export const USAGE_SECTION_LABELS: Record<UsageSection, string> = {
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
	departmentId: string;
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
	{ available: true; rows: UsageWorkRow[] } | { available: false };
export interface UsageReportConfig {
	title: string;
	sections: UsageSection[];
	top: number;
	includeAdministrators: boolean;
}
export const DEFAULT_USAGE_CONFIG: UsageReportConfig = {
	title: "تقرير استخدام النظام ونشاط الموظفين",
	sections: [...USAGE_SECTIONS],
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
		["reports.export", "users.view", "audit.view", "audit.view_all"].every(can)
	);
}
const count = (users: UsageUser[]) => ({
	total: users.length,
	enabled: users.filter((user) => user.enabled).length,
	logged: users.filter((user) => user.loggedIn).length,
	never: users.filter((user) => user.neverLoggedIn).length,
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
		)
		.slice(0, config.top);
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
		counts: count(source.users),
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
		workRank,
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
