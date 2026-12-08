import { assistantSourceDate } from "../shared/assistantSourceTime";
import { ENTITY_ID_PATTERN, type CollectionName } from "../shared/collections";
import { contentDenial, transitionDenial } from "../shared/newsWorkflow";
import type { AuthContext } from "./auth";
import { moduleAllowed } from "./moduleAccess";
import type { NewsroomDatabase } from "./db";
import { canRead, stationBindingVisible } from "./policy";

export type EditorialDraftIntent =
	| "editorial-draft-summary"
	| "editorial-draft-comparison"
	| "editorial-draft-pre-review";

const fields = [
	{ field: "title", label: "العنوان" },
	{ field: "summary", label: "الملخص" },
	{ field: "content", label: "نص الخبر" },
] as const;
const validId = (id: unknown): id is string =>
	typeof id === "string" &&
	id !== "." &&
	id !== ".." &&
	ENTITY_ID_PATTERN.test(id);
const fieldText = (text: unknown) =>
	typeof text === "string" ? text.trim() : "";

export function answerEditorialDrafts(
	db: NewsroomDatabase,
	auth: AuthContext,
	intent: EditorialDraftIntent,
	newsId: unknown,
	compareNewsId: unknown,
) {
	const unavailable = { kind: "unavailable" as const, intent };
	if (!auth.can("news.view") || !moduleAllowed(auth, "news"))
		return unavailable;
	const comparison = intent === "editorial-draft-comparison";
	if (!comparison && compareNewsId !== undefined) return unavailable;
	if (newsId === undefined || (comparison && compareNewsId === undefined))
		return { kind: "context-required" as const, intent };
	if (
		!validId(newsId) ||
		(comparison && (!validId(compareNewsId) || compareNewsId === newsId))
	)
		return unavailable;
	const ids =
		comparison && validId(compareNewsId) ? [newsId, compareNewsId] : [newsId];
	// Exact authorized references only. A missing, stale, inaccessible or non-draft
	// source never yields the other half of a comparison.
	const lookup = (collection: CollectionName, id: string) =>
		db.getRow(collection, id)?.d;
	const settings = lookup("settings", "singleton");
	const drafts = ids.map((id) => {
		const row = db.getRow("news", id);
		const draft = row?.d;
		return row &&
			!row.deleted &&
			draft?.id === id &&
			draft.status === "DRAFT" &&
			!draft.deletedAt &&
			validId(draft.stationId) &&
			Array.isArray(settings?.stations) &&
			settings.stations.some(
				(station: { id?: unknown }) => station?.id === draft.stationId,
			) &&
			stationBindingVisible(auth, draft.stationId, settings) &&
			canRead(auth, "news", draft, lookup) &&
			Number.isSafeInteger(row.v) &&
			fields.every(
				({ field }) =>
					draft[field] == null ||
					(typeof draft[field] === "string" && draft[field].length <= 64_000),
			)
			? { draft, row }
			: null;
	});
	const first = drafts[0],
		second = drafts[1];
	if (
		!first ||
		(comparison &&
			(!second ||
				!validId(first.draft.stationId) ||
				first.draft.stationId !== second.draft.stationId))
	)
		return unavailable;
	const sources = [first, ...(second ? [second] : [])].map(
		({ draft, row }) => ({
			id: row.id,
			title:
				Array.from(fieldText(draft.title)).slice(0, 120).join("") ||
				"مسودة بلا عنوان",
			path: `/news/${encodeURIComponent(row.id)}`,
			revision: row.v,
			...assistantSourceDate("updatedAt", draft.updatedAt),
		}),
	);
	if (intent === "editorial-draft-pre-review") {
		// The same checks as newsPolicy on DRAFT → UNDER_REVIEW. Return neither
		// raw diagnostics nor a readiness decision: other checks still apply at save.
		const field = contentDenial(first.draft, "UNDER_REVIEW")?.field ?? null;
		return {
			kind: intent,
			sources,
			transitionPermitted: !transitionDenial(
				auth.can,
				auth.user.id,
				first.draft,
				"UNDER_REVIEW",
			),
			firstBlockingField: field,
			message:
				field === "title"
					? "العنوان لا يحقق شرط المراجعة."
					: field === "content"
						? "نص الخبر لا يحقق شرط المراجعة."
						: "لم تظهر مشكلة في شرطَي العنوان والنص.",
			limitation:
				"هذا فحص لشروط العنوان والنص وصلاحية الانتقال فقط، وليس اعتمادًا تحريريًا أو إذنًا بالنشر.",
		};
	}
	if (!second)
		return {
			kind: intent,
			sources,
			facts: fields.map(({ field, label }) => ({
				field,
				label,
				present: !!fieldText(first.draft[field]),
			})),
		};
	return {
		kind: intent,
		sources,
		facts: fields.map(({ field, label }) => {
			const firstText = fieldText(first.draft[field]);
			const secondText = fieldText(second.draft[field]);
			return {
				field,
				label,
				change:
					!firstText && !secondText
						? "missing-both"
						: !firstText
							? "missing-first"
							: !secondText
								? "missing-second"
								: firstText === secondText
									? "same"
									: "changed",
			};
		}),
	};
}
