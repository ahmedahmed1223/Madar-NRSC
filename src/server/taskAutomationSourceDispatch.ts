import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { ENTITY_ID_PATTERN } from "../shared/collections";
import { currentBusinessActor } from "./auth";
import type { NewsroomDatabase } from "./db";
import { taskRuleDraftRevision } from "./taskAutomationDrafts";
import {
	readTaskEscalationAuditReceipt,
	runTaskEscalationAudit,
} from "./taskAutomationPilotAudit";

const prefix = "task_rule_source_dispatch:v1:";
const maxItems = 64;
const maxApprovalMs = 24 * 60 * 60 * 1000;
const entityId = z
	.string()
	.regex(ENTITY_ID_PATTERN)
	.refine((id) => id !== "." && id !== "..");
const commandSchema = z.strictObject({
	eventId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
	draftId: z.uuid(),
	ruleVersion: taskRuleDraftRevision,
});
const approvalSchema = z.strictObject({
	approvalId: z.uuid(),
	dbId: z.uuid(),
	actorId: entityId,
	stationId: entityId,
	draftId: z.uuid(),
	ruleVersion: taskRuleDraftRevision,
	expiresAt: z.iso.datetime(),
	mode: z.literal("internal-audit"),
});
const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const receipt = z.string().regex(/^aud_task_rule_[a-f0-9]{64}$/);
const itemCommon = commandSchema.extend({
	approvalHash: hashSchema,
	sourceHash: hashSchema,
	correlationId: z.uuid(),
});
const itemSchema = z.discriminatedUnion("state", [
	itemCommon.extend({ state: z.literal("pending") }),
	itemCommon.extend({ state: z.literal("recorded"), receiptId: receipt }),
]);
type Command = z.infer<typeof commandSchema>;
type Approval = z.infer<typeof approvalSchema>;
type Item = z.infer<typeof itemSchema>;
type Actor = Parameters<typeof currentBusinessActor>[1];
type Failure =
	| "DISABLED"
	| "INVALID_COMMAND"
	| "SOURCE_TRANSACTION_REQUIRED"
	| "OUTER_TRANSACTION_REQUIRED"
	| "UNAVAILABLE"
	| "CAPACITY";
const result = (code: Failure) => ({ code });
const unavailable = () => result("UNAVAILABLE");
const digest = (value: unknown) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
const approvalHash = (value: Approval) =>
	digest([
		value.approvalId,
		value.dbId,
		value.actorId,
		value.stationId,
		value.draftId,
		value.ruleVersion,
		value.expiresAt,
		value.mode,
	]);
function withinTransaction(db: NewsroomDatabase) {
	let outside = false;
	db.afterCommit(() => {
		outside = true;
	});
	return !outside;
}
function exposed(item: Item) {
	return item.state === "pending"
		? { state: "pending" as const, correlationId: item.correlationId }
		: {
				state: "recorded" as const,
				correlationId: item.correlationId,
				receiptId: item.receiptId,
			};
}

/**
 * Private, unmounted source dispatcher. Default OFF. Its approval reader is supplied only by a
 * future trusted server operator, never by a rule draft/client request. The only effect is the
 * already allowlisted internal audit; no cron, notification, task mutation or provider action.
 * This capped journal never silently evicts work. A retention/ack policy is a separate decision.
 */
