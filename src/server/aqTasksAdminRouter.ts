import { Router, type Request, type Response } from "express";
import { z } from "zod";
import {
	AqAdminConfigError,
	aqAdminPermission,
	loadAqAdminSettings,
	saveAqAdminDraft,
} from "./aqTasksAdminConfig";
import { requirePermission } from "./auth";
import type { NewsroomDatabase } from "./db";

const stationId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const lookup = z.object({ stationId: stationId.optional() }).strict();
const update = z
	.object({
		revision: z.number().int().nonnegative(),
		connectionId: z.string().min(1).max(64),
		origin: z.string().min(1).max(253),
	})
	.strict();
const errors = {
	aq_config_invalid: [400, "أدخل نطاق HTTPS صالحًا وبيانات مسودة صحيحة."],
	aq_config_forbidden: [
		403,
		"إعدادات التكامل غير متاحة لهذا الحساب أو ضمن نطاق هذه المحطة.",
	],
	aq_config_conflict: [
		409,
		"تغيّرت المسودة. حمّل آخر نسخة وراجعها قبل إعادة الحفظ.",
	],
	aq_config_lineage: [409, "لا يمكن تغيير معرّف الاتصال بعد إنشاء المسودة."],
	aq_config_unavailable: [503, "تعذّر إتاحة المسودة الآن. أعد المحاولة."],
} as const;

function report(res: Response, issue: unknown) {
	if (!(issue instanceof AqAdminConfigError)) throw issue;
	const [status, error] = errors[issue.code];
	res.status(status).json({ code: issue.code, error });
}

export function aqTasksAdminRouter(db: NewsroomDatabase) {
	const router = Router({ caseSensitive: true, strict: true });
	router.use((_req, res, next) => {
		res.setHeader("Cache-Control", "no-store");
		next();
	});
	router.use(
		requirePermission("system.settings"),
		requirePermission(aqAdminPermission),
	);
	const actor = (req: Request) => ({
		userId: req.auth!.user.id,
		sessionId: req.auth!.sessionId,
	});
	router.get("/", (req, res) => {
		const parsed = lookup.safeParse(req.query);
		if (!parsed.success)
			return report(res, new AqAdminConfigError("aq_config_invalid"));
		try {
			res.json(loadAqAdminSettings(db, actor(req), parsed.data.stationId));
		} catch (error) {
			report(res, error);
		}
	});
	router.put("/:stationId", (req, res) => {
		const station = stationId.safeParse(req.params.stationId);
		const parsed = update.safeParse(req.body);
		if (!station.success || !parsed.success)
			return report(res, new AqAdminConfigError("aq_config_invalid"));
		try {
			res.json(
				saveAqAdminDraft(db, actor(req), {
					stationId: station.data,
					...parsed.data,
				}),
			);
		} catch (error) {
			report(res, error);
		}
	});
	return router;
}
