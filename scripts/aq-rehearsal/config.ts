import { createHash, createPublicKey } from "node:crypto";
import {
	constants,
	closeSync,
	fstatSync,
	lstatSync,
	openSync,
	readFileSync,
	readdirSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export type TrainingConfig = {
	engine: "sqlite" | "postgresql";
	directory: string;
	port: number;
	connectionId: string;
	keyId: string;
	publicKey: string;
	origin: string;
	stationId: string;
	employees: { aqUserId: number; employeeId: string; name: string }[];
	agreedRoster?: number[];
	postgresUrl?: string;
};
export const filename = "aq-rehearsal.sqlite";
export const schema = "madar_aq_training";
const id = /^[A-Za-z0-9_-]{1,64}$/;
const trainingName = /^madar_aq_training_[a-z0-9_]{1,32}$/;
const invalid = () => new Error("Invalid AQ training-only configuration");
const own = (mode: number, uid: number) =>
	(mode & 0o077) === 0 && uid === process.getuid?.();
export function loadConfig(path: string): TrainingConfig {
	const file = openSync(
		path,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	try {
		const stat = fstatSync(file);
		if (
			!stat.isFile() ||
			stat.nlink !== 1 ||
			!own(stat.mode, stat.uid) ||
			stat.size < 2 ||
			stat.size > 32_768
		)
			throw invalid();
		const raw = readFileSync(file);
		if (raw.length > 32_768) throw invalid();
		const value = JSON.parse(raw.toString()) as TrainingConfig;
		if (
			!value ||
			!["sqlite", "postgresql"].includes(value.engine) ||
			!Number.isInteger(value.port) ||
			value.port < 0 ||
			value.port > 65_535 ||
			(value.port === 0 && process.env.NODE_ENV !== "test") ||
			![value.connectionId, value.keyId, value.stationId].every(
				(token) => typeof token === "string" && id.test(token),
			) ||
			!Array.isArray(value.employees) ||
			value.employees.length < 1 ||
			value.employees.length > 100 ||
			typeof value.publicKey !== "string" ||
			!value.publicKey.startsWith("-----BEGIN PUBLIC KEY-----") ||
			createPublicKey(value.publicKey).asymmetricKeyType !== "ed25519"
		)
			throw invalid();
		const origin = new URL(value.origin);
		if (origin.protocol !== "https:" || value.origin !== origin.origin)
			throw invalid();
		const source = new Set<number>(),
			employee = new Set<string>();
		for (const entry of value.employees) {
			if (
				!entry ||
				!Number.isSafeInteger(entry.aqUserId) ||
				entry.aqUserId < 1 ||
				source.has(entry.aqUserId) ||
				typeof entry.employeeId !== "string" ||
				!id.test(entry.employeeId) ||
				employee.has(entry.employeeId) ||
				typeof entry.name !== "string" ||
				entry.name.trim().length === 0 ||
				entry.name.length > 120
			)
				throw invalid();
			source.add(entry.aqUserId);
			employee.add(entry.employeeId);
		}
		if (value.agreedRoster !== undefined && (!Array.isArray(value.agreedRoster) ||
			value.agreedRoster.length < 1 || value.agreedRoster.length > 1000 ||
			new Set(value.agreedRoster).size !== value.agreedRoster.length ||
			value.agreedRoster.some((id: number) => !Number.isSafeInteger(id) || id < 1))) throw invalid();
		if (value.engine === "postgresql") {
			const pg = new URL(value.postgresUrl ?? "");
			if (
				!["postgresql:", "postgres:"].includes(pg.protocol) ||
				!["127.0.0.1", "[::1]"].includes(pg.hostname) ||
				!trainingName.test(pg.pathname.slice(1)) ||
				!trainingName.test(pg.username) ||
				!pg.password ||
				pg.hash ||
				pg.search
			)
				throw invalid();
		} else if (value.postgresUrl !== undefined) throw invalid();
		return {
			engine: value.engine,
			directory: value.directory,
			port: value.port,
			connectionId: value.connectionId,
			keyId: value.keyId,
			publicKey: value.publicKey,
			origin: value.origin,
			stationId: value.stationId,
			postgresUrl: value.postgresUrl,
			employees: value.employees,
			...(value.agreedRoster && { agreedRoster: value.agreedRoster }),
		};
	} finally {
		closeSync(file);
	}
}

export function requireTrainingStorage(config: TrainingConfig) {
	const { directory } = config;
	if (
		typeof directory !== "string" ||
		directory !== resolve(directory) ||
		basename(directory) !== "madar-aq-training-data" ||
		realpathSync(directory) !== directory ||
		dirname(directory) === "/"
	)
		throw invalid();
	const stat = lstatSync(directory);
	if (!stat.isDirectory() || !own(stat.mode, stat.uid)) throw invalid();
	const marker = ".aq-training-v1";
	const pg = config.postgresUrl && new URL(config.postgresUrl);
	const scope = createHash("sha256")
		.update(
			JSON.stringify([
				config.engine,
				config.stationId,
				config.connectionId,
				config.origin,
				pg ? [pg.host, pg.pathname, pg.username, schema] : filename,
			]),
		)
		.digest("hex");
	const entries = readdirSync(directory);
	if (!entries.length)
		writeFileSync(join(directory, marker), scope, { mode: 0o600, flag: "wx" });
	else {
		const allowed = new Set([
			marker,
			"backups",
			...(config.engine === "sqlite"
				? [
						filename,
						filename + "-wal",
						filename + "-shm",
						filename + "-journal",
					]
				: []),
		]);
		for (const entry of entries) {
			if (!allowed.has(entry)) throw invalid();
			const detail = lstatSync(join(directory, entry));
			if (
				(entry === "backups"
					? !detail.isDirectory() ||
						readdirSync(join(directory, entry)).length !== 0
					: !detail.isFile() || detail.nlink !== 1) ||
				!own(detail.mode, detail.uid)
			)
				throw invalid();
		}
		if (
			!entries.includes(marker) ||
			lstatSync(join(directory, marker)).size !== 64 ||
			readFileSync(join(directory, marker), "utf8") !== scope
		)
			throw invalid();
	}
}
