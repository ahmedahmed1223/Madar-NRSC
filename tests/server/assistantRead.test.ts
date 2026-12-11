import { expect, it } from "vitest";
import { answerMadarAssistant } from "../../src/server/assistantRead";
import { buildAuthContext } from "../../src/server/auth";
import { SyncService } from "../../src/server/sync";
import { createTestServer } from "../helpers";

const now = Date.parse("2026-12-07T22:15:00Z"); // December 8 in Gaza.

async function fixture() {
	const server = await createTestServer();
	const { db } = server;
	const employee = (role: string) =>
		db
			.listCollection("users")
			.find((row) => row.d.email === `${role}@akhbar.tv`)!;
	const auth = (role: string, deny: string[] = []) => {
		const context = buildAuthContext(db, employee(role).d, role);
		return {
			...context,
			can: (permission: string) =>
				!deny.includes(permission) && context.can(permission),
		};
	};
	const ask = (
		question: unknown,
		role = "editor",
		handoverId?: unknown,
		deny?: string[],
	) =>
		answerMadarAssistant(
			db,
			new SyncService(db, server.dir),
			auth(role, deny),
			{ question, handoverId },
			now,
		);
	return { ...server, employee, ask };
}

it("answers in station time and returns only the signed-in employee’s eligible task fields", async () => {
	const { db, close, employee, ask } = await fixture();
	try {
		const settings = db.getRow("settings", "singleton")!;
		db.writeRow(
			"settings",
			"singleton",
			{ ...settings.d, defaultTimezone: "Asia/Gaza" },
			settings.p,
			null,
		);
		const me = employee("editor").id;
		const other = employee("journalist").id;
		const task = (id: string, dueDate: string, data = {}) =>
			db.writeRow(
				"tasks",
				id,
				{
					id,
					title: id,
					status: "OPEN",
					assigneeId: me,
					dueDate,
					description: "not returned",
					...data,
				},
				-100,
				null,
			);
		task("assistant-overdue", "2026-12-07T15:00:00Z", {
			createdAt: "2026-12-06T14:00:00Z",
			editHistory: [
				{ at: "2026-12-07T17:00:00.125+02:00", reason: "private edit note" },
			],
			statusHistory: [{ at: "2026-12-07T15:05:00+00:00" }],
		});
		task("assistant-today", "2026-12-08");
		task("assistant-tomorrow", "2026-12-09");
		task("assistant-closed", "2026-12-08", { status: "COMPLETED" });
		task("assistant-deleted", "2026-12-08", { deletedAt: "2026-12-06" });
		task("assistant-other", "2026-12-08", { assigneeId: other });
		const rev = db.currentRev();
		const answer = ask("  مهامي   اليوم؟ ");
		expect(answer).toMatchObject({
			kind: "my-tasks-today",
			day: "2026-12-08",
			timeZone: "Asia/Gaza",
			complete: true,
			tasks: [
				{
					id: "assistant-overdue",
					when: "overdue",
					path: "/tasks/assistant-overdue",
					recordedAt: "2026-12-07T15:05:00.000Z",
				},
				{
					id: "assistant-today",
					when: "today",
					path: "/tasks/assistant-today",
				},
			],
		});
		expect(JSON.stringify(answer)).not.toMatch(
			/not returned|private edit note|assistant-other|assistant-closed|assistant-deleted|assistant-tomorrow/,
		);
		expect(db.currentRev()).toBe(rev);
	} finally {
		close();
	}
});

it("does not treat a denied task screen as a successfully empty result", async () => {
	const { db, close, ask } = await fixture();
	try {
		const settings = db.getRow("settings", "singleton")!;
		db.writeRow(
			"settings",
			"singleton",
			{ ...settings.d, moduleAccess: { tasks: { mode: "disabled" } } },
			settings.p,
			null,
		);
		expect(ask("مهامي اليوم")).toEqual({
			kind: "unavailable",
			intent: "my-tasks-today",
		});
	} finally {
		close();
	}
});

