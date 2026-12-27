import { assignedWorkOnly } from "../shared/assignedWork";
import { isWorkspaceRecord, MAX_WORKSPACE_RECORDS, workspaceRecordKinds } from "../shared/workspaceRecords";
import { isExtendedLauncherSource, LAUNCHER_CATALOG_SOURCES, TASK_LAUNCHER_QUERY_LENGTH, type TaskLauncherHit } from "../shared/taskLauncherSearch";
import { Router, type RequestHandler } from "express";
import { isOperationalTaskDateRange } from "../shared/operationalTaskMetrics";
import { requireAuth, type AuthContext } from "./auth";
import { requireModule } from "./moduleAccess";
import { isValidCollectionPageCursor, type SyncService } from "./sync";
import {
	PAGED_BOOTSTRAP_COLLECTIONS,
	isCollectionName,
} from "../shared/collections";

import { releaseTaskLauncherSearch, type LauncherSnapshot, type LauncherStamp } from "./taskLauncherReadFence";

type TaskLauncherInput = Readonly<{ userId: string; dbId: string; sessionId: string; query: string }>;
export type TaskLauncherTestReader = (input: TaskLauncherInput & Readonly<{
	signal: AbortSignal;
	deadlineAt: number;
}>) => Promise<void | { first: LauncherSnapshot; second: LauncherSnapshot }>;
export type TaskLauncherTestAuthority = (input: TaskLauncherInput) => LauncherStamp | undefined;
export type NativeTaskLauncherTestReader = (input: TaskLauncherInput & Readonly<{
	stationId: string;
	departmentScoped?: boolean;
	signal: AbortSignal;
	deadlineAt: number;
}>) => Promise<TaskLauncherHit[] | undefined>;
type IndexedTaskLauncherReader = {
  appliesTo(auth: AuthContext): boolean;
  departmentAppliesTo(auth: AuthContext): boolean;
  verifiedDatabaseId(auth: AuthContext): string | undefined;
  search: NativeTaskLauncherTestReader;
};
export const TASK_LAUNCHER_BUDGET_MS = 1200;

