import {
	assistantSourceDate,
	assistantSourceInstant,
} from "../shared/assistantSourceTime";
import { taskAssignedTo } from "../shared/assignedWork";
import { ENTITY_ID_PATTERN } from "../shared/collections";
import { stationTimeZone } from "../shared/dates";
import { handoverDate } from "../shared/shiftHandovers";
import { stationWall } from "../shared/stationTime";
import { stationsOf } from "../shared/stations";
import { isTaskClosed, normalizeTaskStatus } from "../shared/taskWorkflow";
import { isOperationalTaskDateRange } from "../shared/operationalTaskMetrics";
import { taskWorkloadForecastNote } from "../shared/taskWorkloadForecast";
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
import { answerHandoverSummary } from "./assistantHandoverSummary";
import { answerAssistantEpisodePlan } from "./assistantEpisodePlan";
import type { SyncService } from "./sync";

type ReadIntent = "my-tasks-today" | "handover-summary" | "bulletin-readiness" | "management-task-wait" | "episode-plan";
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
		case "ملخص انتظار المهام":
		case "ما مؤشرات انتظار المهام":
			return "management-task-wait";
		case "لخص خطة الحلقة":
			return "episode-plan";
	}
}

function dateOffset(date: string, days: number) {
	return new Date(Date.parse(date + "T00:00:00Z") + days * 86_400_000)
		.toISOString()
		.slice(0, 10);
}

function managementTaskWait(
	db: NewsroomDatabase,
	sync: Pick<SyncService, "operationalTaskSummary">,
	auth: AuthContext,
	now: number,
) {
	const kind = "management-task-wait" as const;
	// This answer is an authorized station aggregate, never an individual workload view.
	if (!auth.can("workload.view_all")) return { kind: "unavailable" as const, intent: kind };
	const stationId = auth.user.stationId;
	if (!stationId || !ENTITY_ID_PATTERN.test(stationId)) return { kind: "context-required" as const, intent: kind };
	const settings = db.getRow("settings", "singleton")?.d;
	const registeredZone = stationTimeZone(settings?.defaultTimezone);
	const timeZone = registeredZone || "UTC";
	const today = stationWall(now, timeZone).date;
	const mondayOffset = (new Date(today + "T00:00:00Z").getUTCDay() + 6) % 7;
	const currentWeekStart = dateOffset(today, -mondayOffset);
	const to = dateOffset(currentWeekStart, -1);
	const from = dateOffset(to, -27);
	if (!isOperationalTaskDateRange(from, to)) return { kind: "unavailable" as const, intent: kind };
	const result = sync.operationalTaskSummary(auth, { station: stationId, from, to });
	if (result.kind !== "report") return { kind: "unavailable" as const, intent: kind };
	const station = stationsOf(settings).find((item) => item.id === stationId);
	const forecast = result.data.stationWarnings.forecast;
	return {
		kind,
		source: {
			path: "/work-log-reports",
			stationId,
			stationName: station?.name || "محطتك",
			from,
			to,
			timeZone,
			timeZoneSource: result.data.scope.timeZoneSource,
		},
		measuredAt: result.data.queueAges.asOf,
		definition: result.data.queueAges.definition,
		byStage: result.data.queueAges.byStage,
		forecast:
			forecast.status === "observed"
				? {
						status: forecast.status,
						window: forecast.window,
						horizonDays: forecast.horizonDays,
						minimumSample: forecast.minimumSample,
						sample: forecast.sample,
						currentOpenTasks: forecast.currentOpenTasks,
						projectedOpenTasks: forecast.projectedOpenTasks,
					}
				: {
						status: forecast.status,
						reason: forecast.reason,
						minimumSample: forecast.minimumSample,
						...(forecast.sample ? { sample: forecast.sample } : {}),
					},
		forecastNote: taskWorkloadForecastNote,
	};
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
		"collectionPage" | "collectionContext" | "collectionReferences" | "operationalTaskSummary"
	>,
	auth: AuthContext,
	input: {
		question: unknown;
		handoverId?: unknown;
		taskId?: unknown;
		templateId?: unknown;
		episodeId?: unknown;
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
			return answerHandoverSummary(db, auth, input.handoverId);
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
		case "management-task-wait":
			return managementTaskWait(db, sync, auth, now);
		case "episode-plan":
			return answerAssistantEpisodePlan(db, sync, auth, input.episodeId);
		default: {
			const guideQuery = assistantGuideQuery(input.question);
			return guideQuery === undefined
				? { kind: "unsupported" as const }
				: answerAssistantGuide(auth, guideQuery);
		}
	}
}
