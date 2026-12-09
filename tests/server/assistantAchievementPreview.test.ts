import request from "supertest";
import { expect, it } from "vitest";
import { answerMadarAssistant } from "../../src/server/assistantRead";
import { buildAuthContext } from "../../src/server/auth";
import { SyncService } from "../../src/server/sync";
import { recordWorkLogCompletion } from "../../src/server/workLogCompletions";
import { createTestServer, loginAgent } from "../helpers";

const question = "جهّز مسودة إنجاز";
const now = Date.parse("2026-12-07T22:15:00Z");
const endpoint = "/api/v1/workspace-assistant";

async function setup() {
	const server = await createTestServer({
		WORKSPACE_ASSISTANT_ENABLED: "true",
	});
	const { db } = server;
	const employee = (role: string) =>
		db
			.listCollection("users")
			.find((row) => row.d.email === `${role}@akhbar.tv`)!;
	const me = employee("editor");
	const other = employee("journalist");
	const settings = db.getRow("settings", "singleton")!;
	db.writeRow(
		"settings",
		"singleton",
		{ ...settings.d, defaultTimezone: "Asia/Gaza" },
		settings.p,
		null,
	);
	const template = {
		id: "report",
		title: "إعداد تقرير",
		titleFieldId: "title",
		reviewRequired: true,
		fields: [
			{ id: "title", kind: "text", label: "عنوان الإنجاز", required: true },
			{
				id: "details",
				kind: "longText",
				label: "تفاصيل التسليم",
				required: true,
			},
			{
				id: "manager",
				kind: "text",
				label: "تعليق المشرف",
				managerOnly: true,
				required: true,
			},
		],
	};
	const setConfig = (templates = [template], graceDays = 2) =>
		db.writeRow(
			"workLogConfigs",
			me.d.departmentId,
			{ departmentId: me.d.departmentId, graceDays, templates },
			0,
			null,
		);
	setConfig();
	const task = (id: string, more = {}, receipt = true) => {
		const row = db.writeRow(
			"tasks",
			id,
			{
				id,
				title: "التقرير المسند",
				assigneeId: me.id,
				status: "COMPLETED",
				completedAt: "2026-12-07T22:01:00Z",
				...more,
			},
			0,
			null,
		);
		if (receipt) recordWorkLogCompletion(db, "tasks", row.d);
		return row;
	};
	const ask = (taskId?: string, templateId?: string, role = "editor") =>
		answerMadarAssistant(
			db,
			new SyncService(db, server.dir),
			buildAuthContext(db, employee(role).d, role),
			{ question, taskId, templateId },
			now,
		);
	return { ...server, setConfig, template, task, ask, me, other };
}

it("proposes a local preview from a confirmed, owned assignment, shows required fields, never writes", async () => {
	const { db, close, task, ask } = await setup();
	try {
		task("done-assignment");
		const rev = db.currentRev();
		expect(ask("done-assignment")).toMatchObject({
			kind: "achievement-preview",
			timeZone: "Asia/Gaza",
			workDate: "2026-12-08",
			source: {
				id: "done-assignment",
				title: "التقرير المسند",
				path: "/tasks/done-assignment",
			},
			template: { id: "report", title: "إعداد تقرير" },
			draft: {
				templateId: "report",
				values: { title: "التقرير المسند" },
				source: { kind: "task", id: "done-assignment" },
			},
			missingFields: ["تفاصيل التسليم"],
			validationIssue: expect.stringContaining("تفاصيل التسليم"),
		});
		expect(JSON.stringify(ask("done-assignment"))).not.toContain(
			"تعليق المشرف",
		);
		expect(db.listCollection("workLogEntries")).toHaveLength(0);
		expect(db.currentRev()).toBe(rev);
	} finally {
		close();
	}
});

it("never chooses a template without review when several are available and respects registration grace", async () => {
	const { close, task, ask, setConfig, template } = await setup();
	try {
		task("available");
		task("old", { completedAt: "2026-12-01T10:00:00Z" });
		task("carried-date", { workDate: "2026-12-07" });
		setConfig([template, { ...template, id: "other", title: "متابعة خبر" }]);
		expect(ask("carried-date", "report")).toMatchObject({
			kind: "achievement-preview",
			workDate: "2026-12-07",
		});
		expect(ask("available")).toMatchObject({
			kind: "achievement-template-required",
			templates: [{ id: "report" }, { id: "other" }],
		});
		expect(ask("available", "other")).toMatchObject({
			kind: "achievement-preview",
			template: { id: "other" },
		});
		expect(ask("available", "foreign-template")).toMatchObject({
			kind: "achievement-template-required",
		});
		expect(ask("old")).toMatchObject({
			kind: "achievement-blocked",
			reason: "date",
			message: expect.stringContaining("انتهت مهلة"),
		});
	} finally {
		close();
	}
});

it("requires a lawful task and never treats an open, unstamped or bridge task as confirmed", async () => {
	const { close, task, ask, other } = await setup();
	try {
		task("other-owned", { assigneeId: other.id });
		task("unconfirmed", { status: "IN_REVIEW" });
		task("unstamped", { completedAt: undefined });
		task("bridge", { cgOrigin: "cgDaily" });
		task("deleted", { deletedAt: "2026-12-01" });
		task("no-receipt", {}, false);
		expect(ask()).toEqual({
			kind: "context-required",
			intent: "achievement-draft",
		});
		const unavailable = { kind: "unavailable", intent: "achievement-draft" };
		for (const id of ["other-owned", "deleted", "not-found"])
			expect(ask(id)).toEqual(unavailable);
		for (const id of ["unconfirmed", "unstamped", "bridge", "no-receipt"])
			expect(ask(id)).toEqual({
				kind: "achievement-blocked",
				reason: "unconfirmed",
			});
	} finally {
		close();
	}
});

it("rejects delegated/forged fields and treats another employee’s task like a missing task over HTTP", async () => {
	const { app, db, close, task, other } = await setup();
	try {
		task("http-other", { assigneeId: other.id });
		const editor = await loginAgent(app, "editor@akhbar.tv");
		const send = (body: object) =>
			editor.post(endpoint).set("X-NRCS-Client", "web").send(body);
		const rev = db.currentRev();
		await request(app)
			.post(endpoint)
			.set("X-NRCS-Client", "web")
			.send({ question, taskId: "http-other" })
			.expect(401);
		await send({
			question,
			taskId: "http-other",
			employeeId: other.id,
			values: { title: "forged" },
		}).expect(400);
		const hidden = await send({ question, taskId: "http-other" }).expect(404);
		const unknown = await send({ question, taskId: "missing" }).expect(404);
		expect(hidden.body).toEqual(unknown.body);
		expect(db.currentRev()).toBe(rev);
	} finally {
		close();
	}
});
