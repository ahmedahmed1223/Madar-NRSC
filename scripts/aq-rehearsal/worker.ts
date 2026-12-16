import { createPublicKey } from "node:crypto";
import { parentPort, workerData } from "node:worker_threads";
import { Client } from "pg";
import { createAqDatabaseReceiptStore } from "../../src/server/aqTasksDatabaseReceipts";
import { AqPhase1Error } from "../../src/server/aqTasksPhase1";
import { receiveAqBatch } from "../../src/server/aqTasksReceipts";
import { NewsroomDatabase } from "../../src/server/db";
import {
	filename,
	requireTrainingStorage,
	schema,
	type TrainingConfig,
} from "./config";

async function main() {
	if (!parentPort || workerData?.intent !== "aq-training-only-v1")
		throw new Error("Training only");
	const port = parentPort;
	const config = workerData.config as TrainingConfig;
	requireTrainingStorage(config);
	if (config.engine === "postgresql") {
		const url = new URL(config.postgresUrl!);
		const probe = new Client({
			connectionString: url.href,
			connectionTimeoutMillis: 5000,
			statement_timeout: 5000,
		});
		try {
			await probe.connect();
			const { rows } =
				await probe.query(`SELECT current_database() AS db, current_user AS actor,
        rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls AS privileged
        FROM pg_catalog.pg_roles WHERE rolname = current_user`);
			const actual = rows[0];
			if (
				!actual ||
				actual.actor !== url.username ||
				actual.db !== url.pathname.slice(1) ||
				actual.privileged !== false
			)
				throw new Error(
					"Requires dedicated unprivileged PostgreSQL training role and database",
				);
		} finally {
			await probe.end();
		}
	}
	const db = new NewsroomDatabase(
		config.directory,
		config.engine === "sqlite"
			? { engine: "sqlite", filename }
			: { engine: "postgresql", schema },
		config.postgresUrl,
	);
	const { stationId, connectionId, origin, keyId, employees } = config;
	db.transaction(() => {
		const settings = db.getRow("settings", "singleton");
		if (!settings)
			db.writeRow(
				"settings",
				"singleton",
				{ stations: [{ id: stationId, name: "AQ Training" }] },
				0,
				null,
			);
		else if (
			JSON.stringify((settings.d as { stations?: unknown }).stations) !==
			JSON.stringify([{ id: stationId, name: "AQ Training" }])
		)
			throw new Error("Unexpected training station");
		for (const entry of employees) {
			const existing = db.getRow("users", entry.employeeId);
			if (!existing)
				db.writeRow(
					"users",
					entry.employeeId,
					{
						id: entry.employeeId,
						fullName: entry.name,
						stationId,
						isActive: true,
					},
					0,
					null,
				);
		}
	});
	const confirmed = new Map(
		employees.map((entry) => [entry.aqUserId, entry.employeeId] as const),
	);
	const store = createAqDatabaseReceiptStore(db, {
		connectionId,
		stationId,
		resolveConfirmedEmployee: (id) => confirmed.get(id),
		agreedRoster: config.agreedRoster,
	});
	const policy = {
		enabled: true,
		keyId,
		origin,
		connectionId,
		publicKey: createPublicKey(config.publicKey),
	};
	port.on(
		"message",
		(
			message:
				| { stop: true }
				| { serial: number; input: Parameters<typeof receiveAqBatch>[0] },
		) => {
			if ("stop" in message) {
				db.close();
				port.close();
				return;
			}
			try {
				const { input, serial } = message;
				const receipt = receiveAqBatch(
					{ ...input, body: Buffer.from(input.body) },
					policy,
					store,
				);
				port.postMessage({ serial, receipt });
			} catch (error) {
				const code =
					error instanceof AqPhase1Error
						? error.code
						: error instanceof Error &&
								"code" in error &&
								error.code === "batch_conflict"
							? "batch_conflict"
							: "receipt_unavailable";
				port.postMessage({ serial: message.serial, code });
			}
		},
	);
	port.postMessage({ ready: true });
}

void main().catch(() => {
	parentPort?.postMessage({ startupRejected: true });
	parentPort?.close();
	process.exitCode = 2;
});
