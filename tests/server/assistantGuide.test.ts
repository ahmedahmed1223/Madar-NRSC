import { expect, it } from "vitest";
import { answerMadarAssistant } from "../../src/server/assistantRead";
import { buildAuthContext } from "../../src/server/auth";
import { SyncService } from "../../src/server/sync";
import { createTestServer, loginAgent } from "../helpers";

async function setup() {
	const fixture = await createTestServer({
		WORKSPACE_ASSISTANT_ENABLED: "true",
	});
	const { db } = fixture;
	const user = (role: string) =>
		db
			.listCollection("users")
			.find((row) => row.d.email === `${role}@akhbar.tv`)!;
	const ask = (question: string, role = "editor") =>
		answerMadarAssistant(
			db,
			new SyncService(db, fixture.dir),
			buildAuthContext(db, user(role).d, role),
			{ question },
		);
	return { ...fixture, ask, user };
}
const notFound = { kind: "guide-no-results" };

it("finds the selected help section with a local source and Arabic normalization", async () => {
	const { db, close, ask } = await setup();
	try {
		const revision = db.currentRev();
		expect(ask("دَلِيل  التَّحَقُّق بِخُطْوَتَيْن؟")).toMatchObject({
			kind: "guide-results",
			matches: [
				{
					id: "getting-started",
					path: "/help/getting-started",
					text: expect.stringContaining("التحقق بخطوتين"),
				},
			],
		});
		expect(ask("دليل")).toEqual({ kind: "guide-query-required" });
		expect(ask("كيف أجد الإعدادات العامة؟", "admin")).toMatchObject({
			kind: "guide-results", matches: [{path: "/help/admin"}],
		});
		expect(ask("كيف أجد الإعدادات العامة؟", "reporter")).toEqual(notFound);
		expect(ask("دليل   ؟")).toEqual({ kind: "guide-query-required" });
		expect(ask("دليل زئبقلايمكنانيوجد")).toEqual(notFound);
		expect(ask("مهامي اليوم ودليل الإعدادات")).toEqual({ kind: "unsupported" });
		expect(db.currentRev()).toBe(revision);
	} finally {
		close();
	}
});

it("filters candidates by permission, custom role screen, and module availability before scoring", async () => {
	const { db, close, ask, user } = await setup();
	try {
		expect(ask("دليل كتابة خبر")).toMatchObject({
			kind: "guide-results",
			matches: [{ path: "/help/write-story" }],
		});
		const editor = user("editor");
		db.writeRow(
			"users",
			editor.id,
			{ ...editor.d, customPermissions: ["!news.create"] },
			editor.p,
			null,
		);
		expect(ask("دليل كتابة خبر")).toEqual(notFound);
		db.writeRow("users", editor.id, editor.d, editor.p, null);
		const allowed = buildAuthContext(db, editor.d, "editor");
		const { findUserRole } = await import("../../src/shared/rbac");
		const role = findUserRole(editor.d, allowed.roles)!;
		const settings = db.getRow("settings", "singleton")!;
		db.writeRow("roles", role.id, { ...role, screens: ["tasks"] }, 0, null);
		expect(ask("دليل كتابة خبر")).toEqual(notFound);
		expect(ask("دليل تسليم الوردية")).toEqual(notFound);
		expect(ask("دليل متابعة مهمة")).toMatchObject({
			kind: "guide-results",
			matches: [{ path: "/help/tasks" }],
		});
		db.writeRow(
			"settings",
			"singleton",
			{ ...settings.d, moduleAccess: { tasks: { mode: "disabled" } } },
			settings.p,
			null,
		);
		expect(ask("دليل متابعة مهمة")).toEqual(notFound);
	} finally {
		close();
	}
});

it("never indexes admin or on-air procedures even for an elevated role", async () => {
	const { close, ask, app } = await setup();
	try {
		for (const subject of [
			"استعادة النسخ الاحتياطي",
			"تمرير البروومبتر",
			"تحكم الاستديو",
			"تغيير صلاحيات المدير",
		]) {
			expect(ask("دليل " + subject, "editor")).toEqual(notFound);
			expect(ask("دليل " + subject, "admin")).toEqual(notFound);
		}
		const editor = await loginAgent(app, "editor@akhbar.tv");
		const result = await editor
			.post("/api/v1/workspace-assistant")
			.set("X-NRCS-Client", "web")
			.send({ question: "دليل كتابة خبر" })
			.expect(200)
			.expect("Cache-Control", "no-store");
		expect(result.body.data).toMatchObject({
			kind: "guide-results",
			matches: [{ path: "/help/write-story" }],
		});
	} finally {
		close();
	}
});
