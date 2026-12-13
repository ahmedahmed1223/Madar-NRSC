import { createHash } from "node:crypto";
import { Router, type Request, type RequestHandler } from "express";
import type { NewsroomDatabase } from "./db";
import { requireAuth, type AuthContext } from "./auth";
import { newId } from "../shared/ids";
import { recordAuditEntry } from "./businessAudit";
import { writeNotification } from "./notifications";
import {
	announcementCanRead,
	announcementAudienceIncludes,
	normalizeAnnouncementAudience,
	type Announcement,
	type AnnouncementAck,
	type AnnouncementRecord,
	type AnnouncementReport,
} from "../shared/announcements";
import { sanitizeAnnouncementHtml, announcementText } from "./announcementHtml";
import type { SystemSettings, User } from "../types";

class AnnouncementError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}
const receiptId = (announcementId: string, userId: string) =>
	`ack-${createHash("sha256")
		.update(JSON.stringify([announcementId, userId]))
		.digest("hex")}`;
const active = (user: User) =>
	user && user.isActive !== false && !user.deletedAt;

export function announcementsRouter(
	db: NewsroomDatabase,
	emitRevision: () => void,
): Router {
	const router = Router();
	router.use(requireAuth);
	const users = () => db.listCollection("users").map((row) => row.d as User);
	const allowed = (announcement: Announcement, auth: AuthContext) =>
		announcementCanRead(
			announcement,
			auth.user.id,
			auth.can("system.settings"),
		);
	const requirePublisher = (auth: AuthContext) => {
		if (!auth.can("announcements.publish"))
			throw new AnnouncementError(403, "لا تملك صلاحية إدارة التعاميم");
	};
	const getAnnouncement = (id: string, auth: AuthContext, live = false) => {
		const row = db.getRow("announcements", id);
		if (
			!row?.d ||
			!allowed(row.d, auth) ||
			(live && row.d.expiresAt && Date.parse(row.d.expiresAt) <= Date.now())
		)
			throw new AnnouncementError(404, "التعميم غير متاح");
		return row;
	};
	const endpoint =
		(
			operation: (auth: AuthContext, req: Request) => object,
			mutation = false,
		): RequestHandler =>
		(req, res, next) => {
			try {
				res.setHeader("Cache-Control", "no-store");
				const before = db.currentRev();
				const result = mutation
					? db.transaction(() => operation(req.auth!, req))
					: operation(req.auth!, req);
				if (mutation && db.currentRev() !== before) emitRevision();
				res.json({ success: true, ...result });
			} catch (error) {
				if (error instanceof AnnouncementError)
					res
						.status(error.status)
						.json({ success: false, error: error.message });
				else next(error);
			}
		};
	const recipientsFor = (announcement: Announcement) =>
		announcement.recipientIds ||
		users()
			.filter((user) => active(user) && user.id !== announcement.authorId)
			.map((user) => user.id);
	router.get(
		"/",
		endpoint((auth) => {
			const byAnnouncement = new Map<string, Map<string, AnnouncementAck>>();
			for (const row of db.listCollection("announcementAcks")) {
				const receipt = row.d as AnnouncementAck;
				if (!byAnnouncement.has(receipt.announcementId))
					byAnnouncement.set(receipt.announcementId, new Map());
				byAnnouncement
					.get(receipt.announcementId)!
					.set(receipt.userId, receipt);
			}
			const rows = db
				.listCollection("announcements")
				.map((row) => row.d as Announcement)
				.filter((announcement) => announcement && allowed(announcement, auth))
				.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
				.map((announcement) => {
					const receipts = byAnnouncement.get(announcement.id);
					const own = receipts?.get(auth.user.id);
					const recipients = recipientsFor(announcement);
					const record: AnnouncementRecord = {
						id: announcement.id,
						title: announcement.title,
						body: announcement.body,
						bodyHtml: announcement.bodyHtml,
						audience: announcement.audience,
						isRecipient: recipients.includes(auth.user.id),
						authorId: announcement.authorId,
						authorName: announcement.authorName,
						createdAt: announcement.createdAt,
						expiresAt: announcement.expiresAt,
						archivedAt: announcement.archivedAt,
						acknowledgedAt: own?.acknowledgedAt,
					};
					if (auth.can("announcements.publish") && (announcement.authorId === auth.user.id || auth.can("system.settings"))) {
						record.recipientCount = recipients.length;
						record.displayedCount = recipients.filter(
							(id) => receipts?.get(id)?.displayedAt,
						).length;
						record.openedCount = recipients.filter(
							(id) => receipts?.get(id)?.openedAt,
						).length;
						record.acknowledgedCount = recipients.filter(
							(id) => receipts?.get(id)?.acknowledgedAt,
						).length;
					}
					return record;
				});
			return { rows };
		}),
	);

	router.post(
		"/",
		endpoint((auth, req) => {
			requirePublisher(auth);
			const { title, body, bodyHtml, expiresAt } = req.body || {};
			if (
				typeof title !== "string" ||
				!title.trim() ||
				title.trim().length > 180 ||
				typeof body !== "string" ||
				body.length > 50000
			)
				throw new AnnouncementError(400, "أدخل عنوانًا ونصًا صالحين للتعميم");
			if (
				bodyHtml !== undefined &&
				(typeof bodyHtml !== "string" || bodyHtml.length > 50000)
			)
				throw new AnnouncementError(400, "محتوى HTML طويل أو غير صالح");
			const cleanHtml =
				typeof bodyHtml === "string"
					? sanitizeAnnouncementHtml(bodyHtml)
					: undefined;
			const text =
				cleanHtml !== undefined
					? announcementText(cleanHtml) ||
						(/<img\b[^>]*\bsrc=/i.test(cleanHtml) ? "صورة مرفقة" : "")
					: body.trim();
			if (!text || text.length > 10000)
				throw new AnnouncementError(400, "أدخل نص تعميم لا يتجاوز 10,000 حرف");
			if (
				expiresAt !== undefined &&
				(typeof expiresAt !== "string" ||
					!Number.isFinite(Date.parse(expiresAt)) ||
					Date.parse(expiresAt) <= Date.now())
			)
				throw new AnnouncementError(400, "تاريخ انتهاء التعميم غير صالح");
			const settings = db.getRow("settings", "singleton")?.d as SystemSettings;
			let audience;
			try {
				audience = normalizeAnnouncementAudience(req.body.audience, settings);
			} catch (error) {
				throw new AnnouncementError(
					400,
					error instanceof Error ? error.message : "الجمهور المستهدف غير صالح",
				);
			}
			const recipients = users().filter(
				(user) =>
					active(user) &&
					user.id !== auth.user.id &&
					announcementAudienceIncludes(audience, user, settings),
			);
			if (!recipients.length)
				throw new AnnouncementError(
					400,
					"لا يوجد مستخدمون فعالون ضمن الجمهور المختار",
				);
			const now = new Date().toISOString();
			const id = newId("announcement");
			const announcement: Announcement = {
				id,
				title: title.trim(),
				body: text,
				...(cleanHtml !== undefined ? { bodyHtml: cleanHtml } : {}),
				audience,
				recipientIds: recipients.map((user) => user.id),
				authorId: auth.user.id,
				authorName: auth.user.fullName,
				createdAt: now,
				...(expiresAt ? { expiresAt } : {}),
			};
			db.writeRow(
				"announcements",
				id,
				announcement,
				db.positionBounds("announcements").min - 1,
				auth.user.id,
			);
			recordAuditEntry(db, auth.user, "ANNOUNCEMENT_PUBLISH", "ANNOUNCEMENT", id, "INFO", `نشر تعميم إداري: ${announcement.title}`, req.ip);
			for (const user of recipients) {
				const idForUser =
					"announcement-" +
					createHash("sha256")
						.update(JSON.stringify([id, user.id]))
						.digest("hex");
				writeNotification(
					db,
					{
						userId: user.id,
						senderId: auth.user.id,
						title: "تعميم إداري جديد",
						message: announcement.title,
						category: "system",
						type: "ANNOUNCEMENT",
						linkUrl: "/announcements",
					},
					{ id: idForUser, createdAt: now },
				);
			}
			return { row: announcement };
		}, true),
	);

	const recordEvent = (event: "displayedAt" | "openedAt" | "acknowledgedAt") =>
		endpoint((auth, req) => {
			const announcement = getAnnouncement(String(req.params.id), auth, true);
			if (!recipientsFor(announcement.d).includes(auth.user.id))
				throw new AnnouncementError(404, "التعميم غير متاح");
			const id = receiptId(announcement.id, auth.user.id);
			const existing = db.getRow("announcementAcks", id);
			const before = existing?.d as AnnouncementAck | undefined;
			if (before?.[event]) return { [event]: before[event] };
			const now = new Date().toISOString();
			const receipt: AnnouncementAck = {
				...before,
				id,
				announcementId: announcement.id,
				userId: auth.user.id,
				userName: auth.user.fullName,
				displayedAt: before?.displayedAt || now,
				[event]: now,
			};
			db.writeRow(
				"announcementAcks",
				id,
				receipt,
				existing?.p ?? db.positionBounds("announcementAcks").min - 1,
				auth.user.id,
			);
			return { [event]: now };
		}, true);
	router.post("/:id/view", recordEvent("displayedAt"));
	router.post("/:id/open", recordEvent("openedAt"));
	router.post("/:id/ack", recordEvent("acknowledgedAt"));

	router.get(
		"/:id/report",
		endpoint((auth, req) => {
			requirePublisher(auth);
			const row = getAnnouncement(String(req.params.id), auth);
			if (row.d.authorId !== auth.user.id && !auth.can("system.settings")) {
				throw new AnnouncementError(403, "يقتصر تقرير الاطلاع على ناشر التعميم أو مدير النظام");
			}
			const profiles = new Map(users().map((user) => [user.id, user]));
			const receipts = new Map(
				db
					.listCollection("announcementAcks")
					.map((item) => item.d as AnnouncementAck)
					.filter((receipt) => receipt.announcementId === row.id)
					.map((receipt) => [receipt.userId, receipt]),
			);
			const recipients = recipientsFor(row.d).map((userId) => ({
				userId,
				userName: profiles.get(userId)?.fullName || "حساب سابق",
				stationId: profiles.get(userId)?.stationId,
				departmentId: profiles.get(userId)?.departmentId,
				displayedAt: receipts.get(userId)?.displayedAt,
				openedAt: receipts.get(userId)?.openedAt,
				acknowledgedAt: receipts.get(userId)?.acknowledgedAt,
			}));
			const data: AnnouncementReport = {
				id: row.id,
				title: row.d.title,
				total: recipients.length,
				displayed: recipients.filter((receipt) => receipt.displayedAt).length,
				opened: recipients.filter((receipt) => receipt.openedAt).length,
				acknowledged: recipients.filter((receipt) => receipt.acknowledgedAt)
					.length,
				recipients,
			};
			return { data };
		}),
	);
	router.patch(
		"/:id/archive",
		endpoint((auth, req) => {
			requirePublisher(auth);
			const row = getAnnouncement(String(req.params.id), auth);
			if (row.d.authorId !== auth.user.id && !auth.can("system.settings")) {
				throw new AnnouncementError(403, "تقتصر أرشفة التعميم على ناشره أو مدير النظام");
			}
			const archive =
				typeof req.body?.archived === "boolean"
					? req.body.archived
					: !row.d.archivedAt;
			const archivedAt = archive
				? row.d.archivedAt || new Date().toISOString()
				: undefined;
			const updated = { ...row.d, archivedAt };
			if (row.d.archivedAt !== archivedAt) {
				db.writeRow("announcements", row.id, updated, row.p, auth.user.id);
				recordAuditEntry(db, auth.user, archive ? "ANNOUNCEMENT_ARCHIVE" : "ANNOUNCEMENT_UNARCHIVE", "ANNOUNCEMENT", row.id, "INFO", `${archive ? "أرشفة" : "إلغاء أرشفة"} تعميم: ${row.d.title}`, req.ip);
			}
			return { row: updated };
		}, true),
	);
	return router;
}
