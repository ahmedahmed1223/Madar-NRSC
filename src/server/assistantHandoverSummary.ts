import type {
	HandoverSummaryDate,
	HandoverSummaryReference,
} from "../shared/assistantHandoverSummary";
import { assistantSourceInstant } from "../shared/assistantSourceTime";
import { taskAssigneeId } from "../shared/assignedWork";
import { ENTITY_ID_PATTERN } from "../shared/collections";
import { recordedNewsDate } from "../shared/coverageSourceDate";
import { stationTimeZone } from "../shared/dates";
import { moduleForCollection } from "../shared/moduleAccess";
import { isRequestClosed } from "../shared/production";
import { isStepOpen, type CardStep } from "../shared/productionCards";
import {
	HANDOVER_REFERENCE_COLLECTIONS,
	HANDOVER_REFERENCE_LIMIT,
	handoverDate,
	type HandoverReference,
	type ShiftHandover,
	shiftHandoverPath,
} from "../shared/shiftHandovers";
import { stationWallTime } from "../shared/stationWallTime";
import { isTaskClosed, normalizeTaskStatus } from "../shared/taskWorkflow";
import type { SystemSettings } from "../types";
import type { AuthContext } from "./auth";
import type { NewsroomDatabase } from "./db";
import { moduleAllowed } from "./moduleAccess";
import { stationBindingVisible } from "./policy";
import { handoverTarget, handoverVisible } from "./shiftHandovers";

const MAX_REFERENCES = HANDOVER_REFERENCE_LIMIT;
const kind = "handover-summary" as const;

const validId = (id: unknown): id is string =>
	typeof id === "string" &&
	id !== "." &&
	id !== ".." &&
	ENTITY_ID_PATTERN.test(id);

function date(
	kind: HandoverSummaryDate["kind"],
	value: unknown,
): HandoverSummaryDate[] {
	const fact = recordedNewsDate(value);
	return fact ? [{ kind, ...fact }] : [];
}

function airDate(
	day: unknown,
	clock: unknown,
	zone: string | undefined,
): HandoverSummaryDate[] {
	if (!handoverDate(day)) return [];
	const time =
		zone && typeof clock === "string"
			? stationWallTime(day, clock, zone)
			: null;
	return date("air", time === null ? day : new Date(time).toISOString());
}

function followUp(
	open: boolean,
	blocked: boolean,
	dates: HandoverSummaryDate[],
): HandoverSummaryReference["followUp"] {
	if (open)
		return blocked ? "blocked" : dates.length ? undefined : "due-missing";
}

