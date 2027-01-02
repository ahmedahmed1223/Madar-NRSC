import { type Response, Router } from "express";
import { z } from "zod";
import { ENTITY_ID_PATTERN } from "../shared/collections";
import { assistantReportQuery } from "../shared/assistantReportQuery";
import { assistantAsyncReport } from "./assistantReports";
import { assistantDisabled, assistantRuntimeRevision } from "./aiWorkspace/assistantSettings";
import { authorizeClassifiedGatewayDraft } from "./aiGatewayDraftClassification";
import { answerEditorialDrafts } from "./assistantEditorialDrafts";
import { answerMadarAssistant } from "./assistantRead";
import { type AuthContext, currentBusinessActor, requireAuth } from "./auth";
import type { NewsroomDatabase } from "./db";
import { createRateLimiter } from "./rateLimit";
import type { SyncService } from "./sync";

const requestSchema = z.strictObject({
	question: z.string().max(160).trim().min(1),
	screen: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/).optional(),
	handoverId: z.string().regex(ENTITY_ID_PATTERN).optional(),
	bulletinId: z.string().regex(ENTITY_ID_PATTERN).optional(),
	newsId: z.string().regex(ENTITY_ID_PATTERN).optional(),
	compareNewsId: z.string().regex(ENTITY_ID_PATTERN).optional(),
	taskId: z.string().regex(ENTITY_ID_PATTERN).optional(),
	episodeId: z.string().regex(ENTITY_ID_PATTERN).optional(),
	templateId: z.string().regex(ENTITY_ID_PATTERN).optional(),
});

const classifiedPreviewRequest = z.strictObject({
	kind: z.literal("classified-draft-preview"),
	draftId: z.string().regex(ENTITY_ID_PATTERN),
	expectedRevision: z.number().int().nonnegative(),
});

function unavailableSource(res: Response, status = 404) {
	res.status(status).json({
		success: false,
		code: "ASSISTANT_SOURCE_UNAVAILABLE",
		error: "المصدر غير متاح",
	});
}

function invalidRequest(res: Response) {
	res.status(400).json({
		success: false,
		code: "INVALID_ASSISTANT_REQUEST",
		error: "طلب المساعد غير صالح",
	});
}

function readClassifiedDraftPreview(
	db: NewsroomDatabase,
	auth: AuthContext,
	request: z.infer<typeof classifiedPreviewRequest>,
	expectedActor: string | undefined,
	expectedDatabase: string | undefined,
) {
	if (db.engine !== "sqlite" || expectedActor !== auth.user.id) return null;
	const session = { userId: auth.user.id, sessionId: auth.sessionId };
	try {
		// Both classification and reported facts belong to this read snapshot.
		// The result grants no permission to save, publish or call a provider.
		return db.transaction(() => {
			const dbId = db.getMeta("db_id");
			if (!dbId || expectedDatabase !== dbId) return null;
			const pin = {
				databaseId: dbId,
				id: request.draftId,
				revision: request.expectedRevision,
			};
			if (
				authorizeClassifiedGatewayDraft(db, session, pin).kind !==
				"authorized-local-only"
			)
				return null;
			const actor = currentBusinessActor(db, session);
			if (!actor) return null;
			const report = answerEditorialDrafts(
				db,
				actor,
				"editorial-draft-summary",
				pin.id,
				undefined,
			);
			if (!("sources" in report) || !("facts" in report)) return null;
			const source = report.sources?.[0];
			if (
				source?.id !== pin.id ||
				source.revision !== pin.revision ||
				report.facts?.length !== 3 ||
				!report.facts.every((fact) => "present" in fact)
			)
				return null;
			return {
				data: {
					kind: request.kind,
					source: {
						id: source.id,
						path: source.path,
						revision: source.revision,
						updatedAt: source.updatedAt,
					},
					facts: report.facts.map(({ field, present }) => ({ field, present })),
				},
				scope: { userId: auth.user.id, dbId },
			};
		});
	} catch {
		return null;
	}
}

/** Mounted under the app’s canonical session, CSRF and password guards when enabled. */
export function assistantReadRouter(
	db: NewsroomDatabase,
	sync: Pick<
		SyncService,
		"collectionPage" | "collectionContext" | "collectionReferences" | "operationalTaskSummary"
	>,
	classifiedPreviewEnabled = false,
	aiEnabled: () => boolean = () => false,
) {
	const router = Router();
	const limit = createRateLimiter({
		windowMs: 60_000,
		max: 20,
		key: (req) => req.auth?.user.id || req.ip || "unknown",
		message: "تم تجاوز حد طلبات مساعد مساحة العمل، حاول بعد دقيقة",
	});
	router.post(
		"/",
		(_req, res, next) => {
			res.setHeader("Cache-Control", "no-store");
			next();
		},
		requireAuth,
		limit,
		async (req, res) => {
			const auth = req.auth!;
			const revision = assistantRuntimeRevision(db);
			if (!revision) return assistantDisabled(res);
			const userId = req.get("X-NRCS-Assistant-Actor");
			const dbId = req.get("X-NRCS-Assistant-Database");
			if (req.body?.kind === "classified-draft-preview") {
				if (!classifiedPreviewEnabled) return unavailableSource(res);
				const request = classifiedPreviewRequest.safeParse(req.body);
				if (!request.success) return invalidRequest(res);
				const preview = readClassifiedDraftPreview(
					db,
					auth,
					request.data,
					userId,
					dbId,
				);
				if (!preview) return unavailableSource(res);
				res.json({ success: true, ...preview });
				return;
			}
			const request = requestSchema.safeParse(req.body);
			if (!request.success) return invalidRequest(res);
			const scope =
				userId !== undefined || dbId !== undefined
					? { userId: auth.user.id, dbId: db.dbId }
					: undefined;
			if (scope && (scope.userId !== userId || scope.dbId !== dbId)) {
				res.status(409).json({
					success: false,
					code: "ASSISTANT_SCOPE_CHANGED",
					error: "تغيّر نطاق مساحة العمل",
				});
				return;
			}
			const report = assistantReportQuery(request.data.question);
			const bound = report || request.data.screen;
			if (bound && !scope) return invalidRequest(res);
			const session = {userId: auth.user.id, sessionId: auth.sessionId};
			const active = bound ? currentBusinessActor(db, session) : auth;
			if (!active) return unavailableSource(res, 403);
			let data: ReturnType<typeof answerMadarAssistant>;
			if (report?.topic === "graphics" || report?.topic === "usage") {
				const cancel = new AbortController();
				res.once("close", () => cancel.abort());
				try {
					data = await assistantAsyncReport(db, active, report, cancel.signal, aiEnabled);
				} catch (error) {
					if (cancel.signal.aborted) return;
					throw error;
				}
				if (cancel.signal.aborted || db.dbId !== dbId) return unavailableSource(res, 403);
				if (assistantRuntimeRevision(db) !== revision) return assistantDisabled(res);
			} else {
				data = answerMadarAssistant(db, sync, active, request.data);
			}
			if (data.kind === "unavailable") {
				return unavailableSource(
					res,
					data.intent === "my-tasks-today" || report ? 403 : 404,
				);
			}
			res.json({ success: true, data, ...(scope ? { scope } : {}) });
		},
	);
	return router;
}
