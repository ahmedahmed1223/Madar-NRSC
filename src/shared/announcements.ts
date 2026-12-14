import { departmentsOf, findDepartmentId } from "./departments";
import { stationsOf } from "./stations";
import type { SystemSettings, User } from "../types";
import { appLocale, zoneOptions } from "./dateFormat";

export interface AnnouncementAudience {
	kind: "all" | "stations" | "departments";
	ids: string[];
}

export interface AnnouncementInteractionSpec {
	kind: "poll" | "issue" | "suggestion" | "feedback";
	question: string;
	options?: string[];
}

export interface AnnouncementResponse {
	answer: string;
	respondedAt: string;
}

export const interactionLabels = {
	poll: "استبيان",
	issue: "الإبلاغ عن مشكلة",
	suggestion: "تقديم اقتراح",
	feedback: "ملاحظات",
} as const;

export interface Announcement {
	presentation?: "popup" | "inbox";
	interaction?: AnnouncementInteractionSpec;
	id: string;
	title: string;
	body: string;
	bodyHtml?: string;
	audience?: AnnouncementAudience;
	recipientIds?: string[];
	authorId: string;
	authorName: string;
	createdAt: string;
	expiresAt?: string;
	archivedAt?: string;
}

export interface AnnouncementAck {
	response?: AnnouncementResponse;
	id: string;
	announcementId: string;
	userId: string;
	userName: string;
	displayedAt?: string;
	openedAt?: string;
	acknowledgedAt?: string;
}

export interface AnnouncementRecord {
	presentation?: "popup" | "inbox";
	interaction?: AnnouncementInteractionSpec;
	response?: AnnouncementResponse;
	respondedCount?: number;
	id: string;
	title: string;
	body: string;
	bodyHtml?: string;
	audience?: AnnouncementAudience;
	isRecipient?: boolean;
	authorId: string;
	authorName: string;
	createdAt: string;
	expiresAt?: string;
	archivedAt?: string;
	acknowledgedAt?: string;
	displayedCount?: number;
	openedCount?: number;
	acknowledgedCount?: number;
	recipientCount?: number;
}

export const announcementExpired = (
	announcement: AnnouncementRecord,
	now = Date.now(),
) => !!announcement.expiresAt && Date.parse(announcement.expiresAt) <= now;

export const announcementNeedsAcknowledgment = (
	announcement: AnnouncementRecord,
	userId: string,
	now = Date.now(),
) =>
	announcement.presentation !== "inbox" &&
	announcement.isRecipient !== false &&
	announcement.authorId !== userId &&
	!announcement.acknowledgedAt &&
	!announcement.archivedAt &&
	!announcementExpired(announcement, now);

export const formatAnnouncementDate = (value: string) =>
	new Date(value).toLocaleString(appLocale(), zoneOptions());

export function announcementCanRead(
	announcement:
		| Pick<Announcement, "authorId" | "recipientIds" | "audience">
		| undefined,
	userId: string,
	manageAll = false,
): boolean {
	if (!announcement) return false;
	if (manageAll || announcement.authorId === userId) return true;
	if (Array.isArray(announcement.recipientIds))
		return announcement.recipientIds.includes(userId);
	return !announcement.audience || announcement.audience.kind === "all";
}

export function normalizeAnnouncementAudience(
	value: unknown,
	settings: SystemSettings,
): AnnouncementAudience {
	if (value === undefined) return { kind: "all", ids: [] };
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new Error("الجمهور المستهدف غير صالح");
	const input = value as AnnouncementAudience;
	if (
		!["all", "stations", "departments"].includes(input.kind) ||
		!Array.isArray(input.ids) ||
		input.ids.length > 100 ||
		input.ids.some((id) => typeof id !== "string")
	)
		throw new Error("الجمهور المستهدف غير صالح");
	const ids = [...new Set(input.ids)];
	if (input.kind === "all") {
		if (ids.length) throw new Error("لا تحدد جمهورًا فرعيًا عند النشر للجميع");
		return { kind: "all", ids: [] };
	}
	const allowed = new Set(
		input.kind === "stations"
			? stationsOf(settings).map((station) => station.id)
			: departmentsOf(settings)
					.filter((department) => !department.archived)
					.map((department) => department.id),
	);
	if (!ids.length || ids.some((id) => !allowed.has(id)))
		throw new Error("اختر محطات أو أقسامًا موجودة وفعالة");
	return { kind: input.kind, ids };
}

export function announcementAudienceIncludes(
	audience: AnnouncementAudience,
	user: User,
	settings: SystemSettings,
): boolean {
	if (audience.kind === "all") return true;
	const id =
		audience.kind === "stations"
			? user.stationId
			: findDepartmentId(user, departmentsOf(settings));
	return !!id && audience.ids.includes(id);
}

export interface AnnouncementRecipientReport {
	response?: AnnouncementResponse;
	userId: string;
	userName: string;
	stationId?: string;
	departmentId?: string;
	displayedAt?: string;
	openedAt?: string;
	acknowledgedAt?: string;
}
export interface AnnouncementReport {
	interaction?: AnnouncementInteractionSpec;
	responded: number;
	id: string;
	title: string;
	total: number;
	displayed: number;
	opened: number;
	acknowledged: number;
	recipients: AnnouncementRecipientReport[];
}
