import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";
import { expect, it, vi } from "vitest";
import { createApp } from "../../src/server/app";
import {
	assignedTaskShadowTokenMatches,
	boundedAssignedTaskShadowSession,
	createAssignedTaskShadowPilot,
	parseAssignedTaskShadowLease,
} from "../../src/server/assignedTaskShadowPilot";
import type { AuthContext } from "../../src/server/auth";
import { loadConfig } from "../../src/server/config";
import { logger } from "../../src/server/logger";
import {
	assignedTaskSearchCandidateDDL,
	assignedTaskSearchIndexName,
	assignedTaskSearchReplacementIndexName,
	planUsesPrimaryAssignedTaskIndex,
} from "../../src/server/postgres/assignedTaskSearchCandidate";
import type { AsyncReadSession } from "../../src/server/postgres/readPool";
import type { LauncherStamp } from "../../src/server/taskLauncherReadFence";
import type { TaskLauncherHit } from "../../src/shared/taskLauncherSearch";
import { createTestServer, loginAgent } from "../helpers";

const expiry = () => new Date(Date.now() + 25 * 60_000).toISOString();
const leaseInput = () => ({
	userId: "pilot-fixture",
	dbId: "db-fixture",
	stationId: "gaza",
	expiresAt: expiry(),
	token: "a".repeat(64),
});
const input = () => {
	const auth = {
		user: { id: "pilot-fixture", stationId: "gaza", isActive: true },
		sessionId: "session-fixture",
		can: (permission: string) =>
			["work.assigned_only", "tasks.view"].includes(permission),
		moduleAllowed: () => true,
		moduleHasStationLimits: () => false,
		roles: [],
		permissions: [],
	} as unknown as AuthContext;
	return {
		auth,
		scope: { userId: auth.user.id, dbId: "db-fixture" },
		query: "private search words",
	};
};
const hit: TaskLauncherHit = {
	id: "task-fixture",
	title: "Private canonical title",
	status: "TODO",
	assignee: "Private assignee",
};
const stamp = (): LauncherStamp => ({
	schema: "madar_test_fixture",
	generation: 1,
	revision: "7",
	userId: "pilot-fixture",
	databaseId: "db-fixture",
	stationId: "gaza",
	sessionId: "session-fixture",
	expiresAtMs: Date.now() + 60_000,
	active: true,
	credentialPresent: true,
	mustChangePassword: false,
});
class ResponseEvents extends EventEmitter {
	writableFinished = false;
	finish() {
		this.writableFinished = true;
		this.emit("finish");
	}
}
function fixture(expiresAt = expiry()) {
	const lease = parseAssignedTaskShadowLease(
		JSON.stringify({ ...leaseInput(), expiresAt }),
	)!;
	let allowed = true;
	let version = {
		schema: "madar_test_fixture",
		generation: 1,
		revision: "7",
		dbId: "db-fixture",
	};
	const proof = stamp();
	const counters = vi.fn();
	const read = vi.fn(async () => ({
		kind: "complete" as const,
		hits: [hit],
		stamp: proof,
	}));
	const fresh = vi.fn(async () => proof);
	const capture = vi.fn(() => ({ ...version }));
	const pilot = createAssignedTaskShadowPilot(lease, {
		enabled: () => allowed,
		generation: () => version.generation,
		read,
		fresh,
		report: counters,
	});
	const run = (
		args = input(),
		canonical = () => [hit],
		res = new ResponseEvents(),
	) => ({
		hits: pilot.observe(
			args.auth,
			args.scope,
			args.query,
			(witness) => {
				if (witness) witness(capture());
				return canonical();
			},
			res,
		),
		res,
	});
	return {
		pilot,
		run,
		counters,
		read,
		fresh,
		capture,
		proof,
		kill: () => {
			allowed = false;
		},
		changeVersion: () => {
			version = { ...version, generation: 2 };
		},
	};
}