function referenceFacts(
	db: NewsroomDatabase,
	auth: AuthContext,
	ref: HandoverReference,
	settings: SystemSettings | undefined,
	zone: string | undefined,
): HandoverSummaryReference | undefined {
	if (
		!ref ||
		!HANDOVER_REFERENCE_COLLECTIONS.includes(ref.collection) ||
		!validId(ref.id)
	)
		return;
	const target = handoverTarget(db, auth, ref);
	if (!target) return;

	// Department or recipient access to the publication does not extend to linked stations.
	const parent =
		ref.collection === "bulletinStories" && validId(target.bulletinId)
			? db.getRow("bulletins", target.bulletinId)?.d
			: undefined;
	if (ref.collection === "bulletinStories" && (!parent || parent.deletedAt))
		return;
	const program =
		ref.collection === "episodes" && validId(target.programId)
			? db.getRow("programs", target.programId)?.d
			: undefined;
	if (
		ref.collection === "episodes" &&
		target.programId &&
		(!program || program.deletedAt)
	)
		return;
	const hasBinding = !!(target.stationId || target.ownerStationId);
	const origin =
		!hasBinding &&
		(ref.collection === "news"
			? target.authorId
			: ref.collection === "tasks"
				? taskAssigneeId(target)
				: undefined);
	const legacyStation = validId(origin)
		? db.getRow("users", origin)?.d.stationId
		: undefined;
	const bindings = [
		target.stationId,
		target.ownerStationId,
		parent?.stationId,
		parent?.ownerStationId,
		program?.stationId,
		program?.ownerStationId,
		legacyStation,
	];
	const module = moduleForCollection(ref.collection);
	if (
		bindings.some(
			(station) =>
				!stationBindingVisible(auth, station, settings) ||
				(module &&
					typeof station === "string" &&
					station.length > 0 &&
					!moduleAllowed(auth, module, station)),
		)
	)
		return;

	const id = encodeURIComponent(ref.id);
	const name = target.title || target.slug || target.name;
	const base = {
		id: ref.id,
		collection: ref.collection,
		title:
			typeof name === "string" && name.trim()
				? name.trim().slice(0, 240)
				: "مرجع التسليم",
	};
	switch (ref.collection) {
		case "news":
			return {
				...base,
				path: "/news/" + id,
				dates: [
					...date("event", target.eventDate),
					...date("published", target.publishDate),
					...date("scheduled-publication", target.scheduledDate),
				],
			};
		case "bulletins":
			return {
				...base,
				path: "/bulletins/" + id,
				dates: airDate(target.date, target.startTime, zone),
			};
		case "bulletinStories":
			return {
				...base,
				path:
					"/bulletins/" +
					encodeURIComponent(target.bulletinId) +
					"?story=" +
					id,
				dates: airDate(parent.date, parent.startTime, zone),
			};
		case "episodes":
			return {
				...base,
				path: "/episodes/" + id,
				dates: airDate(target.broadcastDate, target.startTime, zone),
			};
		case "tasks": {
			const open = !isTaskClosed(target.status);
			const dates = open ? date("due", target.dueDate) : [];
			return {
				...base,
				path: "/tasks/" + id,
				dates,
				followUp: followUp(
					open,
					normalizeTaskStatus(target.status) === "BLOCKED",
					dates,
				),
			};
		}
		case "requests": {
			const open = !isRequestClosed(target.status);
			const dates = open ? date("due", target.dueAt) : [];
			return {
				...base,
				path: "/requests/" + id,
				dates,
				followUp: followUp(open, false, dates),
			};
		}
		case "productionCards": {
			const open = target.status === "OPEN";
			const steps =
				open && Array.isArray(target.steps)
					? (target.steps as CardStep[]).filter(
							(step) => step && isStepOpen(step),
						)
					: [];
			const due = open
				? [target.dueAt, ...steps.map((step) => step.dueAt)]
						.flatMap((value) => date("due", value))
						.sort((a, b) => a.value.localeCompare(b.value))
						.slice(0, 1)
				: [];
			return {
				...base,
				path: "/cards/" + id,
				dates: [...due, ...date("air", target.airAt)],
				followUp: followUp(
					open,
					steps.some((step) => step.status === "BLOCKED"),
					due,
				),
			};
		}
	}
}

export function answerHandoverSummary(
	db: NewsroomDatabase,
	auth: AuthContext,
	id: unknown,
) {
	const unavailable = { kind: "unavailable" as const, intent: kind };
	if (!auth.can("handover.view") || !moduleAllowed(auth, "planning"))
		return unavailable;
	if (id === undefined)
		return { kind: "context-required" as const, intent: kind };
	if (!validId(id)) return unavailable;
	const row = db.getRow("shiftHandovers", id);
	const record: (ShiftHandover & { deletedAt?: string }) | undefined = row?.d;
	if (
		!record ||
		record.deletedAt ||
		record.state !== "PUBLISHED" ||
		!handoverVisible(db, auth, record)
	)
		return unavailable;

	const settings = db.getRow("settings", "singleton")?.d;
	const zone = stationTimeZone(settings?.defaultTimezone);
	const references = (Array.isArray(record.references) ? record.references : [])
		.slice(0, MAX_REFERENCES)
		.flatMap((ref) => {
			const fact = referenceFacts(db, auth, ref, settings, zone);
			return fact ? [fact] : [];
		});
	return {
		kind,
		source: {
			id,
			path: shiftHandoverPath(id),
			title: record.title,
			note: record.note,
			sourceDate: handoverDate(record.sourceDate)
				? record.sourceDate
				: undefined,
			sourceShift: record.sourceShift,
			recipientDate: record.recipientDate,
			recipientShift: record.recipientShift,
			publishedAt: assistantSourceInstant(record.publishedAt),
			references,
		},
	};
}
