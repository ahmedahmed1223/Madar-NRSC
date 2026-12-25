import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { assignedWorkOnly } from "../shared/assignedWork";
import type { TaskLauncherHit } from "../shared/taskLauncherSearch";
import type { AssignedTaskShadowLease } from "./assignedTaskShadowLease";
import type { AuthContext } from "./auth";
import type { NewsroomDatabase } from "./db";
import { logger } from "./logger";
import {
	readAssignedTaskSnapshot,
	readFreshAssignedTaskAuthority,
	type TaskLauncherSnapshotBinding,
} from "./postgres/assignedTaskSearchCandidate";
import { PostgresCommandTimeout } from "./postgres/deadline";
import type { AsyncReadSession } from "./postgres/readPool";
import {
	classifyTaskLauncherSearch,
	type LauncherSnapshot,
	type LauncherStamp,
	type TaskLauncherCanonicalWitness,
	type TaskLauncherWitnessSink,
} from "./taskLauncherReadFence";

export { parseAssignedTaskShadowLease } from "./assignedTaskShadowLease";

const MAX_ATTEMPTS = 30;
const BUDGET_MS = 1200;
type Scope = { userId: string; dbId: string };
type ResponseEvents = {
	once(event: "finish" | "close", listener: () => void): unknown;
	off(event: "finish" | "close", listener: () => void): unknown;
};
type Counts = {
	attempts: number;
	matched: number;
	mismatch: number;
	inconclusive: number;
	unavailable: number;
	busy: number;
	timedOut: number;
	stopped: boolean;
	draining: boolean;
};
type Dependencies = {
	enabled: () => boolean;
	generation: () => number;
	/** Resolve only after certified drain. Rejecting a drain retires the entire pilot. */
	read: (
		binding: TaskLauncherSnapshotBinding,
		query: string,
		deadlineAt: number,
	) => Promise<LauncherSnapshot | undefined>;
	fresh: (
		binding: TaskLauncherSnapshotBinding,
		deadlineAt: number,
	) => Promise<LauncherStamp | undefined>;
	report: (
		counts: Counts & {
			canonicalP95Ms: number | null;
			canonicalP99Ms: number | null;
			shadowP95Ms: number | null;
			shadowP99Ms: number | null;
		},
	) => void;
};

function eligible(auth: AuthContext) {
	const empty = (items: unknown) =>
		items === undefined || (Array.isArray(items) && items.length === 0);
	return (
		auth.user.isActive === true &&
		!auth.user.deletedAt &&
		auth.user.stationScopeIds == null &&
		empty(auth.user.managedStationIds) &&
		empty(auth.user.managedGroupIds) &&
		assignedWorkOnly(auth.can) &&
		auth.can("tasks.view") &&
		auth.moduleAllowed?.("tasks") === true &&
		auth.moduleHasStationLimits?.("tasks") === false
	);
}

/** A one-way observer, never a response provider. Canonical work runs once and
 * returns synchronously, even if the observer faults. No queue or retry. */
