import {
	assistantSourceDate,
	assistantSourceInstant,
} from "../shared/assistantSourceTime";
import { taskAssignedTo } from "../shared/assignedWork";
import { ENTITY_ID_PATTERN } from "../shared/collections";
import { stationTimeZone } from "../shared/dates";
import {
	handoverDate,
	type ShiftHandover,
	shiftHandoverPath,
} from "../shared/shiftHandovers";
import { stationWall } from "../shared/stationTime";
import { isTaskClosed, normalizeTaskStatus } from "../shared/taskWorkflow";
import type { EditorialTask } from "../types";
import { previewAssistantAchievement } from "./assistantAchievementPreview";
import { answerAssistantGuide, assistantGuideQuery } from "./assistantGuide";
import { answerBulletinReadiness } from "./assistantBulletinReadiness";
import {
	answerEditorialDrafts,
	type EditorialDraftIntent,
} from "./assistantEditorialDrafts";
import type { AuthContext } from "./auth";
import type { NewsroomDatabase } from "./db";
import { moduleAllowed } from "./moduleAccess";
import { handoverTarget, handoverVisible } from "./shiftHandovers";
import type { SyncService } from "./sync";

type ReadIntent = "my-tasks-today" | "handover-summary" | "bulletin-readiness";
const PAGE_SIZE = 100;
const MAX_PAGES = 5;
const MAX_FACTS = 30;

function intentFor(
	question: unknown,
): ReadIntent | EditorialDraftIntent | "achievement-draft" | undefined {
	if (typeof question !== "string" || question.length > 160) return;
	const command = question
		.normalize("NFC")
		.replace(/[\u064b-\u065f\u0670]/g, "")
		.trim()
		.replace(/[؟?!\.]+$/, "")
		.trimEnd()
		.replace(/\s+/g, " ");
	switch (command) {
		case "مهامي اليوم":
		case "ما المطلوب مني اليوم":
			return "my-tasks-today";
		case "لخص تسليم الوردية":
			return "handover-summary";
		case "ما الذي ينقص هذه النشرة":
		case "افحص جاهزية النشرة":
			return "bulletin-readiness";
		case "لخص مسودة الخبر":
			return "editorial-draft-summary";
		case "ما الذي ينقص المسودة قبل المراجعة":
			return "editorial-draft-pre-review";
		case "قارن مسودتي خبر":
			return "editorial-draft-comparison";
		case "جهز مسودة إنجاز":
			return "achievement-draft";
	}
}

function deadline(
	iso: string | undefined,
	now: number,
	zone: string,
	day: string,
) {
	if (!iso) return;
	if (handoverDate(iso)) {
		if (iso < day) return "overdue";
		if (iso === day) return "today";
		return;
	}
	// Historical invalid/local-only timestamps are not interpreted in the host time zone.
	if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(iso)) return;
	const timestamp = Date.parse(iso);
	if (!Number.isFinite(timestamp)) return;
	if (timestamp < now) return "overdue";
	if (stationWall(timestamp, zone).date === day) return "today";
}

