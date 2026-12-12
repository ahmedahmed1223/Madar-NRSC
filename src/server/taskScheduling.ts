import { createHash } from "node:crypto";
import {
	departmentsOf,
	isDepartmentEscalationDelay,
} from "../shared/departments";
import { nextTaskOccurrence } from "../shared/taskScheduling";
import { isTaskClosed } from "../shared/taskWorkflow";
import type { EditorialTask, User } from "../types";
import { buildAuthContext } from "./auth";
import type { NewsroomDatabase } from "./db";
import { moduleAllowedForUser } from "./moduleAccess";
import { writeNotification } from "./notifications";
import { canRead } from "./policy";
import { changeBus, SyncService } from "./sync";
import { readTaskAutomationPolicy, taskAutomationPublicationActive } from "./taskAutomationRuntimePolicy";
import { drainTaskAutomation, enqueueDueTaskAutomation } from "./taskAutomationRuntimeWorker";
import {
	isTaskEscalationRecipient,
	taskEscalationContext,
	taskEscalationNoticeId,
	taskEscalationNoticeKey,
} from "./taskEscalation";

/** Deterministic occurrences and notification ids keep overlapping runs and retries idempotent. */
export function runTaskScheduling(
	db: NewsroomDatabase,
	dataDir: string,
	now = new Date(),
) {
	const sync = new SyncService(db, dataDir);
	let created = 0;
	let escalated = 0;
	db.transaction(() => {
		const settings = db.getRow("settings", "singleton")?.d;
		const deadlineRules = readTaskAutomationPolicy(db).publications.filter(rule =>
			!rule.reviewed && rule.rule.event === "task.deadline_passed" && taskAutomationPublicationActive(rule, now.getTime())
		);
		const departments = departmentsOf(settings);
		const users = db
			.listCollection("users")
			.map((row) => row.d as User)
			.filter((user) => user.isActive !== false && !user.deletedAt);
		const usersById = new Map(users.map((user) => [user.id, user]));
		for (const row of db.listCollection("tasks")) {
			const task = row.d as EditorialTask & { deletedAt?: string };
			if (task.deletedAt) continue;
			const ownerId = task.creatorId || task.createdById;
			const owner = ownerId ? usersById.get(ownerId) : undefined;
			if (
				task.status !== "CANCELLED" &&
				task.recurrence &&
				!task.recurrenceSourceId &&
				task.dueDate &&
				owner &&
				moduleAllowedForUser(db, "tasks", owner.id)
			) {
				const scheduleSignature = createHash("sha256")
					.update(
						JSON.stringify([
							task.dueDate,
							task.recurrence,
							settings?.defaultTimezone,
						]),
					)
					.digest("hex")
					.slice(0, 16);
				const key = "task-recurrence:" + task.id + ":" + scheduleSignature;
				const previous = db.lockMeta(key, task.dueDate);
				let due = nextTaskOccurrence(
					previous || task.dueDate,
					task.recurrence,
					settings?.defaultTimezone,
					task.dueDate,
				);
				// Prepare the next day's work before its deadline; resume missed dates in bounded batches.
				for (
					let count = 0;
					due &&
					Date.parse(due) <= now.getTime() + 24 * 60 * 60_000 &&
					count < 30;
					count++
				) {
					const id =
						"rec-" +
						createHash("sha256")
							.update(task.id + ":" + due)
							.digest("hex")
							.slice(0, 32);
					if (!db.getRow("tasks", id, true)) {
						const value: EditorialTask = {
							...task,
							id,
							recurrence: undefined,
							recurrenceSourceId: task.id,
							dueDate: due,
							status: "TODO",
							createdAt: now.toISOString(),
							deliverables: [],
							deliveryNote: undefined,
							blockedReason: undefined,
							completedAt: undefined,
							execution: undefined,
							statusHistory: [],
							checklist: task.checklist?.map((item) => ({
								id: item.id,
								text: item.text,
								done: false,
							})),
						};
						const result = sync.apply(
							buildAuthContext(db, owner, "scheduler"),
							[{ c: "tasks", op: "upsert", id, d: value }],
							undefined,
							false,
						)[0];
						if (!result?.ok) break;
						created++;
					}
					db.setMeta(key, due);
					due = nextTaskOccurrence(
						due,
						task.recurrence,
						settings?.defaultTimezone,
						task.dueDate,
					);
				}
			}

			if (deadlineRules.length) enqueueDueTaskAutomation(db, task, deadlineRules, now);
			const deadline = Date.parse(task.dueDate || "");
			if (
				!Number.isFinite(deadline) ||
				isTaskClosed(task.status) ||
				!["URGENT", "CRITICAL"].includes(task.priority)
			)
				continue;
			const escalation = taskEscalationContext(task, departments, (id) =>
				usersById.get(id),
			);
			const { override } = escalation;
			if (override !== undefined && !isDepartmentEscalationDelay(override))
				continue;
			const delay = override ?? settings?.taskWorkflow?.escalationMinutes;
			if (
				!Number.isSafeInteger(delay) ||
				delay < 1 ||
				now.getTime() < deadline + delay * 60_000
			)
				continue;
			for (const recipient of users) {
				if (!isTaskEscalationRecipient(recipient, escalation)) continue;
				if (!moduleAllowedForUser(db, "tasks", recipient.id)) continue;
				const auth = buildAuthContext(db, recipient, "scheduler");
				const lookup = (collection: any, id: string) =>
					db.getRow(collection, id)?.d;
				if (!canRead(auth, "tasks", task, lookup)) continue;
				const id = taskEscalationNoticeId(task.id, task.dueDate, recipient.id);
				const sentKey = taskEscalationNoticeKey(id);
				if (db.lockMeta(sentKey, "") || db.getRow("notifications", id))
					continue;
				writeNotification(
					db,
					{
						userId: recipient.id,
						category: "assignment-reminder",
						type: "TASK",
						urgent: true,
						inAppOnly: override !== undefined,
						title: "تصعيد تأخر مهمة عاجلة",
						message: task.title,
						linkUrl: "/tasks/" + encodeURIComponent(task.id),
					},
					{ id, createdAt: now.toISOString() },
				);
				db.setMeta(sentKey, now.toISOString());
				escalated++;
			}
		}
	});
	const automated = drainTaskAutomation(db, now);
	if (created || escalated || automated)
		db.afterCommit(() => changeBus.emit("rev", db.currentRev()));
	return { created, escalated };
}