export function createAssignedTaskShadowPilot(
	lease: AssignedTaskShadowLease | undefined,
	dependencies: Dependencies,
) {
	const counts: Counts = {
		attempts: 0,
		matched: 0,
		mismatch: 0,
		inconclusive: 0,
		unavailable: 0,
		busy: 0,
		timedOut: 0,
		stopped: false,
		draining: false,
	};
	let occupied = false;
	const canonicalDurations: number[] = [];
	const shadowDurations: number[] = [];
	const percentile = (values: number[], p: number) =>
		values.length
			? Math.round(
					[...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1],
				)
			: null;
	function report() {
		try {
			dependencies.report({
				...counts,
				canonicalP95Ms: percentile(canonicalDurations, 0.95),
				canonicalP99Ms: percentile(canonicalDurations, 0.99),
				shadowP95Ms: percentile(shadowDurations, 0.95),
				shadowP99Ms: percentile(shadowDurations, 0.99),
			});
		} catch {
			/* Never affect canonical traffic. */
		}
	}
	function stop(
		outcome?: "mismatch" | "inconclusive" | "unavailable" | "timedOut",
	) {
		if (outcome) counts[outcome]++;
		counts.stopped = true;
	}
	function enabled() {
		try {
			return (
				!!lease &&
				!counts.stopped &&
				Date.now() < lease.expiresAtMs &&
				dependencies.enabled()
			);
		} catch {
			return false;
		}
	}
	function observe(
		auth: AuthContext,
		scope: Scope,
		query: string,
		canonical: (witness?: TaskLauncherWitnessSink) => TaskLauncherHit[] | null,
		response: ResponseEvents,
	) {
		if (
			!lease ||
			counts.stopped ||
			auth.user.id !== lease.userId ||
			scope.userId !== lease.userId ||
			scope.dbId !== lease.dbId ||
			auth.user.stationId !== lease.stationId ||
			!eligible(auth)
		)
			return canonical();
		if (!enabled()) {
			stop();
			report();
			return canonical();
		}
		if (occupied) {
			counts.busy++;
			report();
			return canonical();
		}
		occupied = true;
		counts.attempts++;
		const startedAt = performance.now();
		const deadlineAt =
			startedAt + Math.min(BUDGET_MS, lease.expiresAtMs - Date.now());
		// The canonical assigned candidate statement itself supplies the revision
		// snapshot. Never synchronously ask the PostgreSQL writer for more evidence.
		const generation = dependencies.generation();
		const witnesses: TaskLauncherCanonicalWitness[] = [];
		let hits: TaskLauncherHit[] | null;
		try {
			hits = canonical((value) => {
				if (witnesses.length < 2) witnesses.push(value);
			});
		} catch (error) {
			occupied = false;
			stop("unavailable");
			report();
			throw error;
		}
		const before = witnesses[0];
		if (
			!hits ||
			witnesses.length !== 1 ||
			!before ||
			!before.schema ||
			!/^(0|[1-9][0-9]*)$/.test(before.revision) ||
			before.dbId !== lease.dbId ||
			before.generation !== generation ||
			dependencies.generation() !== generation
		) {
			occupied = false;
			stop("inconclusive");
			report();
			return hits;
		}
		// Keep only the already-authorized projection, never raw records. Copy in case
		// a subsequent canonical response mutates its own array before background work.
		const canonicalHits = hits.map((hit) => ({ ...hit }));
		let started = false;
		let settled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let killPoll: ReturnType<typeof setInterval> | undefined;
		const controller = new AbortController();
		const current = () => {
			if (
				!enabled() ||
				settled ||
				dependencies.generation() !== generation ||
				performance.now() >= deadlineAt
			)
				controller.abort();
			return !controller.signal.aborted;
		};
		function clear() {
			if (timer) clearTimeout(timer);
			if (killPoll) clearInterval(killPoll);
			response.off("finish", onFinish);
			response.off("close", onClose);
		}
		function finish(
			outcome?: "mismatch" | "inconclusive" | "unavailable" | "timedOut",
			drained = true,
		) {
			if (settled) return;
			settled = true;
			controller.abort();
			clear();
			if (outcome) stop(outcome);
			if (counts.attempts >= MAX_ATTEMPTS) stop();
			counts.draining = !drained;
			// An uncertified drain permanently owns the slot. No later read is admitted.
			occupied = !drained;
			report();
		}
		function onClose() {
			if (!started) finish("inconclusive");
		}
		function onFinish() {
			if (settled) return;
			started = true;
			clear();
			canonicalDurations.push(performance.now() - startedAt);
			killPoll = setInterval(() => {
				if (!current() && !counts.stopped) {
					stop();
					counts.draining = true;
					report();
				}
			}, 50);
			// Absolute budget includes capture, canonical work and response completion.
			timer = setTimeout(
				() => {
					if (settled) return;
					controller.abort();
					stop("timedOut");
					counts.draining = true;
					report();
				},
				Math.max(0, deadlineAt - performance.now()),
			);
			setImmediate(() => {
				void compare();
			});
		}
		async function compare() {
			if (!current()) {
				stop();
				return finish();
			}
			const shadowStartedAt = performance.now();
			const bound: TaskLauncherSnapshotBinding = {
				schema: before!.schema,
				generation: before!.generation,
				userId: lease!.userId,
				databaseId: lease!.dbId,
				stationId: lease!.stationId,
				sessionId: auth.sessionId,
				isCurrentGeneration: current,
			};
			try {
				const candidate = await dependencies.read(bound, query, deadlineAt);
				if (!current()) {
					stop();
					return finish();
				}
				if (candidate?.kind !== "complete") return finish("unavailable");
				if (candidate.stamp.revision !== before!.revision)
					return finish("inconclusive");
				const final = await dependencies.fresh(bound, deadlineAt);
				if (!current()) {
					stop();
					return finish();
				}
				if (
					classifyTaskLauncherSearch(
						bound,
						candidate,
						candidate,
						final,
						Date.now(),
						true,
					).kind !== "complete"
				)
					return finish("inconclusive");
				const canonicalEvidence: LauncherSnapshot = {
					kind: "complete",
					stamp: candidate.stamp,
					hits: canonicalHits,
				};
				if (
					classifyTaskLauncherSearch(
						bound,
						canonicalEvidence,
						candidate,
						final,
						Date.now(),
						true,
					).kind !== "complete"
				)
					return finish("mismatch");
				counts.matched++;
				shadowDurations.push(performance.now() - shadowStartedAt);
				if (
					(percentile(shadowDurations, 0.95) ?? 0) > 500 ||
					(percentile(shadowDurations, 0.99) ?? 0) > 1000 ||
					(percentile(canonicalDurations, 0.95) ?? 0) > 500 ||
					(percentile(canonicalDurations, 0.99) ?? 0) > 1000
				)
					stop();
				finish();
			} catch {
				finish("unavailable", false);
			}
		}
		response.once("finish", onFinish);
		response.once("close", onClose);
		timer = setTimeout(
			() => finish("timedOut"),
			Math.max(0, deadlineAt - performance.now()),
		);
		return hits;
	}
	return { observe };
}
export type AssignedTaskShadowPilot = ReturnType<
	typeof createAssignedTaskShadowPilot
