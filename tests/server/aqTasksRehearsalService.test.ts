import {
	createHash,
	generateKeyPairSync,
	randomBytes,
	sign,
} from "node:crypto";
import { once } from "node:events";
import {
	mkdtempSync,
	mkdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSync } from "esbuild";
import { Client } from "pg";
import { expect, it } from "vitest";
import { pilotPostgresUrl } from "./fixtures/aqTasksHttpPilot";
import { PATH } from "../../src/server/aqTasksPhase1";

async function exercise(postgresUrl?: string) {
	const root = mkdtempSync(join(tmpdir(), "aq-rehearsal-test-"));
	symlinkSync(join(process.cwd(), "node_modules"), join(root, "node_modules"));
	const directory = join(root, "madar-aq-training-data");
	mkdirSync(directory, { mode: 0o700 });
	const config = join(root, "config.json");
	const key = generateKeyPairSync("ed25519");
	const origin = "https://aq-training.invalid";
	const write = (storage: string) =>
		writeFileSync(
			config,
			JSON.stringify({
				directory: storage,
				engine: postgresUrl ? "postgresql" : "sqlite",
				postgresUrl,
				port: 0,
				connectionId: "rehearsal-a",
				keyId: "training-a",
				publicKey: key.publicKey.export({ type: "spki", format: "pem" }),
				origin,
				stationId: "training-istanbul",
				employees: [
					{ aqUserId: 57, employeeId: "training-editor", name: "مستخدم تدريب" },
				],
			}),
			{ mode: 0o600 },
		);
	for (const [entry, name] of [
		["scripts/aq-tasks-rehearsal.ts", "aq-rehearsal.cjs"],
		["scripts/aq-rehearsal/worker.ts", "aq-rehearsal-worker.cjs"],
	]) {
		buildSync({
			entryPoints: [entry],
			outfile: join(root, name),
			bundle: true,
			packages: "external",
			platform: "node",
			format: "cjs",
			logLevel: "silent",
		});
	}
	const launch = (...args: string[]) =>
		spawn(process.execPath, [join(root, "aq-rehearsal.cjs"), ...args, config], {
			stdio: ["ignore", "pipe", "pipe"],
			env: { ...process.env, NODE_ENV: "test" },
		});
	const ready = async (child: ReturnType<typeof launch>) =>
		Promise.race([
			once(child.stdout, "data").then(([value]) => String(value).trim()),
			once(child, "exit").then(() => ""),
		]);
	const stop = async (child: ReturnType<typeof launch>) => {
		if (child.exitCode === null) {
			const done = once(child, "exit");
			child.kill();
			await done;
		}
	};
	let child: ReturnType<typeof launch> | undefined;
	try {
		write(directory);
		expect((await once(launch(), "exit"))[0]).toBe(2);
		write(root);
		expect((await once(launch("--training-only"), "exit"))[0]).toBe(2);
		write(directory);
		writeFileSync(
			join(directory, "newsroom.sqlite"),
			"not a training database",
			{ mode: 0o600 },
		);
		expect((await once(launch("--training-only"), "exit"))[0]).toBe(2);
		rmSync(join(directory, "newsroom.sqlite"));
		child = launch("--training-only");
		const address = await ready(child);
		expect(address).toMatch(/^http:\/\/127\.0\.0\.1:/);
		const time = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
		const body = JSON.stringify({
			contract: "aq-madar/v1",
			batchId: "aqb_01M9AS87D034KV5Q631FBFAXY7",
			sentAt: time,
			items: [
				{
					itemId: "aqi_montage_task_rehearsal",
					kind: "montage_task",
					occurredAt: time,
					employee: { aqUserId: 57 },
					department: { aqId: 9 },
					title: "مادة تدريب",
					link: origin + "/?open=task:89",
					metrics: { plannedSec: 0, actualSec: 8, delaySec: 2 },
				},
			],
		});
		const hash = createHash("sha256").update(body).digest("hex");
		const sig = sign(
			null,
			Buffer.from(
				["aq-madar/v1", "training-a", "POST", PATH, time, hash].join("\n"),
			),
			key.privateKey,
		).toString("base64url");
		const send = (url: string, source: string) =>
			fetch(url + PATH, {
				method: "POST",
				body,
				headers: {
					"Content-Type": "application/json",
					"X-AQ-Key-Id": source,
					"X-AQ-Timestamp": time,
					"X-AQ-Signature": sig,
				},
			});
		expect((await send(address, "unknown")).status).toBe(401);
		expect((await fetch(address + "/api/bootstrap")).status).toBe(404);
		const valid = await send(address, "training-a");
		expect(valid.status).toBe(200);
		const saved = await valid.json();
		expect(saved).toMatchObject({ accepted: 1, duplicate: 0 });
		await stop(child);
		child = launch("--training-only");
		const replay = await send(await ready(child), "training-a");
		expect(replay.status).toBe(200);
		expect(await replay.json()).toEqual(saved);
	} finally {
		if (child) await stop(child);
		rmSync(root, { recursive: true, force: true });
	}
}
// This executable intentionally refuses to run without POSIX owner/mode evidence.
// Node does not expose a Windows uid, so exercising the service process on Windows
// would test a fail-closed config rejection rather than the HTTP flow. The router,
// receipt store, and restart path remain covered by the platform-neutral tests above.
it.skipIf(process.platform === "win32")(
	"runs only the isolated signed SQLite executable and replays an identical receipt",
	() => exercise(),
	30_000,
);
const nativeRequested =
	process.env.TEST_DATABASE_ENGINE === "postgresql" ||
	!!process.env.POSTGRES_TEST_URL;
it.skipIf(!nativeRequested)(
	"runs the same executable using a dedicated unprivileged native PostgreSQL training role",
	async () => {
		const admin = new URL(pilotPostgresUrl());
		// Only the disposable hosted compatibility service may authorize creation of databases/roles for this fixture.
		if (
			admin.hostname !== "127.0.0.1" ||
			admin.pathname !== "/madar_compatibility" ||
			admin.username !== "madar_compatibility"
		)
			throw new Error("Dedicated disposable compatibility PostgreSQL required");
		const name = "madar_aq_training_" + randomBytes(8).toString("hex");
		const password = randomBytes(24).toString("hex");
		const client = new Client({
			connectionString: admin.href,
			connectionTimeoutMillis: 5000,
		});
		await client.connect();
		let roleCreated = false,
			databaseCreated = false;
		try {
			await client.query(
				`CREATE ROLE "${name}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`,
			);
			roleCreated = true;
			await client.query(
				`CREATE DATABASE "${name}" OWNER "${name}" TEMPLATE template0`,
			);
			databaseCreated = true;
			const training = new URL(admin.href);
			training.username = name;
			training.password = password;
			training.pathname = "/" + name;
			await exercise(training.href);
		} finally {
			try {
				if (databaseCreated)
					await client.query(`DROP DATABASE "${name}" WITH (FORCE)`);
				if (roleCreated) await client.query(`DROP ROLE "${name}"`);
			} finally {
				await client.end();
			}
		}
	},
	100_000,
);
