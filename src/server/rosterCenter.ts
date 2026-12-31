import { rosterAdjustmentRouter } from './rosterAdjustments';
import { ROSTER_SWAPS_KEY as SWAPS_KEY,readRosterSwaps } from './rosterSwapRecords';
import { insufficientRosterRest } from './rosterRest';
import { createHash, randomUUID } from "node:crypto";
import { type Response, Router } from "express";
import { z } from "zod";
import { assignedWorkOnly } from "../shared/assignedWork";
import { ENTITY_ID_PATTERN } from "../shared/collections";
import { addDaysIso, stationTimeZone } from "../shared/dates";
import {
	departmentIdOf,
	departmentStationIds,
	departmentsOf,
} from "../shared/departments";
import {
	type RosterEntry,
	rosterEntryError,
	rosterEntryId,
	rosterEntryWindow,
	rosterHours,
	SHIFTS,
} from "../shared/roster";
import {
	DEFAULT_ROSTER_CENTER_POLICY,
	type RosterCenterConflict,
	type RosterCenterCoverage,
	type RosterCenterDraft,
	type RosterCenterScope,
	type RosterCenterWindow,
	type RosterSwapRequest,
} from "../shared/rosterCenter";
import { hrSkillProfiles } from "./hrPeople";
import { periodRosterCoverage, rosterSkillCoverage } from "../shared/rosterCoverage";
import { leaveOverlapsShift } from "../shared/rosterLeaves";
import {
	projectRoster,
	type RosterPlanRecord,
	type RosterShiftType,
} from "../shared/rosterPlans";
import { rosterScope } from "../shared/rosterScope";
import { stationsOf } from "../shared/stations";
import { stationWall } from "../shared/stationTime";
import { canManageWorkLogScope } from "../shared/workLogScope";
import type { User } from "../types";
import { type AuthContext, buildAuthContext } from "./auth";
import { recordAuditEntry } from "./businessAudit";
import type { NewsroomDatabase } from "./db";
import { moduleAllowed, moduleAllowedForUser } from "./moduleAccess";
import { writeNotification } from "./notifications";
import { stationBindingVisible } from "./policy";
import { approvedRosterLeaves } from "./rosterLeaves";
import { policyKey, rosterCenterPolicy } from "./rosterCenterPolicy";
import { projectDatabaseRoster } from "./rosterProjection";
import { changeBus } from "./sync";

const id = z.string().regex(ENTITY_ID_PATTERN);
const scopeSchema = z.object({ stationId: id, departmentId: id });
const windowSchema = scopeSchema.extend({
	from: z.iso.date(),
	to: z.iso.date(),
});
const revision = z.number().int().nonnegative();
const day = z.number().int().min(0).max(6);
const policySchema = z
	.object({
		mode: z.enum(["fixed", "rotational", "flex", "assignment"]),
		workingDays: z.array(day).max(7),
		restDays: z.array(day).max(7),
		minCoverage: z.number().int().min(0).max(100),
		minCoverageByShift: z
			.record(id, z.number().int().min(0).max(100))
			.optional()
			.refine((v) => Object.keys(v ?? {}).length <= 100),
		allowScheduleRequests:z.boolean().optional(),
		scheduleRequestApproval:z.enum(["MANAGER","HR","BOTH"]).optional(),
		minRestMinutes:z.number().int().min(0).max(1440).optional(),
		minCoverageBySkill:z.array(z.object({shiftId:id,skill:z.string().trim().min(1).max(100),minimum:z.number().int().min(1).max(100)}).strict()).max(30).optional().refine(rows=>!rows||new Set(rows.map(row=>JSON.stringify([row.shiftId,row.skill]))).size===rows.length),
		delegateUserIds: z.array(id).max(30),
	})
	.strict()
	.refine(
		(p) =>
			new Set([...p.workingDays, ...p.restDays]).size === 7 &&
			p.workingDays.length + p.restDays.length === 7 &&
			new Set(p.delegateUserIds).size === p.delegateUserIds.length,
	);
const entrySchema = z
	.object({
		id,
		date: z.iso.date(),
		departmentId: id,
		stationId: id,
		userName: z.string().max(200),
		userId: id,
		shift: z.enum(["MORNING", "EVENING", "NIGHT"]),
		assignmentId: z
			.string()
			.regex(/^[A-Za-z0-9_-]{1,32}$/)
			.optional(),
		startTime: z.string().optional(),
		endTime: z.string().optional(),
		shiftLabel: z.string().max(80).optional(),
		isLead: z.boolean().optional(),
		notes: z.string().max(500).optional(),
	})
	.strict();
