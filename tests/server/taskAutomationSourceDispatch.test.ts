import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { NewsroomDatabase } from "../../src/server/db";
import { createTaskAutomationSourceDispatch } from "../../src/server/taskAutomationSourceDispatch";
import { createTestServer, loginAgent } from "../helpers";

const flag = { EXPERIMENTAL_TASK_BLOCKED_LEDGER: "true" };
const web = { "X-NRCS-Client": "web" };
const probe = (db: NewsroomDatabase) =>
	db
		.listCollection("auditLogs")
		.filter((r) => r.d.actionType === "TASK_AUTOMATION_ESCALATION_AUDIT");
const journal = (db: NewsroomDatabase) =>
	db
		.listMetadataWithPrefix("task_rule_source_dispatch:v1:")
		.sort((left, right) => left.key.localeCompare(right.key));

async function fixture(server: Awaited<ReturnType<typeof createTestServer>>) {
	const { db, app } = server;
	const operator = db.getRow("users", "usr-1")!;
	db.writeRow(
		"users",
		operator.id,
		{ ...operator.d, stationId: "gaza" },
		operator.p,
		null,
	);
	const reviewer = await loginAgent(app, "admin@akhbar.tv");
	const draftId = randomUUID();
	const rule = {
		event: "task.blocked",
		conditions: [],
		actions: ["department_escalation"],
	};
	await reviewer
		.post("/api/v1/task-rule-drafts/" + draftId + "/versions")
		.set(web)
		.send({ requestId: randomUUID(), expectedRevision: 0, rule })
		.expect(200);
	const send = async (status: string, baseV?: number) => {
		const result = await reviewer
			.post("/api/v1/data/sync")
			.set(web)
			.send({
				ops: [
					{
						c: "tasks",
						id: "source-fixture",
						op: "upsert",
						baseV,
						d: {
							id: "source-fixture",
							title: "نص تجريبي غير مسجل",
							status,
							priority: "NORMAL",
							departmentId: "newsroom",
							stationId: "gaza",
							...(status === "BLOCKED"
								? { blockedReason: "وصف خاص لا ينسخ" }
								: {}),
						},
					},
				],
			})
			.expect(200);
		expect(result.body.results[0].ok).toBe(true);
		return result.body.results[0].row.v as number;
	};
	await send("BLOCKED", await send("TODO"));
	const row = db["db"]
		.prepare("SELECT version FROM task_blocked_ledger WHERE task_id = ?")
		.get("source-fixture") as { version: number };
	const session = db
		.listSessions(new Date().toISOString())
		.find((s) => s.userId === "usr-1")!;
	const actor = { userId: session.userId, sessionId: session.id };
	const command = { eventId: row.version, draftId, ruleVersion: 1 };
	const approval = {
		approvalId: randomUUID(),
		dbId: db.dbId,
		actorId: actor.userId,
		stationId: "gaza",
		draftId,
		ruleVersion: 1,
		expiresAt: new Date(Date.now() + 60_000).toISOString(),
		mode: "internal-audit" as const,
	};
	return { actor, command, approval };
}

function ensureSyntheticPg(raw: string) {
	const url = new URL(raw);
	if (
		!["postgresql:", "postgres:"].includes(url.protocol) ||
		!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
		!["madar_ci", "madar_compatibility"].includes(url.username) ||
		url.pathname !== "/" + url.username ||
		url.search ||
		url.hash
	)
		throw new Error("Use a disposable Madar loopback database");
}

