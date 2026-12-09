import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createTaskAutomationRehearsalOutbox } from "../../src/server/taskAutomationRehearsalOutbox";
import { NewsroomDatabase } from "../../src/server/db";
import { PostgresDatabase } from "../../src/server/postgres/driver";

const native = process.env.TEST_DATABASE_ENGINE === "postgresql";
const station = "synthetic-station";
const actor = {
	userId: "synthetic-administrator",
	sessionId: "synthetic-session",
};
const outsider = {
	userId: "synthetic-other",
	sessionId: "synthetic-other-session",
};
const task = {
	id: "test-only-task",
	stationId: station,
	title: "private fixture text",
	status: "IN_PROGRESS",
};
const approval = {
	enabled: true,
	stationId: station,
	ruleVersion: "immutable-test-version",
} as const;
const event = () => ({
	eventId: randomUUID(),
	actionKey: "audit-observation",
	ruleVersion: approval.ruleVersion,
	taskId: task.id,
});

function fixture() {
	const directory = mkdtempSync(join(tmpdir(), "madar-a03-a06-"));
	const schema = "madar_auto_" + randomBytes(8).toString("hex");
	const url = native ? process.env.POSTGRES_TEST_URL : undefined;
	if (
		native &&
		(!url ||
			new URL(url).hostname !== "127.0.0.1" ||
			new URL(url).pathname !== "/madar_compatibility")
	)
		throw new Error(
			"Requires a disposable loopback Madar PostgreSQL test database",
		);
	const construct = () =>
		new NewsroomDatabase(
			directory,
			native ? { engine: "postgresql", schema } : undefined,
			url,
		);
	let db = construct();
	db.writeRow(
		"settings",
		"singleton",
		{ stations: [{ id: station, name: "محطة اختبار", isMain: true }] },
		0,
		null,
	);
	for (const who of [actor, outsider]) {
		db.writeRow(
			"users",
			who.userId,
			{
				id: who.userId,
				fullName: who.userId,
				isActive: true,
				role: "SUPER_ADMIN",
				stationId: station,
			},
			0,
			null,
		);
		db.createSession(who.sessionId, who.userId, 60_000, undefined, undefined);
	}
	let enabled = true;
	const bind = () =>
		createTaskAutomationRehearsalOutbox(db, {
			mode: "synthetic-rehearsal",
			stationId: station,
			readApproval: () => (enabled ? approval : undefined),
		});
	return {
		db,
		store: bind(),
		disable: () => {
			enabled = false;
		},
		reopen: () => {
			db.close();
			db = construct();
			return { db, store: bind() };
		},
		close: () => {
			db.close();
			try {
				if (url) {
					const cleanup = new PostgresDatabase(url, {
						schema,
						acquireAppLock: false,
					});
					try {
						cleanup.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE');
					} finally {
						cleanup.close();
					}
				}
			} finally {
				rmSync(directory, { recursive: true, force: true });
			}
		},
	};
}
function enqueue(
	db: NewsroomDatabase,
	store: ReturnType<typeof createTaskAutomationRehearsalOutbox>,
	e: ReturnType<typeof event>,
) {
	return db.transaction(() => {
		db.writeRow("tasks", task.id, task, 0, null);
		return store.enqueue(actor, e);
	});
}