const draftSchema = windowSchema
	.extend({
		revision,
		entries: z.array(entrySchema).max(400),
		eventName: z.string().trim().max(120).optional(),
	})
	.strict();
const publishSchema = windowSchema.extend({ revision }).strict();
const swapSchema = z
	.object({
		sourceEntryId: id,
		targetUserId: id,
		targetEntryId: id.optional(),
		note: z.string().trim().max(500).optional(),
	})
	.strict();
const swapAction = z
	.object({
		action: z.enum(["ACCEPT", "DECLINE", "APPROVE", "REJECT", "WITHDRAW"]),
		revision,
	})
	.strict();
const hash = (value: unknown) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
const draftKey = (w: RosterCenterWindow) =>
	"roster:center:draft:v1:" + hash([w.stationId, w.departmentId, w.from, w.to]);

const validWindow = (w: { from: string; to: string }) =>
	w.from <= w.to && w.to <= addDaysIso(w.from, 30);
const active = (u: User | undefined): u is User =>
	!!u && !u.deletedAt && u.isActive !== false;

export function rosterCenterRouter(db: NewsroomDatabase): Router {
	const router = Router();
	router.use("/adjustments",rosterAdjustmentRouter(db));
	const settings = () => db.getRow("settings", "singleton")?.d;
	const people = () => db.listCollection("users").map((r) => r.d as User);
	const user = (id: string) => db.getRow("users", id)?.d as User | undefined;
	const dept = (u: User) => departmentIdOf(u, departmentsOf(settings()));
	const fail = (res: Response, status: number, error: string) =>
		res.status(status).json({ error });
	const policy = (s: RosterCenterScope) => rosterCenterPolicy(db, s);
	const draft = (w: RosterCenterWindow): RosterCenterDraft | null =>
		JSON.parse(db.getMeta(draftKey(w)) ?? "null");
	const swaps = (): RosterSwapRequest[] =>
		readRosterSwaps(db);
	const zone = () => stationTimeZone(settings()?.defaultTimezone) ?? "UTC";
	const today = () => stationWall(Date.now(), zone()).date;
	const futureShift = (entry: RosterEntry) => {
		const window = rosterEntryWindow(entry, zone());
		return !!window && window.start > Date.now();
	};
	const snapshot = (entry: RosterEntry) => {
		const hours = rosterHours(entry);
		return hours
			? {
					date: entry.date,
					label: hours.label,
					start: hours.start,
					end: hours.end,
					userName: entry.userName,
				}
			: undefined;
	};
	const overlapsWindow = (row: RosterSwapRequest, from: string, to: string) =>
		(row.date >= from && row.date <= to) ||
		(!!row.targetDate && row.targetDate >= from && row.targetDate <= to);
	const matches = (s: RosterCenterScope, u: User | undefined) =>
		active(u) &&
		u.stationId === s.stationId &&
		dept(u) === s.departmentId &&
		moduleAllowedForUser(db, "planning", u.id, s.stationId);
	const sameScope = (s: RosterCenterScope, e: RosterEntry) =>
		e.departmentId === s.departmentId &&
		(e.stationId ?? user(e.userId)?.stationId) === s.stationId;
	const access = (auth: AuthContext, s: RosterCenterScope) => {
		const all = departmentsOf(settings());
		const d = all.find((x) => x.id === s.departmentId && !x.archived);
		const stationIds = d && departmentStationIds(d, all);
		return (
			!assignedWorkOnly(auth.can) &&
			!!d &&
			stationsOf(settings()).some((x) => x.id === s.stationId) &&
			(!stationIds || stationIds.includes(s.stationId)) &&
			moduleAllowed(auth, "planning", s.stationId) &&
			stationBindingVisible(auth, s.stationId, settings())
		);
	};
	const manager = (auth: AuthContext, s: RosterCenterScope) =>
		access(auth, s) &&
		rosterScope(auth.user, auth.can, settings()).canManageDepartment(
			s.departmentId,
		);
	const canPlan = (auth: AuthContext, s: RosterCenterScope) =>
		manager(auth, s) ||
		(access(auth, s) &&
			matches(s, auth.user) &&
			policy(s).delegateUserIds.includes(auth.user.id));
	const members = (s: RosterCenterScope) =>
		people().filter((u) => matches(s, u));
	const compact = (u: User) => ({ id: u.id, name: u.fullName });
	const shiftTypesFor = (w: RosterCenterScope) =>
		db
			.listCollection("rosterPlans")
			.map((r) => r.d as RosterPlanRecord)
			.filter(
				(r): r is RosterShiftType =>
					r.kind === "shift" &&
					r.stationId === w.stationId &&
					r.departmentId === w.departmentId &&
					!r.archived,
			);

	const readSchedule = (w: RosterCenterWindow) =>
		projectDatabaseRoster(db, w.from, w.to).filter((e) => sameScope(w, e));
	const alert = (
		userId: string,
		title: string,
		message: string,
		linkUrl = "/my-roster",
	) =>
		writeNotification(db, {
			userId,
			title,
			message,
			category: "system",
			linkUrl,
			inAppOnly: true,
		});
	const emit = () => changeBus.emit("rev", db.currentRev());
	const conflicts = (
		w: RosterCenterWindow,
		proposed: RosterEntry[],
		excluded: string[] = [],
	): RosterCenterConflict[] => {
		const existing = projectDatabaseRoster(
			db,
			addDaysIso(w.from, -1),
			addDaysIso(w.to, 1),
		).filter((e) => !excluded.includes(e.id));
		const leaves = approvedRosterLeaves(
			db,
			[...new Set(proposed.map((e) => e.userId))],
			addDaysIso(w.from, -1),
			addDaysIso(w.to, 1),
		);
		const restMinutes=policy(w).minRestMinutes??0;
		const out: RosterCenterConflict[] = [];
		for (const [index, e] of proposed.entries()) {
			if (!matches(w, user(e.userId))) {
				out.push({
					kind: "invalid-member",
					entryId: e.id,
					message: "الموظف غير نشط أو خارج القسم والمحطة",
				});
				continue;
			}
			if (leaves.some((l) => l.userId === e.userId && leaveOverlapsShift(l, e)))
				out.push({
					kind: "leave",
					entryId: e.id,
					message: "تتداخل المناوبة مع إجازة معتمدة",
				});
			const slot = rosterEntryWindow(e, zone());
			const overlaps = (other: RosterEntry) => {
				const otherSlot = rosterEntryWindow(other, zone());
				return (
					slot &&
					otherSlot &&
					slot.start < otherSlot.end &&
					otherSlot.start < slot.end
				);
			};
			for (const other of [...existing, ...proposed.slice(0, index)]) {
				if (other.userId !== e.userId) continue;
				if (
					other.generatedFrom &&
					other.departmentId === e.departmentId &&
					other.date === e.date
				) {
					out.push({
						kind: "existing-plan",
						entryId: e.id,
						otherEntryId: other.id,
						message: "مناوبة خطة متكررة قائمة؛ لا تستبدلها من المسودة",
					});
				} else if (other.id === e.id || overlaps(other)) {
					out.push({
						kind: "overlap",
						entryId: e.id,
						otherEntryId: other.id,
						message: "تتداخل مناوبتان للموظف نفسه",
					});
				} else if(insufficientRosterRest(e,other,restMinutes,zone())){
                  out.push({kind:"rest",entryId:e.id,otherEntryId:other.id,message:"الراحة بين المناوبتين أقل من الحد المحدد في سياسة القسم"});
                }
			}
		}
		return out;
	};
	// A forecast is available only when the saved draft can be published atomically.
	const publicationFailure = (
		proposed: RosterEntry[],
		issues: RosterCenterConflict[],
	) => {
		const currentDate = today();
		if (issues.length || proposed.some((e) => e.date < currentDate))
			return {
				error: "توجد تعارضات أو أيام سابقة؛ راجع المسودة",
				conflicts: issues,
			};
		if (proposed.some((e) => db.getRow("roster", e.id, true)))
			return { error: "معرّف مناوبة موجود؛ أنشئ مناوبة جديدة" };
		return null;
	};
	router.get("/", (req, res) => {
		res.setHeader("Cache-Control", "no-store");
		const parsed = windowSchema.safeParse(req.query);
		if (!parsed.success || !validWindow(parsed.data))
			return fail(res, 400, "فترة الدوام غير صالحة");
		const w = parsed.data;
		const auth = req.auth!;
		if (!canPlan(auth, w))
			return fail(res, 403, "لا تملك صلاحية إدارة هذا القسم والمحطة");
		const p = policy(w),
			entries = readSchedule(w),
			d = draft(w);
		const staff = members(w);
		const approvedLeaves = approvedRosterLeaves(
			db,
			staff.map((u) => u.id),
			addDaysIso(w.from, -1),
			addDaysIso(w.to, 1),
		);
		const proposed = d?.status === "DRAFT" ? d.entries : [];
		const issues = proposed.length ? conflicts(w, proposed) : [];
		const plannedHours = entries.reduce((n, e) => {
			const slot = rosterEntryWindow(e, zone());
			return n + (slot ? (slot.end - slot.start) / 3600000 : 0);
		}, 0);
		const shiftTypes = shiftTypesFor(w);
		const periods = shiftTypes.length
			? shiftTypes
			: SHIFTS.map((s) => ({
					id: s.id,
					label: s.name,
					start: s.start,
					end: s.end,
				}));
		const periodEntries = readSchedule({
			...w,
			from: addDaysIso(w.from, -1),
			to: addDaysIso(w.to, 1),
		});
		const eligible = new Set(staff.map((u) => u.id));
		const skillProfiles=p.minCoverageBySkill?.length?hrSkillProfiles(db,[...eligible]):new Map();
		const measureCoverage = (
			dailyEntries: RosterEntry[],
			extendedEntries: RosterEntry[],
		): RosterCenterCoverage => {
			const coverage = [];
			for (let date = w.from; date <= w.to; date = addDaysIso(date, 1)) {
				if (!p.workingDays.includes(new Date(date + "T00:00:00Z").getUTCDay()))
					continue;
				const work = dailyEntries.filter((e) => e.date === date);
				const planned = new Set(work.map((e) => e.userId)).size;
				const available = new Set(
					work
						.filter(
							(e) =>
								eligible.has(e.userId) &&
								!approvedLeaves.some(
									(l) => l.userId === e.userId && leaveOverlapsShift(l, e),
								),
						)
						.map((e) => e.userId),
				).size;
				coverage.push({ date, planned, available, minimum: p.minCoverage });
			}
			const periodCoverage = coverage.flatMap(({ date }) =>
				periods.map((period) => ({
					date,
					shiftId: period.id,
					label: period.label,
					start: period.start,
					end: period.end,
					...periodRosterCoverage(
						date,
						period.start,
						period.end,
						extendedEntries,
						approvedLeaves,
						eligible,
					),
					minimum: p.minCoverageByShift?.[period.id] ?? p.minCoverage,
                    ...(p.minCoverageBySkill?.some(row=>row.shiftId===period.id)?{skills:rosterSkillCoverage(date,period.start,period.end,extendedEntries,approvedLeaves,eligible,skillProfiles,p.minCoverageBySkill.filter(row=>row.shiftId===period.id))}:{}),
				})),
			);
			return { coverage, periodCoverage };
		};
		const confirmed = measureCoverage(entries, periodEntries);
		const forecast =
			proposed.length && !publicationFailure(proposed, issues)
				? measureCoverage(
						[...entries, ...proposed],
						[...periodEntries, ...proposed],
					)
				: null;
		res.json({
			policy: p,
			entries,
			approvedLeaves,
			draft: d,
			...confirmed,
			forecast,
			conflicts: issues,
			members: staff.map(compact),
			shiftTypes,
			swaps: swaps().filter(
				(s) =>
					s.stationId === w.stationId &&
					s.departmentId === w.departmentId &&
					overlapsWindow(s, w.from, w.to) &&
					(manager(auth, w) ||
						s.sourceUserId === auth.user.id ||
						s.targetUserId === auth.user.id),
			),
			report: { plannedHours, actualHours: null, achievementCount: null },
			canManagePolicy: manager(auth, w),
			canReadAchievements:
				moduleAllowed(auth, "tasks", w.stationId) &&
				canManageWorkLogScope(auth, w, departmentsOf(settings()), settings()),
		});
	});
	router.put("/policy", (req, res) => {
		const parsed = scopeSchema
			.extend({ policy: policySchema })
			.strict()
			.safeParse(req.body);
		if (!parsed.success) return fail(res, 400, "سياسة الدوام غير صالحة");
		const { stationId, departmentId, policy: p } = parsed.data,
			s = { stationId, departmentId };
		if (!manager(req.auth!, s))
			return fail(res, 403, "لا تملك صلاحية ضبط سياسة هذا القسم");
		const custom = shiftTypesFor(s);
		const validPeriodIds = new Set(
			(custom.length ? custom : SHIFTS).map((t) => t.id),
		);
		if (
			(p.minCoverageBySkill??[]).some(row=>!validPeriodIds.has(row.shiftId)) || Object.keys(p.minCoverageByShift ?? {}).some(
				(key) => !validPeriodIds.has(key),
			)
		)
			return fail(res, 400, "اختر فترة مناوبة معرّفة للقسم");
		if (p.delegateUserIds.some((id) => !matches(s, user(id))))
			return fail(res, 400, "يجب اختيار موظف نشط من القسم لتفويض التخطيط");
		db.transaction(() => {
			db.lockMeta(policyKey(s), JSON.stringify(DEFAULT_ROSTER_CENTER_POLICY));
			db.setMeta(policyKey(s), JSON.stringify(p));
			recordAuditEntry(
				db,
				req.auth!.user,
				"ROSTER_POLICY",
				"ROSTER",
				policyKey(s),
				"INFO",
				"تعديل سياسة الدوام",
				req.ip,
			);
		});
		emit();
		res.json(p);
	});
	router.put("/draft", (req, res) => {
		const parsed = draftSchema.safeParse(req.body);
		if (!parsed.success || !validWindow(parsed.data))
			return fail(res, 400, "بيانات مسودة الدوام غير صالحة");
		const { stationId, departmentId, from, to, revision, eventName } =
				parsed.data,
			w = { stationId, departmentId, from, to };
		if (!canPlan(req.auth!, w))
			return fail(res, 403, "لا تملك صلاحية تخطيط هذا القسم");
		const entries: RosterEntry[] = [];
		for (const e of parsed.data.entries) {
			const candidate = user(e.userId);
			if (
				e.stationId !== stationId ||
				e.departmentId !== departmentId ||
				!matches(w, candidate) ||
				e.date < from ||
				e.date > to ||
				e.date < today() ||
				rosterEntryError(e, departmentsOf(settings()))
			)
				return fail(res, 400, "المناوبة غير صالحة أو خارج نطاق المسودة");
			entries.push({
				...e,
				userName: candidate!.fullName,
				createdBy: req.auth!.user.id,
			});
		}
		if (new Set(entries.map((e) => e.id)).size !== entries.length)
			return fail(res, 400, "معرّفات مناوبات مكررة");
		const result = db.transaction(() => {
			if (!canPlan(req.auth!, w)) return { denied: true } as const;
			const before: RosterCenterDraft | null = JSON.parse(
				db.lockMeta(draftKey(w), "null") ?? "null",
			);
			if ((before?.revision ?? 0) !== revision) return null;
			const next: RosterCenterDraft = {
				...w,
				entries,
				revision: revision + 1,
				status: "DRAFT",
				savedAt: new Date().toISOString(),
				savedBy: req.auth!.user.fullName,
				eventName,
			};
			db.setMeta(draftKey(w), JSON.stringify(next));
			recordAuditEntry(
				db,
				req.auth!.user,
				"ROSTER_DRAFT",
				"ROSTER",
				draftKey(w),
				"INFO",
				"حفظ مسودة دوام دون نشر",
				req.ip,
			);
			return next;
		});
		if (!result) return fail(res, 409, "تغيرت المسودة؛ أعد تحميلها");
		if ("denied" in result)
			return fail(res, 403, "لم تعد صلاحية التخطيط متاحة");
		emit();
		res.json(result);
	});
	router.post("/publish", (req, res) => {
		const parsed = publishSchema.safeParse(req.body);
		if (!parsed.success || !validWindow(parsed.data))
			return fail(res, 400, "فترة الدوام غير صالحة");
		const { revision, ...w } = parsed.data;
		if (!manager(req.auth!, w))
			return fail(res, 403, "لا تملك صلاحية نشر الدوام");
		const result = db.transaction(() => {
			db.lockMeta(policyKey(w), JSON.stringify(DEFAULT_ROSTER_CENTER_POLICY));
			const before: RosterCenterDraft | null = JSON.parse(
				db.lockMeta(draftKey(w), "null") ?? "null",
			);
			if (
				!before ||
				!before.entries.length ||
				before.status !== "DRAFT" ||
				before.revision !== revision
			)
				return { error: "تغيرت المسودة؛ أعد تحميلها" };
			const issues = conflicts(w, before.entries);
			const failure = publicationFailure(before.entries, issues);
			if (failure) return failure;
			for (const e of before.entries)
				db.writeRow(
					"roster",
					e.id,
					e,
					db.positionBounds("roster").min - 1,
					req.auth!.user.id,
				);
			const next: RosterCenterDraft = {
				...before,
				revision: revision + 1,
				status: "PUBLISHED",
				publishedAt: new Date().toISOString(),
				publishedBy: req.auth!.user.fullName,
			};
			db.setMeta(draftKey(w), JSON.stringify(next));
			for (const uid of new Set(before.entries.map((e) => e.userId)))
				alert(
					uid,
					"نشر جدول الدوام",
					"تم نشر مناوبات جديدة للفترة " + w.from + " – " + w.to,
				);
			recordAuditEntry(
				db,
				req.auth!.user,
				"ROSTER_PUBLISH",
				"ROSTER",
				draftKey(w),
				"INFO",
				"نشر مسودة دوام دون حذف أو تعديل المناوبات القائمة",
				req.ip,
			);
			return { draft: next };
		});
		if ("error" in result) return res.status(409).json(result);
		emit();
		res.json(result.draft);
	});
	router.get("/swaps", (req, res) => {
		res.setHeader("Cache-Control", "no-store");
		const auth = req.auth!;
		const range = z
			.object({ from: z.iso.date(), to: z.iso.date() })
			.safeParse(req.query);
		if (!range.success || !validWindow(range.data))
			return fail(res, 400, "الفترة غير صالحة");
		const s = {
			stationId: auth.user.stationId ?? "",
			departmentId: dept(auth.user),
		};
		if (!access(auth, s)) return fail(res, 403, "طلبات التبديل غير متاحة");
		const { from, to } = range.data;
		res.json({
			rows: swaps().filter(
				(r) =>
					(r.sourceUserId === auth.user.id ||
						r.targetUserId === auth.user.id) &&
					r.stationId === s.stationId &&
					r.departmentId === s.departmentId &&
					overlapsWindow(r, from, to),
			),
			eligibleTargets: members(s)
				.filter((u) => u.id !== auth.user.id)
				.map(compact),
			eligibleTargetEntries: readSchedule({ ...s, from, to })
				.filter(
					(e) =>
						e.userId !== auth.user.id &&
						!e.generatedFrom &&
						futureShift(e) &&
						matches(s, user(e.userId)),
				)
				.map((e) => ({
					id: e.id,
					userId: e.userId,
					userName: e.userName,
					date: e.date,
					departmentId: e.departmentId,
					stationId: e.stationId,
					shift: e.shift,
					startTime: e.startTime,
					endTime: e.endTime,
					shiftLabel: e.shiftLabel,
				})),
			ownEntries: readSchedule({ ...s, from, to }).filter(
				(e) => e.userId === auth.user.id && !e.generatedFrom && futureShift(e),
			),
		});
	});
	router.post("/swaps", (req, res) => {
		const parsed = swapSchema.safeParse(req.body);
		if (!parsed.success) return fail(res, 400, "طلب التبديل غير صالح");
		const auth = req.auth!,
			s = {
				stationId: auth.user.stationId ?? "",
				departmentId: dept(auth.user),
			};
		if (!access(auth, s)) return fail(res, 403, "طلبات التبديل غير متاحة");
		const { sourceEntryId, targetUserId, targetEntryId, note } = parsed.data;
		const result = db.transaction(() => {
			const target = user(targetUserId);
			const sourceRow = db.getRow("roster", sourceEntryId);
			const source = sourceRow?.d as RosterEntry | undefined;
			const targetRow = targetEntryId
				? db.getRow("roster", targetEntryId)
				: undefined;
			const peer = targetRow?.d as RosterEntry | undefined;
			if (
				!source ||
				source.generatedFrom ||
				source.userId !== auth.user.id ||
				!sameScope(s, source) ||
				!futureShift(source) ||
				!matches(s, target) ||
				!matches(s, user(auth.user.id)) ||
				targetUserId === auth.user.id ||
				(targetEntryId &&
					(!peer ||
						peer.generatedFrom ||
						peer.userId !== targetUserId ||
						!sameScope(s, peer) ||
						!futureShift(peer) ||
						peer.date > addDaysIso(source.date, 30) ||
						source.date > addDaysIso(peer.date, 30)))
			)
				return {
					status: 400,
					error: "اختر مناوبتين قادمتين ضمن القسم والفترة نفسها",
				};
			const rows: RosterSwapRequest[] = JSON.parse(
				db.lockMeta(SWAPS_KEY, "[]") ?? "[]",
			);
			const ids = new Set([sourceEntryId, targetEntryId].filter(Boolean));
			if (
				rows.some(
					(r) =>
						["PENDING", "ACCEPTED"].includes(r.status) &&
						(ids.has(r.sourceEntryId) || ids.has(r.targetEntryId)),
				)
			)
				return { status: 409, error: "يوجد طلب قائم لإحدى المناوبات" };
			const next: RosterSwapRequest = {
				...s,
				id: randomUUID(),
				revision: 1,
				status: "PENDING",
				sourceEntryId,
				sourceUserId: auth.user.id,
				sourceName: auth.user.fullName,
				targetUserId,
				targetName: target!.fullName,
				date: source.date,
				note,
				createdAt: new Date().toISOString(),
				targetEntryId,
				targetDate: peer?.date,
				sourceVersion: sourceRow?.v,
				targetVersion: targetRow?.v,
				sourceShift: snapshot({ ...source, userName: auth.user.fullName }),
				targetShift: peer
					? snapshot({ ...peer, userName: target!.fullName })
					: undefined,
			};
			db.setMeta(SWAPS_KEY, JSON.stringify([...rows, next]));
			alert(
				targetUserId,
				"طلب تبديل مناوبة",
				"يريد زميلك تبديل مناوبة " +
					source.date +
					(peer ? " مقابل " + peer.date : ""),
			);
			recordAuditEntry(
				db,
				auth.user,
				"ROSTER_SWAP_REQUEST",
				"ROSTER",
				next.id,
				"INFO",
				"طلب تبديل مناوبة",
				req.ip,
			);
			return { status: 201, row: next };
		});
		if (result.status !== 201) return res.status(result.status).json(result);
		emit();
		res.status(201).json(result.row);
	});
	router.patch("/swaps/:id", (req, res) => {
		const parsed = swapAction.safeParse(req.body);
		if (!parsed.success) return fail(res, 400, "إجراء التبديل غير صالح");
		const auth = req.auth!,
			{ action, revision } = parsed.data;
		const result = db.transaction(() => {
			const rows: RosterSwapRequest[] = JSON.parse(
				db.lockMeta(SWAPS_KEY, "[]") ?? "[]",
			);
			const index = rows.findIndex((r) => r.id === req.params.id),
				before = rows[index];
			if (!before || !access(auth, before))
				return { status: 404, error: "الطلب غير متاح" };
			const own = before.sourceUserId === auth.user.id,
				target = before.targetUserId === auth.user.id,
				manage = manager(auth, before) && !own && !target;
			if (!own && !target && !manage)
				return { status: 404, error: "الطلب غير متاح" };
			if (before.revision !== revision)
				return { status: 409, error: "تغير الطلب؛ حدّث القائمة" };
			if (
				(action === "ACCEPT" && target && before.status === "PENDING") ||
				(action === "APPROVE" && manage && before.status === "ACCEPTED")
			) {
				if (
					!before.sourceShift ||
					(before.targetEntryId && !before.targetShift)
				)
					return {
						status: 409,
						error:
							"الطلب لا يحتوي تفاصيل مناوبة مؤكدة؛ أعد إنشاءه قبل الموافقة",
					};
			}
			if (action === "ACCEPT" && target && before.status === "PENDING") {
				const sourceRow = db.getRow("roster", before.sourceEntryId);
				const targetRow = before.targetEntryId
					? db.getRow("roster", before.targetEntryId)
					: undefined;
				const source = sourceRow?.d as RosterEntry | undefined;
				const peer = targetRow?.d as RosterEntry | undefined;
				if (
					!source ||
					source.generatedFrom ||
					source.userId !== before.sourceUserId ||
					!sameScope(before, source) ||
					!futureShift(source) ||
					(before.sourceVersion !== undefined &&
						sourceRow?.v !== before.sourceVersion) ||
					!matches(before, user(before.sourceUserId)) ||
					!matches(before, user(before.targetUserId)) ||
					(before.targetEntryId &&
						(!peer ||
							peer.generatedFrom ||
							peer.userId !== before.targetUserId ||
							!sameScope(before, peer) ||
							!futureShift(peer) ||
							(before.targetVersion !== undefined &&
								targetRow?.v !== before.targetVersion)))
				)
					return {
						status: 409,
						error: "بدأت إحدى المناوبات أو تغيرت؛ أعد الطلب",
					};
			}
			let status: RosterSwapRequest["status"];
			if (
				before.status === "PENDING" &&
				target &&
				["ACCEPT", "DECLINE"].includes(action)
			)
				status = action === "ACCEPT" ? "ACCEPTED" : "DECLINED";
			else if (
				["PENDING", "ACCEPTED"].includes(before.status) &&
				own &&
				action === "WITHDRAW"
			)
				status = "WITHDRAWN";
			else if (
				manage &&
				["PENDING", "ACCEPTED"].includes(before.status) &&
				action === "REJECT"
			)
				status = "REJECTED";
			else if (manage && before.status === "ACCEPTED" && action === "APPROVE") {
				db.lockMeta(
					policyKey(before),
					JSON.stringify(DEFAULT_ROSTER_CENTER_POLICY),
				);
				const sourceRow = db.getRow("roster", before.sourceEntryId);
				const source = sourceRow?.d as RosterEntry | undefined;
				const targetRow = before.targetEntryId
					? db.getRow("roster", before.targetEntryId)
					: undefined;
				const peer = targetRow?.d as RosterEntry | undefined;
				const candidate = user(before.targetUserId),
					requester = user(before.sourceUserId);
				if (
					!source ||
					source.generatedFrom ||
					source.userId !== before.sourceUserId ||
					!sameScope(before, source) ||
					source.date !== before.date ||
					!futureShift(source) ||
					(before.sourceVersion !== undefined &&
						sourceRow?.v !== before.sourceVersion) ||
					!matches(before, candidate) ||
					!matches(before, requester) ||
					(before.targetEntryId &&
						(!peer ||
							peer.generatedFrom ||
							peer.userId !== before.targetUserId ||
							!sameScope(before, peer) ||
							peer.date !== before.targetDate ||
							!futureShift(peer) ||
							(before.targetVersion !== undefined &&
								targetRow?.v !== before.targetVersion)))
				)
					return { status: 409, error: "تغيرت إحدى المناوبات أو نطاق الموظف" };
				const original = [source, ...(peer ? [peer] : [])];
				const replace = (entry: RosterEntry, employee: User) => {
					const replacement = {
						...entry,
						userId: employee.id,
						userName: employee.fullName,
						createdBy: auth.user.id,
						isLead: false,
					};
					replacement.id = rosterEntryId(replacement);
					return replacement;
				};
				const replacements = [
					replace(source, candidate!),
					...(peer ? [replace(peer, requester!)] : []),
				];
				const excluded = original.map((e) => e.id);
				const dates = original.map((e) => e.date).sort();
				const issues = conflicts(
					{ ...before, from: dates[0], to: dates[dates.length - 1] },
					replacements,
					excluded,
				);
				if (
					issues.length ||
					new Set(replacements.map((e) => e.id)).size !== replacements.length ||
					replacements.some(
						(e) => !excluded.includes(e.id) && db.getRow("roster", e.id, true),
					)
				)
					return {
						status: 409,
						error: "أحد الموظفين غير متاح للمناوبة",
						conflicts: issues,
					};
				const spanFrom = addDaysIso(dates[0], -1),
					spanTo = addDaysIso(dates[dates.length - 1], 1);
				const raw = db.listCollection("roster").map((r) => r.d as RosterEntry);
				const plans = db
					.listCollection("rosterPlans")
					.map((r) => r.d as RosterPlanRecord);
				const staff = people(),
					departments = departmentsOf(settings());
				const affected = new Set([before.sourceUserId, before.targetUserId]);
				const generated = (entries: RosterEntry[]) =>
					projectRoster(entries, plans, staff, spanFrom, spanTo, departments)
						.filter((e) => e.generatedFrom && affected.has(e.userId))
						.map((e) => e.id)
						.sort();
				const current = generated(raw);
				const projected = generated([
					...raw.filter((e) => !excluded.includes(e.id)),
					...replacements,
				]);
				if (JSON.stringify(current) !== JSON.stringify(projected))
					return {
						status: 409,
						error:
							"سيؤثر التبديل في خطة دوام متكررة قائمة؛ راجع الخطة قبل التبديل",
					};
				for (const entry of original)
					db.deleteRow("roster", entry.id, auth.user.id);
				for (const entry of replacements)
					db.writeRow(
						"roster",
						entry.id,
						entry,
						db.positionBounds("roster").min - 1,
						auth.user.id,
					);
				status = "APPROVED";
			} else return { status: 403, error: "الإجراء غير مسموح في هذه الحالة" };
			const next = {
				...before,
				status,
				revision: revision + 1,
				decidedAt: new Date().toISOString(),
				decidedBy: auth.user.fullName,
			};
			rows[index] = next;
			db.setMeta(SWAPS_KEY, JSON.stringify(rows));
			for (const uid of [before.sourceUserId, before.targetUserId])
				alert(
					uid,
					"تحديث طلب تبديل مناوبة",
					"تم تحديث الطلب؛ راجع جدول الدوام",
				);
			if (status === "ACCEPTED") {
				for (const colleague of people()) {
					if (
						!active(colleague) ||
						colleague.id === before.sourceUserId ||
						colleague.id === before.targetUserId
					)
						continue;
					if (
						manager(
							buildAuthContext(db, colleague, "roster-center-notify"),
							before,
						)
					)
						alert(
							colleague.id,
							"طلب تبديل بانتظار الاعتماد",
							"وافق الموظفان على طلب تبديل مناوبة " +
								before.date +
								"؛ راجع مركز الدوام",
							"/roster",
						);
				}
			}
			recordAuditEntry(
				db,
				auth.user,
				"ROSTER_SWAP_" + action,
				"ROSTER",
				before.id,
				"INFO",
				"تغيير حالة طلب تبديل مناوبة",
				req.ip,
			);
			return { status: 200, row: next };
		});
		if (result.status !== 200) return res.status(result.status).json(result);
		emit();
		res.json(result.row);
	});
	return router;
}
