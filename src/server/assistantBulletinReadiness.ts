import { assistantSourceDate } from "../shared/assistantSourceTime";
import {
	airStories,
	type Bulletin,
	type BulletinStory,
	bulletinTiming,
} from "../shared/bulletins";
import {
	evaluateBulletinReadiness,
	type ReadinessIssue,
} from "../shared/bulletinReadiness";
import { ENTITY_ID_PATTERN } from "../shared/collections";
import type { MediaFile, NewsItem } from "../types";
import type { AuthContext } from "./auth";
import type { NewsroomDatabase } from "./db";
import { moduleAllowed } from "./moduleAccess";
import type { SyncService } from "./sync";

const intent = "bulletin-readiness" as const;
const unavailable = { kind: "unavailable" as const, intent };

export function answerBulletinReadiness(
	db: NewsroomDatabase,
	sync: Pick<SyncService, "collectionContext" | "collectionReferences">,
	auth: AuthContext,
	id: unknown,
	now: number,
) {
	if (!moduleAllowed(auth, "bulletins")) return unavailable;
	if (id === undefined) return { kind: "context-required" as const, intent };
	if (typeof id !== "string" || !ENTITY_ID_PATTERN.test(id)) return unavailable;

	// Same authorization and story projection as the opened rundown, not the on-air
	// readiness gate (which legitimately reads more than the employee's visible scope).
	const context = sync.collectionContext(auth, "bulletins", id);
	const bulletin = context?.parent.d as Bulletin | undefined;
	if (
		!context ||
		context.parent.deleted ||
		!bulletin ||
		bulletin.id !== id ||
		bulletin.deletedAt
	)
		return unavailable;
	const stories = airStories(
		context.rows.flatMap((row) => {
			const story = row.d as BulletinStory | undefined;
			return !row.deleted && story?.id === row.id && story.bulletinId === id
				? [story]
				: [];
		}),
	);

	const referenced = (
		collection: "news" | "media",
		ids: (string | undefined)[],
	) => {
		const keys = [
			...new Set(ids.filter((key): key is string => typeof key === "string")),
		];
		return Array.from(
			{ length: Math.ceil(keys.length / 200) },
			(_, index) =>
				sync.collectionReferences(
					auth,
					collection,
					keys.slice(index * 200, (index + 1) * 200),
				) || [],
		)
			.flat()
			.filter(
				(row) => !row.deleted && row.d?.id === row.id && !row.d.deletedAt,
			);
	};
	const news = referenced(
		"news",
		stories.map((story) => story.newsId),
	).map((row) => row.d as NewsItem);
	const media = referenced(
		"media",
		stories.map((story) => story.clipMediaId),
	).map((row) => row.d as MediaFile);
	const videoCheckable = new Set(media.map((asset) => asset.id));
	const byId = new Map(stories.map((story) => [story.id, story]));
	const timing = bulletinTiming(bulletin, stories);
	const readiness = evaluateBulletinReadiness(
		bulletin,
		stories,
		news,
		media,
		new Date(now),
		db.getRow("settings", "singleton")?.d.defaultTimezone,
	);
	const issues = new Map<
		string,
		Pick<ReadinessIssue, "code" | "severity" | "message"> & { count: number }
	>();
	for (const { storyId, code, severity, message } of readiness) {
		const story = byId.get(storyId);
		if (!story) continue;
		// Do not mistake an unreadable reference for a broken asset or disclose anything
		// from it. A zero clip duration is already visible on the story itself.
		if (
			story.clipMediaId &&
			!videoCheckable.has(story.clipMediaId) &&
			(code === "MEDIA_REVIEW" ||
				(code === "VIDEO" && (story.clipSeconds ?? 0) > 0))
		)
			continue;
		const key = JSON.stringify([severity, code, message]);
		const current = issues.get(key);
		if (current) current.count += 1;
		else issues.set(key, { code, severity, message, count: 1 });
	}
	return {
		kind: intent,
		source: {
			path: `/bulletins/${encodeURIComponent(id)}#bulletin-readiness`,
			...assistantSourceDate("updatedAt", bulletin.updatedAt),
			title:
				typeof bulletin.title === "string" && bulletin.title.trim()
					? bulletin.title
					: "النشرة المفتوحة",
		},
		timing: { estimatedSeconds: timing.total, plannedSeconds: timing.planned },
		visibleStoryCount: stories.length,
		issues: [...issues.values()].sort(
			(a, b) =>
				Number(b.severity === "blocker") - Number(a.severity === "blocker"),
		),
	};
}