it("keeps a separate production shadow lease disabled by default and rejects partial or unbounded configuration", () => {
	const env = {
		NODE_ENV: "production",
		DATABASE_ENGINE: "postgresql",
		POSTGRES_URL: "postgres://fixture@127.0.0.1/fixture",
		SESSION_SECRET: "task-search-config-fixture-do-not-use",
	};
	expect(loadConfig(env).assignedTaskSearchShadowPilot).toBeUndefined();
	expect(
		loadConfig({ ...env, EXPERIMENTAL_ASSIGNED_TASK_SEARCH: "true" })
			.experimentalAssignedTaskSearch,
	).toBe(false);
	const raw = JSON.stringify(leaseInput());
	expect(
		JSON.stringify(
			loadConfig({ ...env, ASSIGNED_TASK_SEARCH_SHADOW_PILOT: raw }),
		),
	).not.toContain(leaseInput().token);
	expect(
		loadConfig({ ...env, ASSIGNED_TASK_SEARCH_SHADOW_PILOT: raw })
			.assignedTaskSearchShadowPilot,
	).toMatchObject({ userId: "pilot-fixture" });
	for (const bad of [
		undefined,
		"",
		"bad",
		"{}",
		JSON.stringify({ ...leaseInput(), token: "" }),
		JSON.stringify({
			...leaseInput(),
			expiresAt: new Date(Date.now() + 31 * 60_000).toISOString(),
		}),
		JSON.stringify({
			...leaseInput(),
			expiresAt: new Date(Date.now() - 1000).toISOString(),
		}),
		JSON.stringify({ ...leaseInput(), userId: "a,b" }),
	])
		expect(parseAssignedTaskShadowLease(bad)).toBeUndefined();
});

it("only observes the exact allowed assigned-only actor and database after canonical response finishes", async () => {
	const f = fixture();
	for (const args of [
		{ ...input(), scope: { userId: "foreign", dbId: "db-fixture" } },
		{ ...input(), scope: { userId: "pilot-fixture", dbId: "foreign" } },
		{
			...input(),
			auth: {
				...input().auth,
				user: { ...input().auth.user, stationId: "foreign" },
			},
		},
		{ ...input(), auth: { ...input().auth, can: () => false } },
		{
			...input(),
			auth: { ...input().auth, moduleHasStationLimits: () => true },
		},
		{
			...input(),
			auth: {
				...input().auth,
				user: { ...input().auth.user, managedStationIds: ["gaza"] },
			},
		},
	]) {
		const { hits, res } = f.run(args);
		expect(hits).toEqual([hit]);
		res.finish();
	}
	expect(f.capture).not.toHaveBeenCalled();
	expect(f.read).not.toHaveBeenCalled();
	const accepted = f.run();
	expect(accepted.hits).toEqual([hit]);
	expect(f.read).not.toHaveBeenCalled();
	accepted.res.finish();
	await vi.waitFor(() =>
		expect(f.counters).toHaveBeenLastCalledWith(
			expect.objectContaining({ matched: 1, attempts: 1, stopped: false }),
		),
	);
	expect(JSON.stringify(f.counters.mock.calls)).not.toMatch(
		/private|pilot-fixture|db-fixture|task-fixture|session-fixture/i,
	);
});

it("returns canonical hits on mismatch and latches shadow off; a changed generation is inconclusive instead", async () => {
	const f = fixture();
	f.read.mockResolvedValueOnce({
		kind: "complete",
		hits: [{ ...hit, title: "Different indexed title" }],
		stamp: f.proof,
	});
	const { hits, res } = f.run();
	expect(hits).toEqual([hit]);
	res.finish();
	await vi.waitFor(() =>
		expect(f.counters).toHaveBeenLastCalledWith(
			expect.objectContaining({ mismatch: 1, stopped: true }),
		),
	);
	f.run().res.finish();
	expect(f.read).toHaveBeenCalledTimes(1);
	const changed = fixture();
	const result = changed.run(input(), () => {
		changed.changeVersion();
		return [hit];
	});
	result.res.finish();
	expect(result.hits).toEqual([hit]);
	expect(changed.read).not.toHaveBeenCalled();
	expect(changed.counters).toHaveBeenLastCalledWith(
		expect.objectContaining({ inconclusive: 1, stopped: true }),
	);
});

