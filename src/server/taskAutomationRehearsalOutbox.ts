import { createHash, randomUUID } from "node:crypto";
import { basename, dirname } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";
import { ENTITY_ID_PATTERN } from "../shared/collections";
import { currentBusinessActor } from "./auth";
import { recordAuditEntry } from "./businessAudit";
import type { NewsroomDatabase } from "./db";
import { moduleAllowed } from "./moduleAccess";
import { SyncService } from "./sync";

const prefix = "task_automation_outbox:v1:";
const entityId = z
	.string()
	.regex(ENTITY_ID_PATTERN)
	.refine((id) => id !== "." && id !== "..");
const eventSchema = z.strictObject({
	eventId: z.uuid(),
	ruleVersion: entityId,
	actionKey: z.literal("audit-observation"),
	taskId: entityId,
});
const storedSchema = eventSchema.extend({
	actorId: entityId,
	stationId: entityId,
	sourceRevision: z.number().int().positive(),
	correlationId: z.uuid(),
	queuedAt: z.iso.datetime(),
	// A transient database error/rollback is not a committed attempt. No private error is persisted.
	attempts: z.union([z.literal(0), z.literal(1)]),
	state: z.enum(["pending", "recorded", "blocked"]),
	reason: z.enum(["source_changed", "policy_disabled"]).optional(),
	completedAt: z.iso.datetime().optional(),
});
type Entry = z.infer<typeof storedSchema>;
type Event = z.infer<typeof eventSchema>;
type Actor = Parameters<typeof currentBusinessActor>[1];
type Approval = { enabled: true; stationId: string; ruleVersion: string };
type Options = {
	mode: "synthetic-rehearsal";
	stationId: string;
	readApproval: () => Approval | undefined;
};
type ErrorCode =
	| "AUTOMATION_DISABLED"
	| "AUTOMATION_INVALID_EVENT"
	| "AUTOMATION_TRANSACTION_REQUIRED"
	| "AUTOMATION_OUTER_TRANSACTION_REQUIRED"
	| "AUTOMATION_UNAVAILABLE";
class RehearsalError extends Error {
	constructor(readonly code: ErrorCode) {
		super(code);
	}
}
const unavailable = () => new RehearsalError("AUTOMATION_UNAVAILABLE");
const keyOf = ({ eventId, ruleVersion, actionKey }: Event) =>
	prefix +
	createHash("sha256")
		.update(JSON.stringify([eventId, ruleVersion, actionKey]))
		.digest("hex");
function outsideTransaction(db: NewsroomDatabase) {
	let outside = false;
	db.afterCommit(() => {
		outside = true;
	});
	return outside;
}
function entryState(db: NewsroomDatabase, key: string) {
	const raw = db.lockMeta(key, "null");
	if (raw === "null") return null;
	const entry = storedSchema.parse(JSON.parse(raw ?? ""));
	if (
		keyOf(entry) !== key ||
		(entry.state === "pending"
			? entry.attempts !== 0 || !!entry.completedAt
			: entry.attempts !== 1 || !entry.completedAt) ||
		(entry.state === "blocked") !== !!entry.reason
	)
		throw unavailable();
	return entry;
}
const exposed = ({
	eventId,
	ruleVersion,
	actionKey,
	correlationId,
	state,
	attempts,
	reason,
}: Entry) => ({
	eventId,
	ruleVersion,
	actionKey,
	correlationId,
	state,
	attempts,
	...(reason ? { reason } : {}),
});

