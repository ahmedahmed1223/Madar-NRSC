import { Router, type Request, type Response } from "express";
import { z } from "zod";
import {
	AqAdminConfigError,
	aqAdminErrors,
	aqAdminPermission,
	loadAqAdminSettings,
} from "./aqTasksAdminConfig";
import { requirePermission } from "./auth";
import type { NewsroomDatabase } from "./db";
import type { SyncService } from "./sync";

const stationId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const lookup = z.object({ stationId: stationId.optional() }).strict();
const update = z
	.object({
		revision: z.number().int().nonnegative(),
		connectionId: z.string().min(1).max(64),
		origin: z.string().min(1).max(253),
	})
	.strict();

function report(res: Response, issue: unknown) {
	if (!(issue instanceof AqAdminConfigError)) throw issue;
	const [status, error] = aqAdminErrors[issue.code];
	res.status(status).json({ code: issue.code, error });
}

export function aqTasksAdminRouter(db: NewsroomDatabase, sync: Pick<SyncService, "runBusiness">) {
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
	router.put("/:stationId", async (req, res) => {
		const station = stationId.safeParse(req.params.stationId);
		const parsed = update.safeParse(req.body);
		if (!station.success || !parsed.success)
			return report(res, new AqAdminConfigError("aq_config_invalid"));
		const data = await sync.runBusiness(req.auth!, {
			kind: "saveAqTasksDraft",
			input: { stationId: station.data, ...parsed.data },
		}, req.ip);
		res.json(data);
	});
	return router;
}
