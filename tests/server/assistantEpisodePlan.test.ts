import { expect, it } from "vitest";
import { answerAssistantEpisodePlan } from "../../src/server/assistantEpisodePlan";
import type { AuthContext } from "../../src/server/auth";
import { createTestServer } from "../helpers";

it("summarizes only the selected saved episode and linked, authorized guest profile without private fields", async () => {
	const server = await createTestServer();
	try {
		const { db } = server;
		const settings = db.getRow("settings", "singleton")!;
		db.writeRow("settings", settings.id, { ...settings.d, stations: [
			{ id: "gaza", name: "غزة", linkedIds: [] }, { id: "beirut", name: "بيروت", linkedIds: [] },
		] }, settings.p, null);
		db.writeRow("programs", "assistant-program-gaza", { id: "assistant-program-gaza", name: "برنامج غزة", stationId: "gaza" }, 0, null);
		db.writeRow("programs", "assistant-program-beirut", { id: "assistant-program-beirut", name: "برنامج بيروت", stationId: "beirut" }, 0, null);
		db.writeRow("guests", "assistant-plan-guest", {
			id: "assistant-plan-guest", fullName: "ضيف غزة", organization: "جامعة غزة", jobTitle: "باحث", specialty: "النقل العام",
			phone: "PRIVATE-PHONE", email: "PRIVATE-EMAIL", notes: "PRIVATE-NOTE", appearanceHistory: [{ episodeId: "prior", episodeTitle: "PRIVATE-HISTORY", programName: "سري", date: "2026-01-01" }],
		}, 0, null);
		const episode = (id: string, stationId: string) => ({
			id, stationId, title: `خطة ${stationId}`, programId: `assistant-program-${stationId}`,
			brief: { idea: `فكرة ${stationId}` },
			topics: [{ id: "topic-1", title: "النقل العام", angle: "الخدمات المحلية" }],
			guests: [{ id: "assistant-plan-guest", guestId: "assistant-plan-guest", guestName: "اسم في خطة الحلقة" }],
			questions: [{ id: "q1", episodeId: id, topicName: "النقل العام", questionText: "ما أثر النقل؟", orderIndex: 0, isAsked: false }, { id: "q2", episodeId: id, topicName: "خاص", questionText: "سؤال خاص بالضيف", orderIndex: 1, guestId: "assistant-plan-guest", isAsked: false }],
		});
		db.writeRow("episodes", "assistant-plan-gaza", episode("assistant-plan-gaza", "gaza"), 0, null);
		db.writeRow("episodes", "assistant-plan-beirut", episode("assistant-plan-beirut", "beirut"), 0, null);
		const actor = (allowedStation: string, canGuests: boolean) => ({
			user: { id: "assistant-editor", stationId: allowedStation, role: "SUPER_ADMIN" },
			roles: [],
			can: (permission: string) => ["guests.view", "guests.manage"].includes(permission) ? canGuests : true,
			moduleAllowed: (_module: string, station?: string) => !station || station === allowedStation,
		}) as unknown as AuthContext;
		const fakeSync = {
			collectionContext: (_auth: AuthContext, _collection: string, id: string) => {
				const row = db.getRow("episodes", id);
				return row ? { parent: { ...row, d: row.d } , rows: [] } : null;
			},
		} as never;
		const before = db.currentRev();
		const local = answerAssistantEpisodePlan(db, fakeSync, actor("gaza", true), "assistant-plan-gaza");
		expect(local).toMatchObject({ kind: "episode-plan", source: { stationId: "gaza" }, guests: [{ name: "ضيف غزة" }], guestSuggestions: [{ guestName: "ضيف غزة" }] });
		expect(JSON.stringify(local)).not.toMatch(/PRIVATE-PHONE|PRIVATE-EMAIL|PRIVATE-NOTE|PRIVATE-HISTORY|assistant-plan-beirut|فكرة beirut/);
		expect(answerAssistantEpisodePlan(db, fakeSync, actor("gaza", true), "assistant-plan-beirut")).toEqual({ kind: "unavailable", intent: "episode-plan" });
		const withoutGuestAccess = answerAssistantEpisodePlan(db, fakeSync, actor("gaza", false), "assistant-plan-gaza");
		expect(withoutGuestAccess).toMatchObject({ kind: "episode-plan", guests: [], guestSuggestions: [], guestKnowledgeAvailable: false });
		expect(JSON.stringify(withoutGuestAccess)).not.toMatch(/ضيف غزة|اسم في خطة الحلقة|سؤال خاص بالضيف|PRIVATE-/);
		expect(db.currentRev()).toBe(before);
	} finally {
		server.close();
	}
});