/** Private rehearsal only: no app mount, scheduler, executable callbacks or outward effect. */
export function createTaskAutomationRehearsalOutbox(
	db: NewsroomDatabase,
	options?: Options,
) {
	const sync = new SyncService(db, db.dataDir);
	function requireSynthetic() {
		if (
			process.env.NODE_ENV !== "test" ||
			options?.mode !== "synthetic-rehearsal" ||
			dirname(db.dataDir) !== tmpdir() ||
			!/^madar-a03-a06-[a-zA-Z0-9]{6}$/.test(basename(db.dataDir)) ||
			!entityId.safeParse(options.stationId).success
		)
			throw new RehearsalError("AUTOMATION_DISABLED");
		return options;
	}
	function approve(config: Options, event: Event) {
		const policy = config.readApproval();
		return (
			policy?.enabled === true &&
			policy.stationId === config.stationId &&
			policy.ruleVersion === event.ruleVersion
		);
	}
	function parse(value: unknown) {
		const result = eventSchema.safeParse(value);
		if (!result.success) throw new RehearsalError("AUTOMATION_INVALID_EVENT");
		return result.data;
	}
	function authorize(actor: Actor, stationId: string, taskId: string) {
		const current = currentBusinessActor(db, actor, true);
		if (
			!current?.can("tasks.create_assign") ||
			!moduleAllowed(current, "tasks", stationId)
		)
			throw unavailable();
		const [row] = sync.collectionReferences(current, "tasks", [taskId]) ?? [];
		if (!row?.d || row.deleted || row.d.stationId !== stationId)
			throw unavailable();
		return { user: current.user, row };
	}
	function safeRun<T>(run: () => T) {
		try {
			return run();
		} catch (error) {
			if (error instanceof RehearsalError) throw error;
			throw unavailable();
		}
	}
	return {
		/** Caller owns the source business transaction; this is not a receipt or dispatch yet. */
		enqueue(actor: Actor, value: unknown) {
			const config = requireSynthetic();
			const event = parse(value);
			if (outsideTransaction(db))
				throw new RehearsalError("AUTOMATION_TRANSACTION_REQUIRED");
			return safeRun(() => {
				if (!approve(config, event))
					throw new RehearsalError("AUTOMATION_DISABLED");
				const { row, user } = authorize(actor, config.stationId, event.taskId);
				const key = keyOf(event);
				const current = entryState(db, key);
				if (current) {
					if (
						current.actorId !== user.id ||
						current.stationId !== config.stationId ||
						current.taskId !== event.taskId ||
						current.sourceRevision !== row.v
					)
						throw unavailable();
					return exposed(current);
				}
				const next: Entry = {
					...event,
					actorId: user.id,
					stationId: config.stationId,
					sourceRevision: row.v,
					correlationId: randomUUID(),
					queuedAt: new Date().toISOString(),
					attempts: 0,
					state: "pending",
				};
				db.setMeta(key, JSON.stringify(next));
				return exposed(next);
			});
		},
		/** Explicit authorized retry; atomic effect and receipt in the existing canonical transaction. */
		retry(actor: Actor, value: unknown) {
			const config = requireSynthetic();
			const event = parse(value);
			if (!outsideTransaction(db))
				throw new RehearsalError("AUTOMATION_OUTER_TRANSACTION_REQUIRED");
			return safeRun(() =>
				db.transaction(() => {
					// No journal state lookup is exposed to revoked actors or out-of-scope tasks.
					const { row, user } = authorize(
						actor,
						config.stationId,
						event.taskId,
					);
					const key = keyOf(event);
					const current = entryState(db, key);
					if (
						!current ||
						current.actorId !== user.id ||
						current.stationId !== config.stationId ||
						current.taskId !== event.taskId
					)
						throw unavailable();
					if (current.state !== "pending") return exposed(current);
					const reason = !approve(config, event)
						? "policy_disabled"
						: current.sourceRevision !== row.v
							? "source_changed"
							: undefined;
					const terminal: Entry = {
						...current,
						attempts: 1,
						state: reason ? "blocked" : "recorded",
						...(reason ? { reason } : {}),
						completedAt: new Date().toISOString(),
					};
					recordAuditEntry(
						db,
						user,
						"AUTOMATION_REHEARSAL_RETRY",
						"AUTOMATION_REHEARSAL",
						current.correlationId,
						reason ? "WARNING" : "INFO",
						terminal.state + (reason ? ":" + reason : ""),
					);
					db.setMeta(key, JSON.stringify(terminal));
					return exposed(terminal);
				}),
			);
		},
	};
}
