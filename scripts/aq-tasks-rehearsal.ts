import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import express from "express";
import { AqPhase1Error } from "../src/server/aqTasksPhase1";
import type { receiveAqBatch } from "../src/server/aqTasksReceipts";
import { createAqTasksRouter } from "../src/server/aqTasksRouter";
import { loadConfig } from "./aq-rehearsal/config";

type Receipt = ReturnType<typeof receiveAqBatch>;
type Failure = AqPhase1Error["code"] | "batch_conflict" | "receipt_unavailable";
async function main() {
	const [intent, file, extra] = process.argv.slice(2);
	if (
		!["training", "test"].includes(process.env.NODE_ENV ?? "") ||
		intent !== "--training-only" ||
		!file ||
		extra
	)
		throw new Error("Training-only invocation required");
	const config = loadConfig(file);
	process.umask(0o077);
	const worker = new Worker(join(__dirname, "aq-rehearsal-worker.cjs"), {
		stdout: true,
		stderr: true,
		workerData: { intent: "aq-training-only-v1", config },
		// Do not inherit arbitrary production credentials or accidental PostgreSQL environment overrides.
		env: { NODE_ENV: "training", PATH: process.env.PATH ?? "" },
	});
	worker.stdout.resume();
	worker.stderr.resume();
	let dead = false;
	let serial = 0;
	type Waiter = {
		resolve: (receipt: Receipt) => void;
		reject: (error: Error) => void;
		timeout: NodeJS.Timeout;
	};
	const pending = new Map<number, Waiter>();
	const terminate = () => {
		dead = true;
		for (const waiter of pending.values()) {
			clearTimeout(waiter.timeout);
			waiter.reject(new Error("AQ receipts unavailable"));
		}
		pending.clear();
	};
	worker.on("error", terminate);
	worker.on("exit", terminate);
	const startupTimeout = setTimeout(() => {
		void worker.terminate();
	}, 20_000);
	try {
		const first = await Promise.race([
			once(worker, "message").then(([result]) => result),
			once(worker, "exit").then(() => null),
		]);
		if (first?.ready !== true || dead)
			throw new Error("Database rejected training startup");
	} catch (error) {
		await worker.terminate();
		throw error;
	} finally {
		clearTimeout(startupTimeout);
	}
	worker.on(
		"message",
		({
			serial: id,
			receipt,
			code,
		}: {
			serial: number;
			receipt: Receipt;
			code?: Failure;
		}) => {
			const waiter = pending.get(id);
			if (!waiter) return;
			clearTimeout(waiter.timeout);
			pending.delete(id);
			if (
				code === "invalid_request" ||
				code === "body_too_large" ||
				code === "unauthorized" ||
				code === "invalid_batch"
			)
				waiter.reject(new AqPhase1Error(code));
			else if (code)
				waiter.reject(
					Object.assign(new Error("AQ receipt rejected"), { code }),
				);
			else waiter.resolve(receipt);
		},
	);
	const app = express();
	app.disable("x-powered-by");
	app.use(
		createAqTasksRouter({
			enabled: () => !dead,
			ingest: (input) =>
				new Promise<Receipt>((resolve, reject) => {
					if (dead || pending.size >= 4) {
						reject(new Error("AQ intake unavailable or busy"));
						return;
					}
					const id = ++serial;
					const timeout = setTimeout(() => {
						terminate();
						void worker.terminate();
					}, 15_000);
					pending.set(id, { resolve, reject, timeout });
					try {
						worker.postMessage({ serial: id, input });
					} catch (error) {
						pending.delete(id);
						clearTimeout(timeout);
						reject(error);
					}
				}),
		}),
	);
	const server = createServer(
		{
			headersTimeout: 5000,
			requestTimeout: 10_000,
			keepAliveTimeout: 2000,
			connectionsCheckingInterval: 1000,
			maxHeaderSize: 8192,
		},
		app,
	);
	server.maxConnections = 8;
	let shuttingDown = false;
	const stop = () => {
		if (shuttingDown) return;
		shuttingDown = true;
		server.close();
		if (!dead) worker.postMessage({ stop: true });
		const timer = setTimeout(() => {
			server.closeAllConnections();
			void worker.terminate();
		}, 5000);
		timer.unref();
	};
	worker.once("exit", () => {
		if (!shuttingDown) process.exitCode = 2;
		stop();
	});
	process.once("SIGTERM", stop);
	process.once("SIGINT", stop);
	server.listen(config.port, "127.0.0.1");
	try {
		await once(server, "listening");
	} catch (error) {
		stop();
		throw error;
	}
	console.log("http://127.0.0.1:" + (server.address() as AddressInfo).port);
}
void main().catch(() => {
	console.error("AQ rehearsal startup rejected");
	process.exitCode = 2;
});