>;

export function assignedTaskShadowTokenMatches(
	dataDir: string,
	lease: AssignedTaskShadowLease,
	bootNonce: string,
): boolean {
	const file = path.join(dataDir, "assigned-task-shadow-pilot.enabled");
	let handle: number | undefined;
	try {
		if (!fs.lstatSync(file).isFile()) return false;
		handle = fs.openSync(
			file,
			fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0),
		);
		const stat = fs.fstatSync(handle);
		if (!stat.isFile() || stat.size > 131) return false;
		const buffer = Buffer.alloc(132);
		const size = fs.readSync(handle, buffer, 0, buffer.length, 0);
		return (
			size <= 131 &&
			buffer.subarray(0, size).toString("utf8").trim() ===
				`${bootNonce}:${lease.token}`
		);
	} catch {
		return false;
	} finally {
		if (handle !== undefined)
			try {
				fs.closeSync(handle);
			} catch {
				/* no pilot access granted */
			}
	}
}

/** Only this explicit lease may use the already dedicated search pool. The old
 * experimental global precheck, ingress and write admission remain untouched. */
export function createDatabaseAssignedTaskShadowPilot(
	db: NewsroomDatabase,
	lease: AssignedTaskShadowLease,
	report: Dependencies["report"],
): AssignedTaskShadowPilot {
	// An old token file cannot re-arm a stopped lease after a process restart
	// or on another app instance. Only the protected operator log gets the
	// non-secret boot challenge (not the binding or secret token).
	const bootNonce = randomBytes(32).toString("hex");
	let bootReported = false;
	try {
		logger.info("assigned-task-shadow-pilot-boot", { nonce: bootNonce });
		bootReported = true;
	} catch {
		/* No operator evidence: fail closed. */
	}
	const enabled = () =>
		bootReported &&
		!db.maintenance.paused &&
		assignedTaskShadowTokenMatches(db.dataDir, lease, bootNonce);
	async function drain<T>(work: {
		result: Promise<T>;
		drained: Promise<void>;
	}): Promise<T | undefined> {
		// Attach both handlers immediately: result may time out while the physical
		// checkout is still settling. Failed drainage must propagate as a hard stop.
		const [value, released] = await Promise.allSettled([
			work.result,
			work.drained,
		]);
		if (released.status !== "fulfilled")
			throw new Error("Shadow read drain not certified");
		return value.status === "fulfilled" ? value.value : undefined;
	}
	function sourceFor(bound: TaskLauncherSnapshotBinding) {
		if (
			!bound.isCurrentGeneration() ||
			db.generation !== bound.generation ||
			db.postgresSchema !== bound.schema
		)
			return;
		const source = db.indexedTaskLauncherSource();
		if (!source || !source.isCurrent()) return;
		const binding = {
			...bound,
			isCurrentGeneration: () =>
				bound.isCurrentGeneration() && source.isCurrent(),
		};
		const readBefore: typeof source.readBefore = (read, deadline, admit) =>
			source.readBefore(
				(session) =>
					read(
						boundedAssignedTaskShadowSession(
							session,
							binding.isCurrentGeneration,
							deadline,
						),
					),
				deadline,
				admit,
			);
		return { source: { readBefore }, binding };
	}
	return createAssignedTaskShadowPilot(lease, {
		enabled,
		generation: () => db.generation,
		report,
		async read(bound, query, deadlineAt) {
			const current = sourceFor(bound);
			if (!current) return;
			return drain(
				current.source.readBefore(
					(session) =>
						readAssignedTaskSnapshot(session, current.binding, query, true),
					deadlineAt,
					async () => current.binding.isCurrentGeneration(),
				),
			);
		},
		async fresh(bound, deadlineAt) {
			const current = sourceFor(bound);
			if (!current) return;
			return drain(
				readFreshAssignedTaskAuthority(
					current.source,
					current.binding,
					deadlineAt,
					true,
				),
			);
		},
	});
}

/** Local, parameterized settings in the same READ ONLY transaction. No global
 * timeout or durability change. Recheck after SET: a slow setup cannot authorize
 * a statement whose server execution budget extends beyond the absolute deadline. */
export function boundedAssignedTaskShadowSession(
	session: AsyncReadSession,
	active: () => boolean,
	deadline: number,
	now = () => performance.now(),
): AsyncReadSession {
	function remaining() {
		session.checkpoint?.();
		const left = Math.floor(deadline - now());
		if (!active() || !Number.isFinite(left) || left < 2)
			throw new PostgresCommandTimeout();
		return left;
	}
	return {
		checkpoint: () => {
			remaining();
		},
		async all<T>(sql: string, ...args: unknown[]): Promise<T[]> {
			const milliseconds = Math.min(250, Math.floor(remaining() / 2));
			await session.all(
				"SELECT set_config('statement_timeout', ?, true), set_config('lock_timeout', ?, true)",
				`${milliseconds}ms`,
				`${Math.min(100, milliseconds)}ms`,
			);
			if (remaining() < milliseconds) throw new PostgresCommandTimeout();
			const result = await session.all<T>(sql, ...args);
			remaining();
			return result;
		},
	};
}