for (const engine of ["sqlite", "postgresql"] as const) {
	it.skipIf(engine === "postgresql" && !process.env.POSTGRES_TEST_URL)(
		`canonical dispatch coalesces replay, rolls back both audit and receipt, and denies changed authority on ${engine}`,
		async () => {
			if (engine === "postgresql")
				ensureSyntheticPg(process.env.POSTGRES_TEST_URL!);
			const server = await createTestServer({
				...flag,
				DATABASE_ENGINE: engine,
			});
			let retryDb: NewsroomDatabase | undefined;
			try {
				const { actor, command, approval } = await fixture(server);
				const { db } = server;
				const task = db.getRow("tasks", "source-fixture"),
					notifications = db.listCollection("notifications");
				expect(
					createTaskAutomationSourceDispatch(db).dispatch(actor, command),
				).toEqual({ code: "DISABLED" });
				expect(journal(db)).toEqual([]);
				let active: typeof approval | undefined = approval;
				const readApproval = () => active;
				const worker = createTaskAutomationSourceDispatch(db, readApproval);
				expect(worker.stage(actor, command)).toEqual({
					code: "SOURCE_TRANSACTION_REQUIRED",
				});
				expect(
					db.transaction(() =>
						worker.stage(actor, { ...command, eventId: command.eventId + 1 }),
					),
				).toEqual({ code: "UNAVAILABLE" });
				expect(journal(db)).toEqual([]);
				expect(() =>
					db.transaction(() => {
						expect(worker.stage(actor, command)).toMatchObject({
							state: "pending",
						});
						throw new Error("controlled outer rollback");
					}),
				).toThrow("controlled outer rollback");
				expect(journal(db)).toEqual([]);
				const originalSet = db.setMeta.bind(db);
				const writeInterrupted = vi
					.spyOn(db, "setMeta")
					.mockImplementation((key, value) => {
						if (key.endsWith(":budget"))
							throw new Error("controlled admission interruption");
						originalSet(key, value);
					});
				try {
					expect(db.transaction(() => worker.stage(actor, command))).toEqual({
						code: "UNAVAILABLE",
					});
				} finally {
					writeInterrupted.mockRestore();
				}
				expect(journal(db)).toEqual([]);
				const staged = db.transaction(() => worker.stage(actor, command));
				expect(staged).toMatchObject({
					state: "pending",
					correlationId: expect.any(String),
				});
				expect(db.transaction(() => worker.stage(actor, command))).toEqual(
					staged,
				);
				expect(probe(db)).toEqual([]);
				expect(
					journal(db).find((row) => row.key.endsWith(":budget"))?.value,
				).toBe("1");
				expect(JSON.stringify(journal(db))).not.toContain("وصف خاص");
				expect(db.transaction(() => worker.dispatch(actor, command))).toEqual({
					code: "OUTER_TRANSACTION_REQUIRED",
				});
				active = { ...approval, approvalId: randomUUID() };
				expect(worker.dispatch(actor, command)).toEqual({
					code: "UNAVAILABLE",
				});
				active = { ...approval, dbId: randomUUID() };
				expect(worker.dispatch(actor, command)).toEqual({
					code: "UNAVAILABLE",
				});
				active = approval;
				const pendingBeforeExpiry = journal(db);
				const effectsBeforeExpiry = probe(db);
				const receiptsBeforeExpiry = db.listMetadataWithPrefix(
					"task_rule_pilot_receipt:",
				);
				const noticesBeforeExpiry = db.listCollection("notifications");
				const expiryClock = vi
					.spyOn(Date, "now")
					.mockReturnValue(Date.parse(approval.expiresAt));
				try {
					expect(worker.dispatch(actor, command)).toEqual({ code: "DISABLED" });
				} finally {
					expiryClock.mockRestore();
				}
				expect(journal(db)).toEqual(pendingBeforeExpiry);
				expect(probe(db)).toEqual(effectsBeforeExpiry);
				expect(db.listMetadataWithPrefix("task_rule_pilot_receipt:")).toEqual(
					receiptsBeforeExpiry,
				);
				expect(db.listCollection("notifications")).toEqual(noticesBeforeExpiry);

				// A native row lock can wait after initial admission. Simulate the
				// authority changing while that exact already-admitted item is locked.
				const lock = db.lockMeta.bind(db);
				for (const boundary of ["revoked", "exact-expiry"] as const) {
					const clock = vi.spyOn(Date, "now");
					const pause = vi
						.spyOn(db, "lockMeta")
						.mockImplementation((key, initial) => {
							const value = lock(key, initial);
							if (
								key.startsWith("task_rule_source_dispatch:") &&
								!key.endsWith(":budget")
							) {
								if (boundary === "revoked") active = undefined;
								else clock.mockReturnValue(Date.parse(approval.expiresAt));
							}
							return value;
						});
					try {
						expect(worker.dispatch(actor, command)).toEqual({
							code: "UNAVAILABLE",
						});
					} finally {
						pause.mockRestore();
						clock.mockRestore();
						active = approval;
					}
					expect(journal(db)).toEqual(pendingBeforeExpiry);
					expect(probe(db)).toEqual(effectsBeforeExpiry);
					expect(db.listMetadataWithPrefix("task_rule_pilot_receipt:")).toEqual(
						receiptsBeforeExpiry,
					);
					expect(db.listCollection("notifications")).toEqual(
						noticesBeforeExpiry,
					);
				}

				const commitMeta = db.setMeta.bind(db);
				const withdrawDuringEffect = vi
					.spyOn(db, "setMeta")
					.mockImplementation((key, value) => {
						commitMeta(key, value);
						if (key.startsWith("task_rule_pilot_receipt:")) active = undefined;
					});
				try {
					expect(worker.dispatch(actor, command)).toEqual({
						code: "UNAVAILABLE",
					});
				} finally {
					withdrawDuringEffect.mockRestore();
					active = approval;
				}
				expect(journal(db)).toEqual(pendingBeforeExpiry);
				expect(probe(db)).toEqual(effectsBeforeExpiry);
				expect(db.listMetadataWithPrefix("task_rule_pilot_receipt:")).toEqual(
					receiptsBeforeExpiry,
				);
				expect(db.listCollection("notifications")).toEqual(noticesBeforeExpiry);

				const store = db.setMeta.bind(db);
				const failure = vi
					.spyOn(db, "setMeta")
					.mockImplementation((key, value) => {
						if (
							key.startsWith("task_rule_source_dispatch:") &&
							value.includes('"state":"recorded"')
						)
							throw new Error("synthetic write failure");
						store(key, value);
					});
				try {
					expect(worker.dispatch(actor, command)).toEqual({
						code: "UNAVAILABLE",
					});
				} finally {
					failure.mockRestore();
				}
				expect(probe(db)).toEqual([]);
				expect(db.listMetadataWithPrefix("task_rule_pilot_receipt:")).toEqual(
					[],
				);
				expect(db.transaction(() => worker.stage(actor, command))).toEqual(
					staged,
				);
				retryDb =
					engine === "sqlite" ? new NewsroomDatabase(server.dir) : undefined;
				const activeDb = retryDb ?? db;
				const retry = createTaskAutomationSourceDispatch(
					activeDb,
					readApproval,
				);
				const committed = retry.dispatch(actor, command);
				expect(committed).toMatchObject({
					state: "recorded",
					receiptId: expect.any(String),
				});
				expect(retry.dispatch(actor, command)).toEqual(committed);
				expect(activeDb.transaction(() => retry.stage(actor, command))).toEqual(
					committed,
				);
				expect(probe(activeDb)).toHaveLength(1);
				expect(activeDb.getRow("tasks", "source-fixture")).toEqual(task);
				expect(activeDb.listCollection("notifications")).toEqual(notifications);

				// A metadata receipt cannot authenticate a corrupt canonical audit.
				const [audit] = probe(activeDb);
				const ledgerBefore = journal(activeDb);
				const receiptPrefix = "task_rule_pilot_receipt:";
				const receiptsBefore = activeDb.listMetadataWithPrefix(receiptPrefix);
				const damaged = activeDb.writeRow(
					"auditLogs",
					audit.id,
					{ ...audit.d, targetId: "unrelated-task" },
					audit.p,
					null,
				);
				const damagedRev = activeDb.currentRev();
				expect(retry.dispatch(actor, command)).toEqual({ code: "UNAVAILABLE" });
				expect(activeDb.transaction(() => retry.stage(actor, command))).toEqual(
					{ code: "UNAVAILABLE" },
				);
				expect(activeDb.getRow("auditLogs", audit.id)).toEqual(damaged);
				expect(activeDb.currentRev()).toBe(damagedRev);
				expect(journal(activeDb)).toEqual(ledgerBefore);
				expect(activeDb.listMetadataWithPrefix(receiptPrefix)).toEqual(
					receiptsBefore,
				);
				activeDb.deleteRow("auditLogs", audit.id, null);
				const tombstone = activeDb.getRow("auditLogs", audit.id, true);
				expect(tombstone?.deleted).toBe(true);
				const tombstoneRev = activeDb.currentRev();
				expect(retry.dispatch(actor, command)).toEqual({ code: "UNAVAILABLE" });
				expect(activeDb.getRow("auditLogs", audit.id, true)).toEqual(tombstone);
				expect(activeDb.currentRev()).toBe(tombstoneRev);
				activeDb.writeRow("auditLogs", audit.id, audit.d, audit.p, null);
				const repaired = activeDb.getRow("auditLogs", audit.id);
				const repairedRev = activeDb.currentRev();
				const getMeta = activeDb.getMeta.bind(activeDb);
				const missingReceipt = vi
					.spyOn(activeDb, "getMeta")
					.mockImplementation((key) =>
						key === receiptsBefore[0].key ? null : getMeta(key),
					);
				try {
					expect(retry.dispatch(actor, command)).toEqual({
						code: "UNAVAILABLE",
					});
				} finally {
					missingReceipt.mockRestore();
				}
				expect(activeDb.getRow("auditLogs", audit.id)).toEqual(repaired);
				expect(activeDb.currentRev()).toBe(repairedRev);
				expect(journal(activeDb)).toEqual(ledgerBefore);
				expect(activeDb.listMetadataWithPrefix(receiptPrefix)).toEqual(
					receiptsBefore,
				);
				expect(retry.dispatch(actor, command)).toEqual(committed);

				const setting = activeDb.getRow("settings", "singleton")!;
				activeDb.writeRow(
					"settings",
					setting.id,
					{ ...setting.d, moduleAccess: { tasks: { mode: "disabled" } } },
					setting.p,
					null,
				);
				expect(retry.dispatch(actor, command)).toEqual({ code: "UNAVAILABLE" });
				activeDb.writeRow("settings", setting.id, setting.d, setting.p, null);
				activeDb.deleteSession(actor.sessionId);
				expect(retry.dispatch(actor, command)).toEqual({ code: "UNAVAILABLE" });
				expect(probe(activeDb)).toHaveLength(1);
				active = undefined;
				expect(retry.dispatch(actor, command)).toEqual({ code: "DISABLED" });
			} finally {
				retryDb?.close();
				server.close();
			}
		},
		25_000,
	);
}