it("has no pending queue, and kill/abort prevents further reads while preserving canonical results", async () => {
	const f = fixture();
	let release!: () => void;
	const hold = new Promise<void>((resolve) => {
		release = resolve;
	});
	f.read.mockImplementationOnce(async () => {
		await hold;
		return { kind: "complete", stamp: f.proof, hits: [hit] };
	});
	f.run().res.finish();
	await vi.waitFor(() => expect(f.read).toHaveBeenCalledTimes(1));
	const blocked = f.run();
	expect(blocked.hits).toEqual([hit]);
	blocked.res.finish();
	expect(f.read).toHaveBeenCalledTimes(1);
	f.kill();
	release();
	await vi.waitFor(() =>
		expect(f.counters).toHaveBeenLastCalledWith(
			expect.objectContaining({ busy: 1, stopped: true }),
		),
	);
	expect(f.fresh).not.toHaveBeenCalled();
	f.run().res.finish();
	expect(f.read).toHaveBeenCalledTimes(1);
	const closed = fixture();
	closed.run().res.emit("close");
	expect(closed.read).not.toHaveBeenCalled();
	expect(closed.counters).toHaveBeenLastCalledWith(
		expect.objectContaining({ stopped: true }),
	);
});

it("skips a denied canonical search and never retries an unavailable proof", async () => {
	const denied = fixture();
	const result = denied.run(input(), () => null as never);
	expect(result.hits).toBeNull();
	result.res.finish();
	expect(denied.read).not.toHaveBeenCalled();
	const unavailable = fixture();
	unavailable.read.mockResolvedValueOnce({ kind: "unavailable" } as never);
	unavailable.run().res.finish();
	await vi.waitFor(() =>
		expect(unavailable.counters).toHaveBeenLastCalledWith(
			expect.objectContaining({ unavailable: 1, stopped: true }),
		),
	);
	unavailable.run().res.finish();
	expect(unavailable.read).toHaveBeenCalledTimes(1);
});

it("expires the short lease during an outstanding read and never reuses its slot before certified drain", async () => {
	const f = fixture(new Date(Date.now() + 250).toISOString());
	let release!: () => void;
	const wait = new Promise<void>((resolve) => {
		release = resolve;
	});
	f.read.mockImplementationOnce(async () => {
		await wait;
		return { kind: "complete", hits: [hit], stamp: f.proof };
	});
	f.run().res.finish();
	await vi.waitFor(() => expect(f.read).toHaveBeenCalledTimes(1));
	await vi.waitFor(() =>
		expect(f.counters).toHaveBeenLastCalledWith(
			expect.objectContaining({ stopped: true, draining: true }),
		),
	);
	expect(f.run().hits).toEqual([hit]);
	expect(f.read).toHaveBeenCalledTimes(1);
	release();
	await vi.waitFor(() =>
		expect(f.counters).toHaveBeenLastCalledWith(
			expect.objectContaining({ stopped: true, draining: false, matched: 0 }),
		),
	);
	expect(f.fresh).not.toHaveBeenCalled();
});

it("does not compare stale final authority and retires an uncertified physical drain", async () => {
	const f = fixture();
	f.fresh.mockResolvedValueOnce({ ...f.proof, revision: "8" });
	f.run().res.finish();
	await vi.waitFor(() =>
		expect(f.counters).toHaveBeenLastCalledWith(
			expect.objectContaining({
				stopped: true,
				inconclusive: 1,
				matched: 0,
				mismatch: 0,
			}),
		),
	);
	const rejected = fixture();
	rejected.read.mockRejectedValueOnce(new Error("private fixture error"));
	rejected.run().res.finish();
	await vi.waitFor(() =>
		expect(rejected.counters).toHaveBeenLastCalledWith(
			expect.objectContaining({
				stopped: true,
				draining: true,
				unavailable: 1,
			}),
		),
	);
	expect(rejected.run().hits).toEqual([hit]);
	expect(rejected.read).toHaveBeenCalledTimes(1);
	expect(JSON.stringify(rejected.counters.mock.calls)).not.toContain(
		"private fixture error",
	);
});

