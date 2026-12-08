import { Router } from "express";
import { z } from "zod";
import { ENTITY_ID_PATTERN } from "../shared/collections";
import { answerMadarAssistant } from "./assistantRead";
import { requireAuth } from "./auth";
import type { NewsroomDatabase } from "./db";
import { createRateLimiter } from "./rateLimit";
import type { SyncService } from "./sync";

const requestSchema = z.strictObject({
	question: z.string().max(160).trim().min(1),
	handoverId: z.string().regex(ENTITY_ID_PATTERN).optional(),
	bulletinId: z.string().regex(ENTITY_ID_PATTERN).optional(),
	newsId: z.string().regex(ENTITY_ID_PATTERN).optional(),
	compareNewsId: z.string().regex(ENTITY_ID_PATTERN).optional(),
	taskId: z.string().regex(ENTITY_ID_PATTERN).optional(),
	templateId: z.string().regex(ENTITY_ID_PATTERN).optional(),
});

/** Mounted under the app’s canonical session, CSRF and password guards when enabled. */
export function assistantReadRouter(
	db: NewsroomDatabase,
	sync: Pick<
		SyncService,
		"collectionPage" | "collectionContext" | "collectionReferences"
	>,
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
		(req, res) => {
			const request = requestSchema.safeParse(req.body);
			if (!request.success) {
				res.status(400).json({
					success: false,
					code: "INVALID_ASSISTANT_REQUEST",
					error: "طلب المساعد غير صالح",
				});
				return;
			}
			const auth = req.auth!;
			const userId = req.get("X-NRCS-Assistant-Actor");
			const dbId = req.get("X-NRCS-Assistant-Database");
			const scope =
				userId !== undefined || dbId !== undefined
					? { userId: auth.user.id, dbId: db.dbId }
					: undefined;
			if (scope && (scope.userId !== userId || scope.dbId !== dbId)) {
				res
					.status(409)
					.json({
						success: false,
						code: "ASSISTANT_SCOPE_CHANGED",
						error: "تغيّر نطاق مساحة العمل",
					});
				return;
			}
			const data = answerMadarAssistant(db, sync, auth, request.data);
			if (data.kind === "unavailable") {
				res.status(data.intent === "my-tasks-today" ? 403 : 404).json({
					success: false,
					code: "ASSISTANT_SOURCE_UNAVAILABLE",
					error: "المصدر غير متاح",
				});
				return;
			}
			res.json({ success: true, data, ...(scope ? { scope } : {}) });
		},
	);
	return router;
}
