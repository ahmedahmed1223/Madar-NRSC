import { createHash } from "node:crypto";
import express, { type Express } from "express";
import { csrfGuard, passwordChangeGuard, requireAuth, sessionMiddleware } from "../../src/server/auth";
import type { AppConfig } from "../../src/server/config";
import type { NewsroomDatabase } from "../../src/server/db";
import { assignedTaskSearchIndexName, searchAssignedTasksCandidate } from "../../src/server/postgres/assignedTaskSearchCandidate";
import type { AsyncReadSession, PostgresReadPool } from "../../src/server/postgres/readPool";
import { TASK_LAUNCHER_QUERY_LENGTH } from "../../src/shared/taskLauncherSearch";

const path = "/api/v1/data/task-launcher-search";
const definition = "6575d7110d5ae906f150bf02adafa59f7696733ff60de24961089a18d5bbe6d0";
const deadlineMs = 1200;
const cellLimit = 4096;
const transferLimit = 192 * 1024;
const responseLimit = 48 * 1024;
type Branch = "indexed" | "fallback" | "busy" | "unavailable";
type Observation = { branch: Branch; rows: number; bytes: number; elapsedMs: number };
class UnknownFixtureIndex extends Error {}

/** Test-only wrapper; the production app never imports it. Fallback uses the unmodified canonical router. */
export function g03HttpRehearsal(
	canonical: Express,
	db: NewsroomDatabase,
	config: AppConfig,
	pool: Pick<PostgresReadPool, "read">,
	input: { directory: string; onResult: (sample: Observation) => void; beforeRead?: () => Promise<void> },
) {
	const schema = db.postgresSchema;
	if (!schema || !/^madar_test_[a-f0-9]{12}$/.test(schema)) throw new Error("A disposable app schema is required");
	const app = express();
	let occupied = false;
	app.post(path, express.json({ limit: "4kb" }), csrfGuard, sessionMiddleware(db, config), passwordChangeGuard(db), requireAuth,
		async (req, res, next) => {
			const started = performance.now();
			const auth = req.auth!;
			const scope = { userId: auth.user.id, dbId: db.dbId };
			const query = typeof req.body?.query === "string" ? req.body.query.trim() : "";
			const generation = db.generation;
			const current = () => generation === db.generation && scope.dbId === db.dbId;
			let rows = 0, bytes = 0;
			const record = (branch: Branch) => input.onResult({ branch, rows, bytes, elapsedMs: performance.now() - started });
			if (req.body?.scope?.userId !== scope.userId || req.body?.scope?.dbId !== scope.dbId ||
					query.length < 2 || query.length > TASK_LAUNCHER_QUERY_LENGTH) return next();
			res.setHeader("Cache-Control", "no-store");
			const unavailable = (branch: "busy" | "unavailable") => {
				record(branch);
				return res.status(503).json({ success: false, code: "REHEARSAL_SEARCH_UNAVAILABLE" });
			};
			if (occupied) return unavailable("busy");
			occupied = true;
			const checkedPool: Pick<PostgresReadPool,"read"> = {
				async read<T>(read: (session: AsyncReadSession) => Promise<T>, budget?: number) {
					await input.beforeRead?.();
					const remaining = deadlineMs - (performance.now() - started);
					if (remaining <= 0) throw new Error("Rehearsal deadline elapsed");
					return pool.read(async (session) => {
						const [identity] = await session.all<{ schema: string; version: number; dir: string; db: string; role: string; port: number;
							host: string; id: string; index_def: string | null }>(
							`SELECT current_schema() AS schema, current_setting('server_version_num')::int AS version,
							current_setting('data_directory') AS dir, current_database() AS db, CURRENT_USER AS role,
							inet_server_addr()::text AS host, inet_server_port() AS port,
							(SELECT value FROM meta WHERE key='db_id') AS id,
							(SELECT pg_get_indexdef(i.indexrelid) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
							 WHERE i.indrelid='entities'::regclass AND c.relname=? AND i.indisready AND i.indisvalid AND i.indislive) AS index_def`,
							assignedTaskSearchIndexName,
						);
						if (!identity || identity.schema !== schema || identity.id !== scope.dbId || identity.dir !== input.directory ||
								identity.db !== "postgres" || identity.role !== "agent" || identity.port !== 56549 || identity.host !== "127.0.0.1/32" ||
								identity.version < 190000 || identity.version >= 200000) throw new Error("Rehearsal datasource mismatch");
						const hash = identity.index_def && createHash("sha256").update(identity.index_def.replaceAll(schema + ".", "")).digest("hex");
						if (hash !== definition) throw new UnknownFixtureIndex();
						return read({
							checkpoint: session.checkpoint,
							async all<V>(sql: string, ...params: unknown[]) {
								if (!sql.includes(" AS task")) return session.all<V>(sql, ...params);
								// Do not transfer an oversized task value to the application even with a small SQL row limit.
								const page = await session.all<{ id: string; position: number; task: string | null }>(
									`SELECT id,position,CASE WHEN octet_length(task) <= ${cellLimit} THEN task END AS task FROM (${sql}) AS page ORDER BY position,id`,
									...params,
								);
								rows += page.length;
								bytes += page.reduce((n, row) => n + Buffer.byteLength(JSON.stringify(row)), 0);
								if (page.some(row=>row.task === null) || bytes > transferLimit) throw new Error("Rehearsal transfer budget");
								return page as V[];
							},
						});
					}, Math.min(remaining, budget ?? remaining));
				},
			};
			let timer: NodeJS.Timeout | undefined;
			const pending = searchAssignedTasksCandidate(checkedPool, {
				userId: scope.userId, sessionId: auth.sessionId, databaseId: scope.dbId, isCurrentGeneration: current,
			}, query).finally(() => { occupied = false; });
			try {
				const result = await Promise.race([pending, new Promise<never>((_, reject) => {
					timer = setTimeout(() => reject(new Error("Rehearsal deadline elapsed")), deadlineMs);
				})]);
				if (!current()) return unavailable("unavailable");
				if (result.kind === "unsupported") { record("fallback"); return next(); }
				if (result.kind !== "complete") return unavailable("unavailable");
				const body = JSON.stringify({ success: true, scope, query, hits: result.hits });
				if (Buffer.byteLength(body) > responseLimit) return unavailable("unavailable");
				record("indexed");
				return res.type("application/json").send(body);
			} catch (error) {
				if (error instanceof UnknownFixtureIndex && current()) { record("fallback"); return next(); }
				return unavailable("unavailable");
			} finally { if (timer) clearTimeout(timer); }
		});
	app.use(canonical);
	return app;
}