it("requires the exact server-owned lease token and loses permission immediately when the file is removed", () => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "shadow-lease-"));
	const lease = parseAssignedTaskShadowLease(JSON.stringify(leaseInput()))!;
	const token = path.join(directory, "assigned-task-shadow-pilot.enabled");
	const nonce = "b".repeat(64);
	const nextNonce = "c".repeat(64);
	try {
		expect(assignedTaskShadowTokenMatches(directory, lease, nonce)).toBe(false);
		fs.writeFileSync(token, "b".repeat(64));
		expect(assignedTaskShadowTokenMatches(directory, lease, nonce)).toBe(false);
		fs.writeFileSync(token, lease.token + "\n");
		expect(assignedTaskShadowTokenMatches(directory, lease, nonce)).toBe(false);
		fs.writeFileSync(token, nonce + ":" + lease.token + "\n");
		expect(assignedTaskShadowTokenMatches(directory, lease, nonce)).toBe(true);
		expect(assignedTaskShadowTokenMatches(directory, lease, nextNonce)).toBe(
			false,
		);
		fs.writeFileSync(token, nonce + ":" + lease.token + " ".repeat(100));
		expect(assignedTaskShadowTokenMatches(directory, lease, nonce)).toBe(false);
		fs.unlinkSync(token);
		expect(assignedTaskShadowTokenMatches(directory, lease, nonce)).toBe(false);
	} finally {
		fs.rmSync(directory, { recursive: true, force: true });
	}
});

it("requires the primary seek plan, rejecting replacement, sequential and malformed evidence", () => {
	const index = {
		"Node Type": "Index Scan",
		"Relation Name": "entities",
		"Index Name": assignedTaskSearchIndexName,
	};
	const plan = [{ Plan: { "Node Type": "Subquery Scan", Plans: [index] } }];
	expect(planUsesPrimaryAssignedTaskIndex(JSON.stringify(plan))).toBe(true);
	expect(planUsesPrimaryAssignedTaskIndex(plan)).toBe(true);
	for (const rejected of [
		undefined,
		"invalid",
		[
			{
				Plan: {
					...index,
					"Index Name": assignedTaskSearchReplacementIndexName,
				},
			},
		],
		[{ Plan: { ...index, "Node Type": "Seq Scan" } }],
		[
			{
				Plan: {
					"Node Type": "Nested Loop",
					Plans: [
						index,
						{ "Node Type": "Seq Scan", "Relation Name": "entities" },
					],
				},
			},
		],
	]) {
		expect(planUsesPrimaryAssignedTaskIndex(rejected)).toBe(false);
	}
});