export function createTaskAutomationSourceDispatch(
	db: NewsroomDatabase,
	readApproval?: () => unknown,
) {
	function active() {
		const checked = approvalSchema.safeParse(readApproval?.());
		if (!checked.success) return null;
		const now = Date.now();
		const expires = Date.parse(checked.data.expiresAt);
		if (!(expires > now && expires - now <= maxApprovalMs)) return null;
		return checked.data;
	}
	function stillApproved(approval: Approval) {
		const confirmed = active();
		return !!confirmed && approvalHash(confirmed) === approvalHash(approval);
	}
	function match(actor: Actor, command: Command, approval: Approval) {
		if (
			!stillApproved(approval) ||
			!approval.actorId ||
			approval.actorId !== actor.userId ||
			approval.dbId !== db.getMeta("db_id") ||
			command.draftId !== approval.draftId ||
			command.ruleVersion !== approval.ruleVersion
		)
			return null;
		const auth = currentBusinessActor(db, actor, true);
		if (!auth || auth.user.stationId !== approval.stationId) return null;
		const event = db.getTaskBlockedTransition(command.eventId);
		if (
			!event ||
			event.actorId !== auth.user.id ||
			event.stationId !== approval.stationId
		)
			return null;
		const preview = runTaskEscalationAudit(db, auth, command);
		if (!("outcome" in preview) || preview.outcome !== "would-record")
			return null;

		const group =
			prefix + digest([approval.dbId, approval.stationId, approval.actorId]);
		const key =
			group +
			":" +
			digest([
				command.eventId,
				command.draftId,
				command.ruleVersion,
				"internal-audit",
			]);
		return {
			auth,
			event,
			key,
			budgetKey: group + ":budget",
			approvalHash: approvalHash(approval),
			sourceHash: digest([
				event.eventId,
				event.taskId,
				event.taskVersion,
				event.stationId,
				event.actorId,
				event.occurredAt,
			]),
		};
	}
	function load(key: string) {
		const raw = db.lockMeta(key);
		return raw === null || raw === "null"
			? null
			: itemSchema.parse(JSON.parse(raw));
	}
	function same(
		prior: Item,
		command: Command,
		source: NonNullable<ReturnType<typeof match>>,
	) {
		return (
			prior.eventId === command.eventId &&
			prior.draftId === command.draftId &&
			prior.ruleVersion === command.ruleVersion &&
			prior.approvalHash === source.approvalHash &&
			prior.sourceHash === source.sourceHash
		);
	}

	return {
		/** Attach a canonical transition to the caller's source transaction, with an inner savepoint. */
		stage(actor: Actor, value: unknown) {
			try {
				const approval = active();
				if (!approval) return result("DISABLED");
				const parsed = commandSchema.safeParse(value);
				if (!parsed.success) return result("INVALID_COMMAND");
				if (!withinTransaction(db))
					return result("SOURCE_TRANSACTION_REQUIRED");
				const command = parsed.data;
				return db.transaction(() => {
					const scope = match(actor, command, approval);
					if (!scope) return unavailable();
					// Serialize admissions per account/station. An exact replay consumes no new slot.
					const rawCount = db.lockMeta(scope.budgetKey, "0");
					if (!rawCount || !/^(0|[1-9][0-9]{0,2})$/.test(rawCount))
						throw new Error("Invalid outbox counter");
					const count = Number(rawCount);
					if (count > maxItems) throw new Error("Invalid outbox counter");
					const prior = load(scope.key);
					if (prior) {
						if (!same(prior, command, scope)) return unavailable();
						if (
							prior.state === "recorded" &&
							readTaskEscalationAuditReceipt(db, command, scope.event) !==
								prior.receiptId
						)
							return unavailable();
						return exposed(prior);
					}
					if (count === maxItems) return result("CAPACITY");
					const item: Item = {
						...command,
						state: "pending",
						correlationId: randomUUID(),
						approvalHash: scope.approvalHash,
						sourceHash: scope.sourceHash,
					};
					db.setMeta(scope.key, JSON.stringify(item));
					db.setMeta(scope.budgetKey, String(count + 1));
					return exposed(item);
				});
			} catch {
				return unavailable();
			}
		},

		/** Atomic explicit retry. No exposure of the journal or receipt after any authority is lost. */
		dispatch(actor: Actor, value: unknown) {
			try {
				const approval = active();
				if (!approval) return result("DISABLED");
				const parsed = commandSchema.safeParse(value);
				if (!parsed.success) return result("INVALID_COMMAND");
				if (withinTransaction(db)) return result("OUTER_TRANSACTION_REQUIRED");
				const command = parsed.data;
				return db.transaction(() => {
					const scope = match(actor, command, approval);
					if (!scope) return unavailable();
					const prior = load(scope.key);
					if (!prior || !same(prior, command, scope)) return unavailable();
					// The database row lock can wait. Approval may have expired or
					// been withdrawn since the command first matched.
					if (!stillApproved(approval)) return unavailable();
					const effect = runTaskEscalationAudit(
						db,
						scope.auth,
						command,
						"pilot-audit",
					);
					if (!("outcome" in effect) || effect.outcome !== "recorded")
						return unavailable();
					// A late withdrawal must abort the transaction, not merely
					// suppress a reply after a new audit or receipt was written.
					if (!stillApproved(approval))
						throw new Error("Task rule approval no longer current");
					if (prior.state === "recorded") {
						// A lost/altered authoritative receipt is not a licence to repeat a claimed effect.
						if (!effect.replayed || prior.receiptId !== effect.receiptId)
							throw new Error("Audit receipt mismatch");
						return exposed(prior);
					}
					const recorded: Item = {
						...prior,
						state: "recorded",
						receiptId: receipt.parse(effect.receiptId),
					};
					db.setMeta(scope.key, JSON.stringify(recorded));
					return exposed(recorded);
				});
			} catch {
				return unavailable();
			}
		},
	};
}