it("requires the source transaction, atomically enqueues with it, and survives worker restart or lost acknowledgment once", () => {
	const f = fixture();
	try {
		const e = event();
		expect(() => f.store.enqueue(actor, e)).toThrow(
			"AUTOMATION_TRANSACTION_REQUIRED",
		);
		expect(() =>
			f.db.transaction(() => {
				f.db.writeRow("tasks", task.id, task, 0, null);
				f.store.enqueue(actor, e);
				throw new Error("rollback synthetic business");
			}),
		).toThrow("rollback synthetic business");
		expect(f.db.getRow("tasks", task.id)).toBeNull();
		expect(f.db.listMetadataWithPrefix("task_automation_outbox:")).toEqual([]);
		const pending = enqueue(f.db, f.store, e);
		expect(pending).toMatchObject({
			state: "pending",
			attempts: 0,
			correlationId: expect.any(String),
		});
		const worker = f.reopen();
		const before = worker.db.getRow("tasks", task.id);
		const recorded = worker.store.retry(actor, e);
		expect(recorded).toMatchObject({
			state: "recorded",
			attempts: 1,
			correlationId: pending.correlationId,
		});
		const recovered = f.reopen();
		expect(recovered.store.retry(actor, e)).toEqual(recorded);
		expect(recovered.db.getRow("tasks", task.id)).toEqual(before);
		expect(recovered.db.listCollection("notifications")).toEqual([]);
		expect(
			recovered.db
				.listCollection("auditLogs")
				.filter((row) => row.d.actionType === "AUTOMATION_REHEARSAL_RETRY"),
		).toHaveLength(1);
		expect(
			JSON.stringify(
				recovered.db.listMetadataWithPrefix("task_automation_outbox:"),
			),
		).not.toContain(task.title);
	} finally {
		f.close();
	}
});

it("rejects lost scope and foreign ownership, and never executes a disabled or stale observation", () => {
	const f = fixture();
	try {
		const e = event();
		enqueue(f.db, f.store, e);
		expect(() => f.store.retry(outsider, e)).toThrow("AUTOMATION_UNAVAILABLE");
		const user = f.db.getRow("users", actor.userId)!;
		f.db.writeRow(
			"users",
			user.id,
			{ ...user.d, isActive: false },
			user.p,
			null,
		);
		expect(() => f.store.retry(actor, e)).toThrow("AUTOMATION_UNAVAILABLE");
		f.db.writeRow("users", user.id, user.d, user.p, null);
		f.db.writeRow("tasks", task.id, { ...task, status: "DONE" }, 0, null);
		expect(f.store.retry(actor, e)).toMatchObject({
			state: "blocked",
			reason: "source_changed",
		});
		const e2 = event();
		enqueue(f.db, f.store, e2);
		f.disable();
		expect(f.store.retry(actor, e2)).toMatchObject({
			state: "blocked",
			reason: "policy_disabled",
		});
		expect(
			f.db
				.listCollection("auditLogs")
				.every((row) => row.d.details.includes("blocked")),
		).toBe(true);
	} finally {
		f.close();
	}
});

it("rolls back a failed audit effect and retries with a sanitized result instead of leaking the error", () => {
	const f = fixture();
	try {
		const e = event();
		enqueue(f.db, f.store, e);
		const write = f.db.writeRow.bind(f.db);
		const spy = vi.spyOn(f.db, "writeRow").mockImplementation((...args) => {
			const result = write(...args);
			if (args[0] === "auditLogs")
				throw new Error("private synthetic effect interruption");
			return result;
		});
		expect(() => f.store.retry(actor, e)).toThrow(/^AUTOMATION_UNAVAILABLE$/);
		spy.mockRestore();
		expect(f.db.listCollection("auditLogs")).toEqual([]);
		expect(f.store.retry(actor, e)).toMatchObject({
			state: "recorded",
			attempts: 1,
		});
	} finally {
		f.close();
	}
});

it("is off by default and refuses executable action names or receipts inside a savepoint", () => {
	const f = fixture();
	try {
		const e = event();
		const notEnabled = createTaskAutomationRehearsalOutbox(f.db);
		expect(() => notEnabled.enqueue(actor, e)).toThrow("AUTOMATION_DISABLED");
		expect(() =>
			f.store.enqueue(actor, { ...e, actionKey: "send-webhook" }),
		).toThrow("AUTOMATION_INVALID_EVENT");
		enqueue(f.db, f.store, e);
		expect(() => f.db.transaction(() => f.store.retry(actor, e))).toThrow(
			"AUTOMATION_OUTER_TRANSACTION_REQUIRED",
		);
		expect(f.db.listCollection("auditLogs")).toEqual([]);
		expect(f.store.retry(actor, e)).toMatchObject({ state: "recorded" });
	} finally {
		f.close();
	}
});