it.skipIf(process.env.TEST_DATABASE_ENGINE !== "postgresql")(
	"actual PG route remains canonical, refuses missing or wrong primary, verifies an existing native seek only for the bound account",
	async () => {
		const fixture = await createTestServer();
		const { db, config } = fixture;
		const sql = new Client({ connectionString: process.env.POSTGRES_TEST_URL });
		const report = vi.spyOn(logger, "info");
		const shadowReports = () =>
			report.mock.calls
				.filter(([name]) => name === "assigned-task-shadow-pilot")
				.map(([, fields]) => fields);
		const headers = { "X-NRCS-Client": "web" };
		const endpoint = "/api/v1/data/task-launcher-search";
		try {
			await sql.connect();
			const schema = db.postgresSchema!;
			expect(schema).toMatch(/^madar_test_[a-f0-9]{12}$/);
			await sql.query(`SET search_path TO "${schema}"`);
			const major = (
				await sql.query(
					"SELECT current_setting('server_version_num')::int / 10000 AS major",
				)
			).rows[0].major;
			const reporter = db
				.listCollection("users")
				.find((row) => row.d.email === "reporter@akhbar.tv")!;
			const settings = db.getRow("settings", "singleton")!;
			db.writeRow(
				"settings",
				settings.id,
				{
					...settings.d,
					stations: [{ id: "gaza", name: "غزة", linkedIds: [] }],
					stationGroups: [],
					moduleAccess: {},
				},
				settings.p,
				null,
			);
			db.writeRow(
				"users",
				reporter.id,
				{
					...reporter.d,
					stationId: "gaza",
					managedGroupIds: [],
					managedStationIds: [],
					customPermissions: [
						"work.assigned_only",
						"tasks.view",
						"!tasks.create_assign",
						"!cards.manage",
					],
				},
				reporter.p,
				null,
			);
			const scope = { userId: reporter.id, dbId: db.dbId };
			const extraMetadata = vi.spyOn(db, "syncResponseMetadata");
			const canonicalReads = vi.spyOn(db, "listTaskLauncherCandidates");
			const lease = parseAssignedTaskShadowLease(
				JSON.stringify({ ...leaseInput(), ...scope }),
			)!;
			const task = {
				id: "pilot-native-fixture",
				title: "عنوان تجريب الظل الفريد",
				assigneeId: reporter.id,
				assigneeName: reporter.d.fullName,
				stationId: "gaza",
				status: "TODO",
			};
			db.writeRow("tasks", task.id, task, 0, null);
			const baseline = await loginAgent(fixture.app, reporter.d.email);
			const body = { query: task.title, scope };
			const expected = (
				await baseline.post(endpoint).set(headers).send(body).expect(200)
			).body;
			expect(expected.hits).toMatchObject([{ id: task.id }]);
			expect(canonicalReads.mock.calls).toEqual([[reporter.id]]);
			expect(extraMetadata).not.toHaveBeenCalled();
			canonicalReads.mockClear();
			const arm = () => {
				const app = createApp(db, {
					...config,
					assignedTaskSearchShadowPilot: lease,
				}).app;
				const boot = report.mock.calls
					.filter(([name]) => name === "assigned-task-shadow-pilot-boot")
					.at(-1)?.[1];
				expect(boot).toEqual({
					nonce: expect.stringMatching(/^[a-f0-9]{64}$/),
				});
				fs.writeFileSync(
					path.join(db.dataDir, "assigned-task-shadow-pilot.enabled"),
					`${boot!.nonce}:${lease.token}`,
				);
				return app;
			};
			const open = async () => loginAgent(arm(), reporter.d.email);
			const missing = await open();
			expect(
				(await missing.post(endpoint).set(headers).send(body).expect(200)).body,
			).toEqual(expected);
			expect(canonicalReads.mock.calls).toEqual([
				[reporter.id, expect.any(Function)],
			]);
			expect(extraMetadata).not.toHaveBeenCalled();
			canonicalReads.mockClear();
			await vi.waitFor(() =>
				expect(shadowReports().at(-1)).toMatchObject({
					unavailable: 1,
					stopped: true,
					draining: false,
				}),
			);
			expect(
				(
					await sql.query(
						"SELECT to_regclass('idx_g03_assigned_task_seek') AS found",
					)
				).rows[0].found,
			).toBeNull();
			await sql.query(
				`CREATE INDEX ${assignedTaskSearchIndexName} ON entities(id)`,
			);
			await sql.query(
				assignedTaskSearchCandidateDDL(
					false,
					assignedTaskSearchReplacementIndexName,
				),
			);
			const wrong = await open();
			expect(
				(await wrong.post(endpoint).set(headers).send(body).expect(200)).body,
			).toEqual(expected);
			await vi.waitFor(() => expect(shadowReports()).toHaveLength(2));
			expect(shadowReports().at(-1)).toMatchObject({
				unavailable: 1,
				stopped: true,
				matched: 0,
			});
			await sql.query(
				`DROP INDEX ${assignedTaskSearchIndexName}; DROP INDEX ${assignedTaskSearchReplacementIndexName}`,
			);
			if (major !== 19) return;
			// Only this isolated DB gets a fabricated large foreign candidate population; no load or DDL in production.
			await sql.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
      SELECT 'tasks','pilot-foreign-'||g,jsonb_build_object('id','pilot-foreign-'||g,'assigneeId','different-fixture','title','unrelated')::text,g,10000+g,0,'fixture','fixture' FROM generate_series(1,30000) g`);
			await sql.query(assignedTaskSearchCandidateDDL(false));
			await sql.query("ANALYZE entities");
			const app = arm();

			const valid = await loginAgent(app, reporter.d.email);
			const ordinary = await loginAgent(app, "admin@akhbar.tv");
			const ordinaryId = (await ordinary.get("/api/v1/auth/me").expect(200))
				.body.user.id;
			await ordinary
				.post(endpoint)
				.set(headers)
				.send({ ...body, scope: { ...scope, userId: ordinaryId } })
				.expect(200);
			await valid.post(endpoint).send(body).expect(403);
			await valid
				.post(endpoint)
				.set(headers)
				.send({ ...body, scope: { ...scope, dbId: "other" } })
				.expect(409);
			expect(shadowReports()).toHaveLength(2);
			canonicalReads.mockClear();
			expect(
				(await valid.post(endpoint).set(headers).send(body).expect(200)).body,
			).toEqual(expected);
			await vi.waitFor(
				() =>
					expect(shadowReports().at(-1)).toMatchObject({
						attempts: 1,
						matched: 1,
						mismatch: 0,
						draining: false,
					}),
				{ timeout: 3000 },
			);
			expect(canonicalReads.mock.calls).toEqual([
				[reporter.id, expect.any(Function)],
			]);
			expect(extraMetadata).not.toHaveBeenCalled();
			expect(JSON.stringify(shadowReports())).not.toContain(task.title);
			expect(JSON.stringify(shadowReports())).not.toContain(reporter.id);
			fs.unlinkSync(
				path.join(db.dataDir, "assigned-task-shadow-pilot.enabled"),
			);
			expect(
				(await valid.post(endpoint).set(headers).send(body).expect(200)).body,
			).toEqual(expected);
			expect(shadowReports().at(-1)).toMatchObject({
				attempts: 1,
				stopped: true,
			});
			// Empty owned candidates cannot furnish a witness; the ordinary [] answer survives.
			for (const row of db.listTaskLauncherCandidates(reporter.id))
				db.writeRow(
					"tasks",
					row.id,
					{ ...row.d, assigneeId: "different-fixture" },
					row.p,
					null,
				);
			const empty = await open();
			canonicalReads.mockClear();
			expect(
				(await empty.post(endpoint).set(headers).send(body).expect(200)).body
					.hits,
			).toEqual([]);
			expect(shadowReports().at(-1)).toMatchObject({
				attempts: 1,
				inconclusive: 1,
				stopped: true,
				matched: 0,
			});
			expect(canonicalReads.mock.calls).toEqual([
				[reporter.id, expect.any(Function)],
			]);
			expect(extraMetadata).not.toHaveBeenCalled();
			canonicalReads.mockRestore();
			extraMetadata.mockRestore();
		} finally {
			report.mockRestore();
			await sql.end();
			fixture.close();
		}
	},
	30_000,
);

it("sets an actual fixed transaction-local statement and lock timeout before every proof SQL, never issues it after kill/expiry", async () => {
	let now = 0;
	let current = true;
	let killAfterConfig = false;
	let delayAfterConfig = 0;
	const received: unknown[][] = [];
	const source: AsyncReadSession = {
		async all<T>(sql: string, ...args: unknown[]): Promise<T[]> {
			received.push([sql, ...args]);
			if (sql.includes("set_config")) {
				if (killAfterConfig) current = false;
				now += delayAfterConfig;
			}
			return [];
		},
	};
	const bounded = boundedAssignedTaskShadowSession(
		source,
		() => current,
		1200,
		() => now,
	);
	await bounded.all("SELECT principal WHERE id=?", "fixture");
	expect(received[0]).toEqual([
		expect.stringContaining("set_config('statement_timeout'"),
		"250ms",
		"100ms",
	]);
	expect(received[1]).toEqual(["SELECT principal WHERE id=?", "fixture"]);
	now = 1100;
	await bounded.all("EXPLAIN (FORMAT JSON) SELECT id FROM entities");
	expect(received[2]).toEqual([
		expect.stringContaining("set_config('lock_timeout'"),
		"50ms",
		"50ms",
	]);
	expect(received[3]).toEqual([
		"EXPLAIN (FORMAT JSON) SELECT id FROM entities",
	]);
	killAfterConfig = true;
	await expect(bounded.all("SELECT private task")).rejects.toThrow(/deadline/i);
	expect(received).toHaveLength(5);
	await expect(
		bounded.all("SELECT must not execute after kill"),
	).rejects.toThrow(/deadline/i);
	expect(received).toHaveLength(5);
	current = true;
	killAfterConfig = false;
	delayAfterConfig = 80;
	now = 1100;
	await expect(
		bounded.all("SELECT no longer within server budget"),
	).rejects.toThrow(/deadline/i);
	expect(received).toHaveLength(6);
});

it("obtains revision evidence from the one existing canonical read, without any additional synchronous capture", async () => {
	const legacyCapture = vi.fn(() => {
		throw new Error("extra sync metadata RPC");
	});
	const proof = stamp();
	const report = vi.fn();
	const native = vi.fn(async () => ({
		kind: "complete" as const,
		stamp: proof,
		hits: [hit],
	}));
	const pilot = createAssignedTaskShadowPilot(
		parseAssignedTaskShadowLease(JSON.stringify(leaseInput())),
		{
			enabled: () => true,
			capture: legacyCapture,
			generation: () => 1,
			read: native,
			fresh: async () => proof,
			report,
		} as never,
	);
	const canonical = vi.fn(
		(
			witness?: (value: {
				schema: string;
				generation: number;
				revision: string;
				dbId: string;
			}) => void,
		) => {
			witness?.({
				schema: proof.schema,
				generation: 1,
				revision: "7",
				dbId: "db-fixture",
			});
			return [hit];
		},
	);
	const { auth, scope, query } = input();
	const res = new ResponseEvents();
	expect(pilot.observe(auth, scope, query, canonical, res)).toEqual([hit]);
	expect(canonical).toHaveBeenCalledTimes(1);
	expect(legacyCapture).not.toHaveBeenCalled();
	res.finish();
	await vi.waitFor(() =>
		expect(report).toHaveBeenLastCalledWith(
			expect.objectContaining({ matched: 1 }),
		),
	);
});

it("zero canonical candidate rows or ambiguous witness preserve results without initiating a native read", () => {
	const f = fixture();
	const { auth, scope, query } = input();
	const res = new ResponseEvents();
	expect(f.pilot.observe(auth, scope, query, () => [], res)).toEqual([]);
	res.finish();
	expect(f.read).not.toHaveBeenCalled();
	expect(f.counters).toHaveBeenLastCalledWith(
		expect.objectContaining({ inconclusive: 1, stopped: true }),
	);
	const duplicate = fixture();
	const proof = {
		schema: "madar_test_fixture",
		generation: 1,
		revision: "7",
		dbId: "db-fixture",
	};
	expect(
		duplicate.pilot.observe(
			auth,
			scope,
			query,
			(sink) => {
				sink?.(proof);
				sink?.(proof);
				return [hit];
			},
			new ResponseEvents(),
		),
	).toEqual([hit]);
	expect(duplicate.read).not.toHaveBeenCalled();
	expect(duplicate.counters).toHaveBeenLastCalledWith(
		expect.objectContaining({ inconclusive: 1, stopped: true }),
	);
});