it("answers management wait questions from the same station-level C04 snapshot and refuses personal or guessed cross-scope queries", async () => {
	const { db, close, employee, ask } = await fixture();
	try {
		const admin = employee("admin");
		db.writeRow("users", admin.id, { ...admin.d, stationId: "gaza" }, admin.p, null);
		const settings = db.getRow("settings", "singleton")!;
		db.writeRow("settings", settings.id, { ...settings.d, defaultTimezone: undefined }, settings.p, null);
		const before = db.currentRev();
		const answer = ask("مُلخّص انتظار المهام؟", "admin");
		expect(answer).toMatchObject({
			kind: "management-task-wait",
			source: {
				path: "/work-log-reports",
				stationId: "gaza",
				from: expect.any(String),
				to: expect.any(String),
				timeZone: "UTC",
				timeZoneSource: "utc-fallback",
			},
			definition: {
				basis: "current-stage-at-as-of",
				p50: "median",
				p95: "nearest-rank",
			},
			forecast: { status: "insufficient", reason: "registered-time-zone-required" },
		});
		if (answer.kind !== "management-task-wait") throw new Error("expected scoped wait metrics");
		expect(answer.forecastNote).toContain("ليس فترة ثقة إحصائية");
		expect(JSON.stringify(answer)).not.toMatch(/employee|assigneeId|taskId|fixture-operator/);
		expect(ask("ملخص انتظار المهام", "editor")).toEqual({
			kind: "unavailable",
			intent: "management-task-wait",
		});
		expect(ask("ملخص انتظار المهام لقسم آخر", "admin")).toEqual({ kind: "unsupported" });
		expect(db.currentRev()).toBe(before);
	} finally {
		close();
	}
});

it("uses the canonical published-handover and linked-record permissions, without acknowledging it", async () => {
	const { db, close, employee, ask } = await fixture();
	try {
		const id = "assistant-handover";
		const authorId = employee("journalist").id;
		const target = "assistant-hidden-news";
		db.writeRow("news", target, { id: target, title: "hidden title" }, 0, null);
		const data = {
			id,
			state: "PUBLISHED",
			departmentId: "newsroom",
			sourceDate: "2026-12-07",
			recipientDate: "2026-12-08",
			sourceShift: "EVENING",
			recipientShift: "MORNING",
			authorId,
			title: "تسليم الصباح",
			note: "متابعة المواد المفتوحة",
			publishedAt: "2026-12-07T21:00:00Z",
			references: [{ collection: "news", id: target, note: "hidden note" }],
		};
		db.writeRow("shiftHandovers", id, data, 0, null);
		db.writeRow(
			"shiftHandovers",
			"assistant-draft",
			{ ...data, id: "assistant-draft", state: "DRAFT" },
			0,
			null,
		);
		const rev = db.currentRev();
		const question = "لخّص تسليم الوردية";
		expect(ask(question, "editor", id, ["news.view"])).toMatchObject({
			kind: "handover-summary",
			source: {
				id,
				path: "/roster/handover/assistant-handover",
				title: "تسليم الصباح",
				note: "متابعة المواد المفتوحة",
				references: [],
			},
		});
		expect(ask(question, "crew", id)).toEqual({
			kind: "unavailable",
			intent: "handover-summary",
		});
		expect(ask(question, "journalist", "assistant-draft")).toEqual({
			kind: "unavailable",
			intent: "handover-summary",
		});
		expect(ask(question, "editor")).toEqual({
			kind: "context-required",
			intent: "handover-summary",
		});
		expect(db.listCollection("handoverReceipts")).toEqual([]);
		expect(db.currentRev()).toBe(rev);
	} finally {
		close();
	}
});

it("has no general dispatch, write path, or implicit achievement execution", async () => {
	const { db, close, ask } = await fixture();
	try {
		const rev = db.currentRev();
		expect(ask("مهامي اليوم وانشر النشرة")).toEqual({ kind: "unsupported" });
		expect(ask({ question: "مهامي اليوم", userId: "forged" })).toEqual({
			kind: "unsupported",
		});
		expect(ask("جهّز مسودة إنجاز")).toEqual({
			kind: "context-required",
			intent: "achievement-draft",
		});
		expect(db.currentRev()).toBe(rev);
	} finally {
		close();
	}
});

it("follows real task cursors and does not present a bounded result as complete", async () => {
	const { db, close, employee, ask } = await fixture();
	try {
		const me = employee("editor").id;
		const addTask = (id: string, dueDate: string, position: number) =>
			db.writeRow(
				"tasks",
				id,
				{ id, title: id, status: "TODO", assigneeId: me, dueDate },
				position,
				null,
			);
		db.transaction(() => {
			for (let i = 0; i < 115; i++)
				addTask(`later-${i}`, "2026-12-09", -1000 + i);
			addTask("today-on-page-two", "2026-12-07T23:10:00Z", -800);
		});
		const first = ask("ما المطلوب مني اليوم؟");
		expect(first).toMatchObject({
			kind: "my-tasks-today",
			complete: true,
			tasks: [{ id: "today-on-page-two" }],
		});
		db.transaction(() => {
			for (let i = 0; i < 35; i++)
				addTask(`overdue-${i}`, "2026-12-06", -800 + i);
		});
		const limited = ask("مهامي اليوم");
		expect(limited).toMatchObject({ kind: "my-tasks-today", complete: false });
		if (limited.kind !== "my-tasks-today")
			throw new Error("expected task facts");
		expect(limited.tasks).toHaveLength(30);
		expect(limited.tasks.every((task) => task.when === "overdue")).toBe(true);
	} finally {
		close();
	}
});
