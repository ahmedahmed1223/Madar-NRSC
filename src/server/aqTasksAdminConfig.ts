import { isIP } from "node:net";
import { aqReceiptSummary } from "./aqTasksDatabaseReceipts";
import { z } from "zod";
import { assignmentScope } from "../shared/assignmentScope";
import { SINGLETON_ID } from "../shared/collections";
import { stationsOf } from "../shared/stations";
import { currentBusinessActor } from "./auth";
import { recordAuditEntry } from "./businessAudit";
import type { NewsroomDatabase } from "./db";

const draftKey = "aq-tasks.admin.draft.v1";
// One private draft/connection per database; separate namespace: no intake/receipt configuration reads it.
const draftSchema = z
	.object({
		connectionId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
		stationId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
		origin: z.string().min(1).max(253),
		revision: z
			.number()
			.int()
			.min(0)
			.max(Number.MAX_SAFE_INTEGER - 1),
	})
	.strict();
type DraftFields = z.infer<typeof draftSchema>;
export type AqAdminDraft = Readonly<DraftFields & { state: "draft" }>;
type Actor = Parameters<typeof currentBusinessActor>[1];

type Code =
	| "aq_config_invalid"
	| "aq_config_forbidden"
	| "aq_config_conflict"
	| "aq_config_lineage"
	| "aq_config_unavailable";
export const aqAdminErrors = {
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

export class AqAdminConfigError extends Error {
	constructor(readonly code: Code) {
		super(code);
	}
}

/** Canonical deep-link allowlist origin only. Do not resolve, request or derive admission URLs from it. */
export function normalizeAqLinkOrigin(value: unknown): string | undefined {
	if (
		typeof value !== "string" ||
		value.length > 253 ||
		!/^https:\/\/[^\s\\/@?#%]+\/?$/iu.test(value) ||
		/[\u0000-\u001f\u007f]/u.test(value)
	)
		return undefined;
	try {
		const url = new URL(value);
		const host = url.hostname;
		if (
			url.protocol !== "https:" ||
			url.username ||
			url.password ||
			url.pathname !== "/" ||
			url.search ||
			url.hash ||
			isIP(host) !== 0 ||
			host.length > 253 ||
			!host.includes(".") ||
			!host
				.split(".")
				.every((s) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(s))
		)
			return undefined;
		return url.origin;
	} catch {
		return undefined;
	}
}

export const aqAdminPermission = "system.aq_tasks_manage";

function authorizedAdmin(
	db: NewsroomDatabase,
	actor: Actor,
	holdSession: boolean,
) {
	const current = currentBusinessActor(db, actor, holdSession);
	if (!current?.can("system.settings") || !current.can(aqAdminPermission))
		throw new AqAdminConfigError("aq_config_forbidden");
	const settings = db.getRow("settings", SINGLETON_ID)?.d;
	const scope = assignmentScope(current.user, settings).stations;
	const stations = stationsOf(settings)
		.filter((station) => scope.has(station.id))
		.map(({ id, name }) => ({ id, name }));
	return { user: current.user, stations };
}

function actorForStation(
	db: NewsroomDatabase,
	actor: Actor,
	stationId: string,
	holdSession: boolean,
) {
	const current = authorizedAdmin(db, actor, holdSession);
	if (!current.stations.some((station) => station.id === stationId))
		throw new AqAdminConfigError("aq_config_forbidden");
	return current.user;
}

export function loadAqAdminSettings(
	db: NewsroomDatabase,
	actor: Actor,
	stationId?: string,
) {
	const { stations } = authorizedAdmin(db, actor, false);
	if (
		stationId !== undefined &&
		!stations.some((station) => station.id === stationId)
	)
		throw new AqAdminConfigError("aq_config_forbidden");
	const current = parseStored(db.getMeta(draftKey));
	const visible = current && (stationId === undefined || stationId === current.stationId) &&
		stations.some(station => station.id === current.stationId) ? current : null;
	const receipts = visible && aqReceiptSummary(db, visible.connectionId, visible.stationId);
	return {
		state: "draft_only" as const,
		stations,
		draft: visible ? draft(visible) : null,
		...(receipts && { receipts }),
	};
}

function parseStored(raw: string | null): DraftFields | null {
	if (raw === null || raw === "null") return null;
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		throw new AqAdminConfigError("aq_config_unavailable");
	}
	const parsed = draftSchema.safeParse(value);
	if (
		!parsed.success ||
		parsed.data.revision < 1 ||
		normalizeAqLinkOrigin(parsed.data.origin) !== parsed.data.origin
	)
		throw new AqAdminConfigError("aq_config_unavailable");
	return parsed.data;
}

function draft(fields: DraftFields): AqAdminDraft {
	return { ...fields, state: "draft" };
}

export function loadAqAdminDraft(
	db: NewsroomDatabase,
	actor: Actor,
	stationId: string,
): AqAdminDraft | null {
	actorForStation(db, actor, stationId, false);
	const current = parseStored(db.getMeta(draftKey));
	return current?.stationId === stationId ? draft(current) : null;
}

/** Only stores staged values; there is intentionally no applied/enabled policy, transport configuration or secret. */
export function saveAqAdminDraft(
	db: NewsroomDatabase,
	actor: Actor,
	input: unknown,
	ip?: string,
): AqAdminDraft {
	const parsed = draftSchema.safeParse(input);
	if (!parsed.success) throw new AqAdminConfigError("aq_config_invalid");
	const { stationId, connectionId, revision } = parsed.data;
	return db.transaction(() => {
		actorForStation(db, actor, stationId, true);
		const current = parseStored(db.lockMeta(draftKey, "null"));
		const user = actorForStation(db, actor, stationId, true);
		if (current && current.stationId !== stationId)
			throw new AqAdminConfigError("aq_config_forbidden");
		if (revision !== (current?.revision ?? 0))
			throw new AqAdminConfigError("aq_config_conflict");
		if (current && current.connectionId !== connectionId)
			throw new AqAdminConfigError("aq_config_lineage");
		const origin = normalizeAqLinkOrigin(parsed.data.origin);
		if (!origin) throw new AqAdminConfigError("aq_config_invalid");
		if (current?.origin === origin) return draft(current);
		if (revision >= Number.MAX_SAFE_INTEGER - 1)
			throw new AqAdminConfigError("aq_config_unavailable");
		const next = { stationId, connectionId, revision: revision + 1, origin };
		db.setMeta(draftKey, JSON.stringify(next));
		recordAuditEntry(
			db,
			user,
			"AQ_TASKS_DRAFT_SAVE",
			"STATION",
			stationId,
			"SECURITY",
			`حُفظت مسودة تكامل AQ Tasks (المراجعة ${next.revision}) دون تفعيل`,
			ip,
		);
		return draft(next);
	});
}