function todayTasks(
	db: NewsroomDatabase,
	sync: Pick<SyncService, "collectionPage">,
	auth: AuthContext,
	now: number,
) {
	const kind = "my-tasks-today" as const;
	const timeZone =
		stationTimeZone(db.getRow("settings", "singleton")?.d.defaultTimezone) ||
		"UTC";
	const day = stationWall(now, timeZone).date;
	let cursor: string | null = null;
	let exhausted = false;
	const tasks = new Map<
		string,
		{
			id: string;
			title: string;
			path: string;
			status: ReturnType<typeof normalizeTaskStatus>;
			dueDate: string;
			recordedAt?: string;
			when: "today" | "overdue";
		}
	>();
	for (let index = 0; index < MAX_PAGES; index += 1) {
		// The same read/scope/soft-delete policy as the authenticated task API.
		const page = sync.collectionPage(auth, "tasks", cursor, PAGE_SIZE);
		if (!page) return { kind: "unavailable" as const, intent: kind };
		for (const row of page.rows) {
			const task = row.d as (EditorialTask & { deletedAt?: string }) | null;
			if (
				row.deleted ||
				!task ||
				task.deletedAt ||
				!taskAssignedTo(task, auth.user.id) ||
				isTaskClosed(task.status) ||
				typeof task.title !== "string" ||
				!ENTITY_ID_PATTERN.test(row.id)
			)
				continue;
			const when = deadline(task.dueDate, now, timeZone, day);
			if (!when || !task.dueDate) continue;
			tasks.set(row.id, {
				id: row.id,
				title: task.title,
				path: `/tasks/${encodeURIComponent(row.id)}`,
				status: normalizeTaskStatus(task.status),
				dueDate: task.dueDate,
				...assistantSourceDate(
					"recordedAt",
					[
						assistantSourceInstant(task.createdAt),
						...(Array.isArray(task.editHistory) ? task.editHistory : []).map(
							(event) => assistantSourceInstant(event?.at),
						),
						...(Array.isArray(task.statusHistory)
							? task.statusHistory
							: []
						).map((event) => assistantSourceInstant(event?.at)),
					]
						.filter((value): value is string => !!value)
						.sort()
						.at(-1),
				),
				when,
			});
		}
		if (!page.hasMore) {
			exhausted = true;
			break;
		}
		if (!page.cursor || page.cursor === cursor) break;
		cursor = page.cursor;
	}
	const ordered = [...tasks.values()].sort(
		(a, b) =>
			Number(a.when === "today") - Number(b.when === "today") ||
			Date.parse(a.dueDate) - Date.parse(b.dueDate) ||
			a.id.localeCompare(b.id),
	);
	return {
		kind,
		day,
		timeZone,
		complete: exhausted && ordered.length <= MAX_FACTS,
		tasks: ordered.slice(0, MAX_FACTS),
	};
}

function handover(db: NewsroomDatabase, auth: AuthContext, id: unknown) {
	const kind = "handover-summary" as const;
	const unavailable = { kind: "unavailable" as const, intent: kind };
	if (!auth.can("handover.view") || !moduleAllowed(auth, "planning"))
		return unavailable;
	if (id === undefined)
		return { kind: "context-required" as const, intent: kind };
	if (typeof id !== "string" || !ENTITY_ID_PATTERN.test(id)) return unavailable;
	const row = db.getRow("shiftHandovers", id);
	const record = row?.d as ShiftHandover | undefined;
	if (
		!record ||
		record.state !== "PUBLISHED" ||
		!handoverVisible(db, auth, record)
	)
		return unavailable;
	const references = record.references.flatMap((ref) => {
		const target = handoverTarget(db, auth, ref);
		if (!target) return [];
		return [
			{
				collection: ref.collection,
				id: ref.id,
				title: String(target.title || target.slug || target.name || "مرجع"),
			},
		];
	});
	return {
		kind,
		source: {
			id,
			path: shiftHandoverPath(id),
			title: record.title,
			note: record.note,
			recipientDate: record.recipientDate,
			recipientShift: record.recipientShift,
			publishedAt: assistantSourceInstant(record.publishedAt),
			references,
		},
	};
}

/**
 * Deterministic, read-only Arabic facts for the workspace assistant. The caller must
 * supply the current authenticated server context, never an actor or role from the
 * question. Context IDs are only hints and each is re-authorized on use.
 * No generic dispatch, model calls, persistence, or endpoint is introduced here.
 */
export function answerMadarAssistant(
	db: NewsroomDatabase,
	sync: Pick<
		SyncService,
		"collectionPage" | "collectionContext" | "collectionReferences"
	>,
	auth: AuthContext,
	input: {
		question: unknown;
		handoverId?: unknown;
		taskId?: unknown;
		templateId?: unknown;
		bulletinId?: unknown;
		newsId?: unknown;
		compareNewsId?: unknown;
	},
	now = Date.now(),
) {
	const intent = intentFor(input.question);
	switch (intent) {
		case "my-tasks-today":
			return todayTasks(db, sync, auth, now);
		case "handover-summary":
			return handover(db, auth, input.handoverId);
		case "bulletin-readiness":
			return answerBulletinReadiness(db, sync, auth, input.bulletinId, now);
		case "editorial-draft-summary":
		case "editorial-draft-comparison":
		case "editorial-draft-pre-review":
			return answerEditorialDrafts(
				db,
				auth,
				intent,
				input.newsId,
				input.compareNewsId,
			);
		case "achievement-draft":
			return previewAssistantAchievement(
				db,
				auth,
				input.taskId,
				input.templateId,
				now,
			);
		default: {
			const guideQuery = assistantGuideQuery(input.question);
			return guideQuery === undefined
				? { kind: "unsupported" as const }
				: answerAssistantGuide(auth, guideQuery);
		}
	}
}
