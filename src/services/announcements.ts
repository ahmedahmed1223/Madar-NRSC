import type {
	AnnouncementInteractionSpec,
	AnnouncementResponse,
	AnnouncementRecord,
	AnnouncementReport,
} from "../shared/announcements";
import { apiFetch } from "./http";

export const announcementsApi = {
	async remind(id: string, userIds: string[]) {
		return apiFetch<{ sent: number; answered: number; alreadySent: number; unavailable: number }>(
			`/api/v1/announcements/${encodeURIComponent(id)}/remind`,
			{ method: "POST", json: { userIds } },
		);
	},
	async list(): Promise<AnnouncementRecord[]> {
		const result = await apiFetch<{ rows: AnnouncementRecord[] }>(
			"/api/v1/announcements",
		);
		return result.rows || [];
	},
	async publish(input: {
		presentation?: "popup" | "inbox";
		interaction?: AnnouncementInteractionSpec;
		title: string;
		body: string;
		bodyHtml?: string;
		audience?: { kind: "all" | "stations" | "departments"; ids: string[] };
		expiresAt?: string;
	}) {
		return apiFetch("/api/v1/announcements", { method: "POST", json: input });
	},
	async respond(id: string, answer: string): Promise<AnnouncementResponse> {
		const { response } = await apiFetch<{ response: AnnouncementResponse }>(
			`/api/v1/announcements/${encodeURIComponent(id)}/respond`,
			{ method: "POST", json: { answer } },
		);
		return response;
	},
	async view(id: string) {
		return apiFetch(`/api/v1/announcements/${encodeURIComponent(id)}/view`, {
			method: "POST",
			json: {},
		});
	},
	async open(id: string) {
		return apiFetch(`/api/v1/announcements/${encodeURIComponent(id)}/open`, {
			method: "POST",
			json: {},
		});
	},
	async acknowledge(id: string) {
		return apiFetch(`/api/v1/announcements/${encodeURIComponent(id)}/ack`, {
			method: "POST",
			json: {},
		});
	},
	async report(id: string): Promise<AnnouncementReport> {
		const result = await apiFetch<{ data: AnnouncementReport }>(
			`/api/v1/announcements/${encodeURIComponent(id)}/report`,
		);
		return result.data;
	},
	async archive(id: string) {
		return apiFetch(`/api/v1/announcements/${encodeURIComponent(id)}/archive`, {
			method: "PATCH",
			json: {},
		});
	},
};