/** Read-only bootstrap/page routes share the canonical sync visibility and field redaction. */
export function dataReadRouter(
	databaseId: string | (() => string),
	sync: Pick<SyncService, "bootstrap" | "prepareBootstrap" | "episodeSummaries" | "collectionPage" | "collectionReferences" | "collectionContext" | "operationalSummary" | "operationalTaskSummary" | "workloadSummary" | "personalWorkspace" | "searchTaskLauncher" | "searchLauncherSource">,
	error: (status: number, message: string) => Error,
	refreshAuthentication?: RequestHandler,
	checkPasswordChange?: RequestHandler,
	taskLauncherTestReader?: TaskLauncherTestReader,
	taskLauncherTestAuthority?: TaskLauncherTestAuthority,
	nativeTestReader?: NativeTaskLauncherTestReader,
	indexedReader?: IndexedTaskLauncherReader,
) {
	const router = Router();
	let testReaderOccupied = false;
	const preload: RequestHandler = async (req, res, next) => {
		res.locals.bootstrapStart = performance.now();
		const pending = refreshAuthentication && sync.prepareBootstrap();
		if (!pending) return next();
		await pending;
		if (res.destroyed) return;
		req.auth = undefined;
		// Session revocations do not necessarily change the newsroom revision.
		refreshAuthentication(req, res, error => {
			if (error) return next(error);
			requireAuth(req, res, () => {
				if (checkPasswordChange) checkPasswordChange(req, res, next);
				else next();
			});
		});
	};
	router.get("/", requireAuth, preload, (req, res) => {
		if (res.destroyed) return;
		res.setHeader("Cache-Control", "no-store");
		const prepared = performance.now();
		const snapshot = sync.bootstrap(req.auth!);
		// Keep these timings aggregate. A client can separate server work from
		// transport delay without logging the content, user or station.
		res.setHeader("Server-Timing", "preload;dur=" + (prepared - res.locals.bootstrapStart).toFixed(1)
			+ ", snapshot;dur=" + (performance.now() - prepared).toFixed(1));
		res.json({
			success: true,
			dbId: typeof databaseId === "function" ? databaseId() : databaseId,
			...snapshot,
		});
	});
	router.get("/personal-workspace", requireAuth, (req, res) => {
		res.setHeader("Cache-Control", "no-store");
		res.json(sync.personalWorkspace(req.auth!));
	});
  router.get('/operational-summary', requireAuth, requireModule('reports'), (req, res) => {
    const { days = '30', category = '', department = '' } = req.query;
    if (typeof days !== 'string' || !['', '7', '30', '90', '365'].includes(days) || typeof category !== 'string' || category.length > 160 || typeof department !== 'string' || department.length > 128) throw error(400, 'فلاتر التقرير غير صالحة');
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: sync.operationalSummary(req.auth!, { days, category, department }) });
  });
	router.get("/operational-task-summary", requireAuth, requireModule("reports"), (req, res) => {
		res.setHeader("Cache-Control", "no-store");
		const { station, from, to, ...other } = req.query;
		if (Object.keys(other).length || typeof station !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(station) ||
			typeof from !== "string" || typeof to !== "string" || !isOperationalTaskDateRange(from, to)) {
			throw error(400, "حدد محطة وفترة صالحة لتقرير المهام");
		}
		const result = sync.operationalTaskSummary(req.auth!, { station, from, to });
		if (result.kind === "denied") throw error(403, "لا تملك صلاحية قراءة المهام");
		if (result.kind === "unavailable") throw error(404, "التقرير غير متاح لهذه المحطة");
		res.json({ success: true, data: result.data });
	});
	router.get("/workload-summary", requireAuth, requireModule("reports"), (req, res) => {
		const auth = req.auth!;
		if (!auth.can("workload.view") && !auth.can("workload.view_department") && !auth.can("workload.view_all"))
			throw error(403, "لا تملك صلاحية عرض تقرير الأعباء");
		res.setHeader("Cache-Control", "no-store");
		res.json({ success: true, complete: true, canExportWorkLog: auth.can("workLog.export"), items: sync.workloadSummary(auth) });
	});
	router.get("/episode-summaries", requireAuth, (req, res) => {
		res.setHeader("Cache-Control", "no-store");
		res.json({ success: true, data: sync.episodeSummaries(req.auth!) });
	});
	router.post("/task-launcher-search", requireAuth, async (req, res) => {
		res.setHeader("Cache-Control", "no-store");
		const auth = req.auth!;
		const scope = { userId: auth.user.id,
			dbId: indexedReader?.verifiedDatabaseId(auth) ?? (typeof databaseId === "function" ? databaseId() : databaseId) };
		if (req.body?.scope?.userId !== scope.userId || req.body?.scope?.dbId !== scope.dbId)
			throw error(409, "سياق البحث غير متاح");
		const query = typeof req.body?.query === "string" ? req.body.query.trim() : "";
		if (query.length < 2 || query.length > TASK_LAUNCHER_QUERY_LENGTH)
			throw error(400, "عبارة البحث غير صالحة");
		const assignedMode = auth.user.stationScopeIds == null && assignedWorkOnly(auth.can) && auth.can("tasks.view") &&
			auth.moduleAllowed?.("tasks") === true && auth.moduleHasStationLimits?.("tasks") === false &&
			(nativeTestReader || taskLauncherTestReader || indexedReader?.appliesTo(auth));
		const departmentScoped = auth.user.stationScopeIds == null && !nativeTestReader && !taskLauncherTestReader &&
			!assignedWorkOnly(auth.can) && indexedReader?.departmentAppliesTo(auth) === true;
		if (assignedMode || departmentScoped) {
			if (assignedMode && indexedReader) {
				res.locals.taskIndexSelected = true;
				res.setHeader("Server-Timing", "task-index");
			}
			const unavailable = () => {
				if (!req.aborted && !res.destroyed)
					res.status(503).json({ success: false, code: "TASK_LAUNCHER_SEARCH_UNAVAILABLE" });
			};
			const nativeReader = nativeTestReader ?? indexedReader?.search;
			const isolatedTest = !!(nativeTestReader || taskLauncherTestReader);
			if (isolatedTest && testReaderOccupied) return unavailable();
			const deadlineAt = res.locals.searchDeadline ?? performance.now() + TASK_LAUNCHER_BUDGET_MS;
			const input = { ...scope, sessionId: auth.sessionId, query };
			const controller = new AbortController();
			let timer: ReturnType<typeof setTimeout> | undefined;
			const disconnect = () => controller.abort();
			res.once("close", disconnect);
			try {
				if (nativeReader) {
					const stationId = auth.user.stationId;
					if (!stationId) return unavailable();
					if (isolatedTest) testReaderOccupied = true;
					const nativeWork = Promise.resolve().then(() =>
						nativeReader({ ...input, stationId, departmentScoped, signal: controller.signal, deadlineAt }));
					// Rejection means drain could not be certified; keep admission closed.
					const hits = await Promise.race([
						nativeWork.then(value => { if (isolatedTest) testReaderOccupied = false; return value; }),
						new Promise<undefined>(resolve => {
							timer = setTimeout(() => { controller.abort(); resolve(undefined); },
								Math.max(0, deadlineAt - performance.now()));
						}),
					]);
					if (hits === undefined || controller.signal.aborted || req.aborted || res.destroyed ||
						performance.now() >= deadlineAt) return unavailable();
					return res.json({ success: true, scope, query, hits });
				}
				const initial = taskLauncherTestAuthority?.(input);
				if (!initial) return unavailable();
				testReaderOccupied = true;
				const work = Promise.resolve().then(() =>
					taskLauncherTestReader!({ ...input, signal: controller.signal, deadlineAt }));
				// Don't release admission on response timeout. A stalled adapter still owns the slot.
				const drained = work.then(
					(value) => { testReaderOccupied = false; return value; },
					() => { testReaderOccupied = false; return undefined; },
				);
				const evidence = await Promise.race([
					drained,
					new Promise<undefined>((resolve) => {
						timer = setTimeout(() => { controller.abort(); resolve(undefined); },
							Math.max(0, deadlineAt - performance.now()));
					}),
				]);
				if (!evidence || controller.signal.aborted || req.aborted || res.destroyed ||
					performance.now() >= deadlineAt) return unavailable();
				const final = taskLauncherTestAuthority?.(input);
				if (!final || initial.revision !== final.revision || initial.expiresAtMs !== final.expiresAtMs)
					return unavailable();
				const release = releaseTaskLauncherSearch(initial, evidence.first, evidence.second, final,
					Date.now(), !controller.signal.aborted && !req.aborted && !res.destroyed && performance.now() < deadlineAt);
				if (release.kind !== "complete") return unavailable();
				res.json({ success: true, scope, query, hits: release.hits });
				return;
			} catch {
				return unavailable();
			} finally {
				if (timer) clearTimeout(timer);
				res.off("close", disconnect);
			}
		}
		const hits = sync.searchTaskLauncher(auth, query);
		if (!hits) throw error(403, "سياق البحث غير متاح");
		res.json({ success: true, scope, query, hits });
	});
	router.post("/launcher-catalog-search", requireAuth, (req, res) => {
		res.setHeader("Cache-Control", "no-store");
		const scope = { userId: req.auth!.user.id, dbId: typeof databaseId === "function" ? databaseId() : databaseId };
		if (req.body?.scope?.userId !== scope.userId || req.body?.scope?.dbId !== scope.dbId)
			throw error(409, "سياق البحث غير متاح");
		const query = typeof req.body?.query === "string" ? req.body.query.trim() : "";
		if (query.length < 2 || query.length > TASK_LAUNCHER_QUERY_LENGTH)
			throw error(400, "عبارة البحث غير صالحة");
		const sources = LAUNCHER_CATALOG_SOURCES.flatMap(collection => {
			const page = sync.collectionPage(req.auth!, collection, null, 100, query);
			return page ? [{ collection, rows: page.rows, hasMore: page.hasMore }] : [];
		});
		res.json({ success: true, scope, query, sources });
	});
	router.post("/launcher-source-search", requireAuth, (req, res) => {
		res.setHeader("Cache-Control", "no-store");
		const auth = req.auth!;
		const scope = { userId: auth.user.id, dbId: typeof databaseId === "function" ? databaseId() : databaseId };
		if (req.body?.scope?.userId !== scope.userId || req.body?.scope?.dbId !== scope.dbId)
			throw error(409, "سياق البحث غير متاح");
		const source: unknown = req.body?.source;
		const query = typeof req.body?.query === "string" ? req.body.query.trim() : "";
		if (!isExtendedLauncherSource(source) || query.length < 2 || query.length > TASK_LAUNCHER_QUERY_LENGTH)
			throw error(400, "المصدر أو عبارة البحث غير صالحة");
		const results = sync.searchLauncherSource(auth, source, query);
		if (!results) throw error(403, "سياق البحث غير متاح");
		res.json({ success: true, scope, source, query, ...results });
	});
	router.post("/references", requireAuth, (req, res) => {
		const collection = req.body?.collection;
		const ids = req.body?.ids;
		const titlesOnly = req.body?.projection === "workspace-titles";
		if (req.body?.projection !== undefined && !titlesOnly) throw error(400, "نوع المعاينة غير متاح");
		const scoped = titlesOnly || req.body?.scope !== undefined;
		const kind = scoped && Object.entries(workspaceRecordKinds).find(([, entry]) => entry.collection === collection)?.[0];
		if (!isCollectionName(collection) ||
			(!PAGED_BOOTSTRAP_COLLECTIONS.has(collection) && !(scoped && kind))) throw error(400, "المجموعة غير متاحة");
		if (!Array.isArray(ids) || ids.length > 200 || ids.some(id => typeof id !== "string" || id.length > 160)) throw error(400, "قائمة المراجع غير صالحة");
		res.setHeader("Cache-Control", "no-store");
		const auth = req.auth!;
		let scope: { userId: string; dbId: string } | undefined;
		if (scoped) {
			const expected = req.body.scope;
			scope = { userId: auth.user.id, dbId: typeof databaseId === "function" ? databaseId() : databaseId };
			const invalidFullRead = !titlesOnly && (ids.length !== 1 ||
				(collection !== "tasks" && (ids[0] === "." || ids[0] === "..")));
			if (!kind || invalidFullRead ||
				expected?.userId !== scope.userId || expected?.dbId !== scope.dbId) {
				// Identically reject stale actors/databases before performing the record lookup.
				throw error(409, "سياق المعاينة غير متاح");
			}
			if (titlesOnly && (!ids.length || ids.length > MAX_WORKSPACE_RECORDS || new Set(ids).size !== ids.length ||
				ids.some(id => !isWorkspaceRecord({ kind, id })))) throw error(400, "قائمة المراجع غير صالحة");
		}
		const rows = sync.collectionReferences(auth, collection, ids);
		if (!rows) throw error(403, "لا تملك صلاحية قراءة هذه المجموعة");
		if (titlesOnly) {
			const titles = rows.flatMap(row => {
				const title = collection === "programs" ? row.d?.name : row.d?.title;
				if (row.c !== collection || !ids.includes(row.id) || row.deleted || row.d?.id !== row.id || row.d.deletedAt ||
					typeof title !== "string" || !title.trim()) return [];
				return [{ id: row.id, title }];
			});
			res.json({ success: true, scope, titles });
			return;
		}
		res.json({ success: true, rows, ...(scope ? { scope } : {}) });
	});
		router.post("/context", requireAuth, (req, res) => {
		const collection = req.body?.collection;
		const id = req.body?.id;
		if ((collection !== "episodes" && collection !== "bulletins") || typeof id !== "string" || id.length > 160) throw error(400, "مرجع السياق غير صالح");
		const context = sync.collectionContext(req.auth!, collection, id);
		if (!context) throw error(404, "السياق غير متاح");
		res.setHeader("Cache-Control", "no-store");
		res.json({ success: true, ...context });
	});router.get("/collections/:collection", requireAuth, (req, res) => {
		const name = req.params.collection;
		if (!isCollectionName(name) || !PAGED_BOOTSTRAP_COLLECTIONS.has(name))
			throw error(404, "المجموعة غير متاحة");
		const rawCursor = req.query.cursor;
		const cursor =
			rawCursor === undefined
				? null
				: typeof rawCursor === "string"
					? rawCursor
					: "";
		const limit = req.query.limit === undefined ? 100 : Number(req.query.limit);
		const query =
			typeof req.query.query === "string" ? req.query.query.trim() : "";
		if (cursor !== null && !isValidCollectionPageCursor(cursor))
			throw error(400, "مؤشر الصفحة غير صالح");
		if (!Number.isInteger(limit) || limit < 1 || limit > 200)
			throw error(400, "حجم الصفحة غير صالح");
		if (query.length > 120) throw error(400, "عبارة البحث طويلة جداً");
		const page = sync.collectionPage(req.auth!, name, cursor, limit, query);
		if (!page) throw error(403, "لا تملك صلاحية قراءة هذه المجموعة");
		res.setHeader("Cache-Control", "no-store");
		res.json({ success: true, ...page });
	});
	return router;
}
