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
	taskId: z.string().regex(ENTITY_ID_PATTERN).optional(),
	templateId: z.string().regex(ENTITY_ID_PATTERN).optional(),
});

/** Mounted under the app’s canonical session, CSRF and password guards when enabled. */
export function assistantReadRouter(
	db: NewsroomDatabase,
	sync: Pick<SyncService, "collectionPage">,
) {
	const router = Router();
	const limit = createRateLimiter({
		windowMs: 60_000,
		max: 20,
		key: (req) => req.auth?.user.id || req.ip || "unknown",
		message: "تم تجاوز حد طلبات مساعد مساحة العمل، حاول بعد دقيقة",
	});
	router.get("/", requireAuth, (_req, res) => {
		res.setHeader("Cache-Control", "no-store");
		res.json({ success: true, available: true });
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
			const data = answerMadarAssistant(db, sync, req.auth!, request.data);
			if (data.kind === "unavailable") {
				res.status(data.intent === "my-tasks-today" ? 403 : 404).json({
					success: false,
					code: "ASSISTANT_SOURCE_UNAVAILABLE",
					error: "المصدر غير متاح",
				});
				return;
			}
			res.json({ success: true, data });
		},
	);
	return router;
}
