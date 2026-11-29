import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
vi.mock("../../src/server/auth", () => ({
	requireAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
import { dataReadRouter } from "../../src/server/dataRead";
function fixture(allowed = true) {
	const sync = {
		bootstrap: vi.fn(() => ({ rev: 1, collections: {}, windows: {} })),
		episodeSummaries: vi.fn(() => ({ totals: {} })),
		collectionPage: vi.fn(() =>
			allowed ? { rows: [], cursor: null, hasMore: false } : null,
		),
		collectionReferences: vi.fn(() => allowed ? [] : null),
	};
	const app = express();
	app.use(express.json());
	app.use(
		"/api/v1/data",
		dataReadRouter("test-db", sync as never, (status, message) =>
			Object.assign(new Error(message), { status }),
		),
	);
	app.use(
		(
			error: Error & { status?: number },
			_req: express.Request,
			res: express.Response,
			_next: express.NextFunction,
		) => {
			res
				.status(error.status || 500)
				.json({ success: false, error: error.message });
		},
	);
	return { app, sync };
}
describe("data read router", () => {
	it("preserves bootstrap response and no-store policy", async () => {
		const { app } = fixture();
		const result = await request(app).get("/api/v1/data");
		expect(result.status).toBe(200);
		expect(result.headers["cache-control"]).toBe("no-store");
		expect(result.body).toMatchObject({
			success: true,
			dbId: "test-db",
			rev: 1,
		});
	});
	it("validates paging before delegating and preserves authorization refusal", async () => {
		const { app, sync } = fixture(false);
		expect(
			(await request(app).get("/api/v1/data/collections/workflowTemplates")).status,
		).toBe(404);
		expect(
			(await request(app).get("/api/v1/data/collections/tasks?limit=201"))
				.status,
		).toBe(400);
		expect(
			(await request(app).get("/api/v1/data/collections/tasks?cursor=invalid"))
				.status,
		).toBe(400);
		expect(sync.collectionPage).not.toHaveBeenCalled();
		expect(
			(await request(app).get("/api/v1/data/collections/tasks")).status,
		).toBe(403);
	});
		it("validates and delegates referenced-row reads", async () => {
		const { app, sync } = fixture();
		const valid = await request(app).post("/api/v1/data/references").send({ collection: "media", ids: ["media-a", "media-b"] });
		expect(valid.status).toBe(200);
		expect(sync.collectionReferences).toHaveBeenCalledWith(undefined, "media", ["media-a", "media-b"]);
		const tooMany = await request(app).post("/api/v1/data/references").send({ collection: "media", ids: Array.from({ length: 201 }, (_, index) => `id-${index}`) });
		expect(tooMany.status).toBe(400);
		const denied = fixture(false);
		expect((await request(denied.app).post("/api/v1/data/references").send({ collection: "media", ids: ["media-a"] })).status).toBe(403);
	});it("forwards valid trimmed searches to canonical visibility handling", async () => {
		const { app, sync } = fixture();
		const result = await request(app)
			.get("/api/v1/data/collections/tasks")
			.query({ limit: 20, query: "  needle  " });
		expect(result.status).toBe(200);
		expect(sync.collectionPage).toHaveBeenCalledWith(
			undefined,
			"tasks",
			null,
			20,
			"needle",
		);
	});
});
