import { Router } from "express";
import { requirePermission } from "./auth";
import { moduleAllowed, requireModule } from "./moduleAccess";
import type { NewsroomDatabase } from "./db";
import type { User } from "../types";
import { assignedWorkOnly } from "../shared/assignedWork";
import { stationsOf } from "../shared/stations";
import { SINGLETON_ID } from "../shared/collections";
import { searchArchiveAsync } from "./archiveSearch";

/** Archive HTTP boundary, isolated from startup, account management and storage routes. */
export function newsArchiveRouter(
	db: NewsroomDatabase,
	newsActiveDays: number,
	onReactivate: (user: User, id: string, title: string, ip?: string) => void,
	error: (status: number, message: string) => Error,
) {
	const router = Router();
	const denyAssignedOnlyScope = (auth: {
		can: (permission: string) => boolean;
	}) => {
		if (assignedWorkOnly(auth.can))
			throw error(403, "هذا المسار غير متاح للحسابات المقيّدة بالعمل المسند");
	};
	const archiveCutoff = () =>
		new Date(
			Date.now() -
				(newsActiveDays > 0 ? newsActiveDays : 36500) * 24 * 60 * 60 * 1000,
		).toISOString();

	router.get(
		"/",
		requirePermission("news.view"),
		requireModule("news"),
		async (req, res) => {
			denyAssignedOnlyScope(req.auth!);
			const q =
				typeof req.query.q === "string" ? req.query.q.slice(0, 200) : "";
			const page = Math.max(
				1,
				Math.min(1000, Math.trunc(Number(req.query.page) || 1)),
			);
			const pageSize = 25;
			const { station, from, to } = req.query;
			const validDay = (value: unknown): value is string =>
				typeof value === "string" &&
				/^\d{4}-\d{2}-\d{2}$/.test(value) &&
				Number.isFinite(Date.parse(value)) &&
				new Date(value).toISOString().startsWith(`${value}T`);
			if (
				(station !== undefined &&
					(typeof station !== "string" || station.length > 128)) ||
				(from !== undefined && !validDay(from)) ||
				(to !== undefined && !validDay(to)) ||
				(typeof from === "string" && typeof to === "string" && from > to)
			) {
				throw error(400, "فلاتر الأرشيف غير صالحة");
			}
			const excluded = stationsOf(db.getRow("settings", SINGLETON_ID)?.d)
				.filter((s) => !moduleAllowed(req.auth!, "news", s.id))
				.map((s) => s.id);
			const result = await searchArchiveAsync(
				db,
				archiveCutoff(),
				q,
				pageSize,
				(page - 1) * pageSize,
				{
					...(excluded.length ? { excludedStations: excluded } : {}),
					...(typeof station === "string" && station !== "ALL" && station
						? { station }
						: {}),
					...(typeof from === "string" ? { from } : {}),
					...(typeof to === "string" ? { to } : {}),
				},
			);
			res.json({
				success: true,
				data: { ...result, page, pageSize, activeDays: newsActiveDays },
			});
		},
	);

	router.get(
		"/:id",
		requirePermission("news.view"),
		requireModule("news"),
		(req, res) => {
			denyAssignedOnlyScope(req.auth!);
			const row = db.getRow("news", String(req.params.id));
			if (
				!row ||
				row.d?.deletedAt ||
				!moduleAllowed(req.auth!, "news", row.d.stationId)
			)
				throw error(404, "الخبر غير موجود في الأرشيف");
			res.json({ success: true, data: row.d });
		},
	);

	/** Brings an archived story back into the synced newsroom (e.g. to update or republish it). */
	router.post(
		"/:id/reactivate",
		requirePermission("news.edit_any"),
		requireModule("news"),
		(req, res) => {
			denyAssignedOnlyScope(req.auth!);
			const id = String(req.params.id);
			db.transaction(() => {
				const row = db.getRow("news", id);
				if (
					!row ||
					row.d?.deletedAt ||
					!moduleAllowed(req.auth!, "news", row.d.stationId)
				)
					throw error(404, "الخبر غير موجود في الأرشيف");
				const now = new Date().toISOString();
				db.writeRow(
					"news",
					id,
					{ ...row.d, updatedAt: now },
					row.p,
					req.auth!.user.id,
				);
				onReactivate(req.auth!.user, id, row.d.title, req.ip);
			});
			res.json({ success: true });
		},
	);

	return router;
}
