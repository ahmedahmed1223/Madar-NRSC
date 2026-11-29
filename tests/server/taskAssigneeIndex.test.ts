import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { MIGRATIONS } from "../../src/server/dbMigrations";
const fixtures = [
	[
		"legacy",
		{
			assignedToId: "u",
			assignedToName: "Legacy",
			status: "DONE",
			custom: { keep: true },
		},
		0,
	],
	[
		"blank",
		{
			assigneeId: "",
			assignedToId: "u",
			assigneeName: "",
			assignedToName: "Fallback",
			status: "TODO",
		},
		0,
	],
	[
		"canonical",
		{
			assigneeId: "u",
			assignedToId: "other",
			assigneeName: "Modern",
			assignedToName: "Old",
			status: "COMPLETED",
		},
		0,
	],
	["precedence", { assigneeId: "other", assignedToId: "u", status: "TODO" }, 0],
	[
		"soft-trash",
		{
			assignedToId: "u",
			assignedToName: "Soft",
			status: "DONE",
			deletedAt: "2026-01-01",
		},
		0,
	],
	[
		"tombstone",
		{ assignedToId: "u", assignedToName: "Untouched", status: "DONE" },
		1,
	],
] as const;
function assertNormalized(rows: { id: string; data: string }[]) {
	const data = new Map(rows.map((row) => [row.id, JSON.parse(row.data)]));
	expect(data.get("legacy")).toEqual({
		assigneeId: "u",
		assigneeName: "Legacy",
		status: "COMPLETED",
		custom: { keep: true },
	});
	expect(data.get("blank")).toMatchObject({
		assigneeId: "u",
		assigneeName: "Fallback",
	});
	expect(data.get("canonical")).toEqual({
		assigneeId: "u",
		assigneeName: "Modern",
		status: "COMPLETED",
	});
	expect(data.get("precedence").assigneeId).toBe("other");
	expect(data.get("soft-trash")).toMatchObject({
		assigneeId: "u",
		assigneeName: "Soft",
		status: "COMPLETED",
		deletedAt: "2026-01-01",
	});
	expect(data.get("tombstone")).toEqual(fixtures[5][1]);
	for (const row of rows.filter((row) => row.id !== "tombstone"))
		expect(JSON.parse(row.data)).not.toHaveProperty("assignedToId");
}
it("quietly canonicalizes task payloads, retains metadata/history and selects the simple assignee index", () => {
	const db = new Database(":memory:");
	try {
		db.function("nrcs_archive_prepare", (_value: unknown) => "");
		db.function("nrcs_archive_terms", (_value: unknown) => "");
		for (const migration of MIGRATIONS.filter(
			(migration) => migration.version < 14,
		))
			db.exec(migration.sql);
		const save = db.prepare(
			"INSERT INTO entities(collection,id,data,position,version,rev,deleted,created_at,updated_at,updated_by) VALUES ('tasks', ?, ?, 9, 7, 23, ?, 'created', 'updated', 'actor')",
		);
		for (const [id, payload, deleted] of fixtures)
			save.run(id, JSON.stringify(payload), deleted);
		db.exec(
			"INSERT INTO entity_history VALUES ('tasks','legacy',1,'{\"assignedToId\":\"historic\",\"status\":\"DONE\"}',NULL,NULL,'old')",
		);
		const before = db
			.prepare(
				"SELECT id, position, version, rev, deleted, created_at, updated_at, updated_by FROM entities ORDER BY id",
			)
			.all();
		const migration = MIGRATIONS.find((migration) => migration.version === 14)!;
		db.exec(migration.sql);
		const rows = db
			.prepare("SELECT id,data FROM entities ORDER BY id")
			.all() as { id: string; data: string }[];
		assertNormalized(rows);
		expect(
			db
				.prepare(
					"SELECT id, position, version, rev, deleted, created_at, updated_at, updated_by FROM entities ORDER BY id",
				)
				.all(),
		).toEqual(before);
		expect(
			JSON.parse(
				(
					db.prepare("SELECT data FROM entity_history").get() as {
						data: string;
					}
				).data,
			),
		).toEqual({ assignedToId: "historic", status: "DONE" });
		db.exec(migration.sql);
		expect(
			db.prepare("SELECT id,data FROM entities ORDER BY id").all(),
		).toEqual(rows);
		const sql = `SELECT id FROM entities WHERE collection = 'tasks' AND deleted = 0 AND NULLIF(json_extract(data, '$.deletedAt'), '') IS NULL AND json_extract(data, '$.assigneeId') = ? ORDER BY id`;
		expect(db.prepare(sql).all("u")).toEqual([
			{ id: "blank" },
			{ id: "canonical" },
			{ id: "legacy" },
		]);
		expect(
			db
				.prepare("EXPLAIN QUERY PLAN " + sql)
				.all("u")
				.map((row: any) => row.detail)
				.join(" "),
		).toContain("idx_tasks_assignee");
	} finally {
		db.close();
	}
});
it.skipIf(!process.env.POSTGRES_TEST_URL)(
	"PostgreSQL quiet migration retains revisions/history and uses the simple index",
	async () => {
		const { randomBytes } = await import("node:crypto");
		const { PostgresDatabase } = await import(
			"../../src/server/postgres/driver"
		);
		const { initializePostgresSchema } = await import(
			"../../src/server/postgres/schema"
		);
		const schema = "madar_assignee_" + randomBytes(8).toString("hex");
		const db = new PostgresDatabase(process.env.POSTGRES_TEST_URL!, { schema });
		try {
			initializePostgresSchema(db);
			db.exec(
				"DROP INDEX idx_tasks_assignee; DELETE FROM schema_migrations WHERE version = 6",
			);
			for (const [id, data, deleted] of fixtures)
				db.query(
					"INSERT INTO entities(collection,id,data,position,version,rev,deleted,created_at,updated_at,updated_by) VALUES ('tasks',$1,$2,9,7,23,$3,'created','updated','actor')",
					[id, JSON.stringify(data), deleted],
				);
			db.exec(
				`INSERT INTO entity_history VALUES ('tasks','legacy',1,'{"assignedToId":"historic","status":"DONE"}',NULL,NULL,'old')`,
			);
			const metadataSql =
				"SELECT id,position,version,rev,deleted,created_at,updated_at,updated_by FROM entities ORDER BY id";
			const before = db.query(metadataSql).rows;
			initializePostgresSchema(db);
			const rows = db.query<{ id: string; data: string }>(
				"SELECT id,data FROM entities ORDER BY id",
			).rows;
			assertNormalized(rows);
			expect(db.query(metadataSql).rows).toEqual(before);
			expect(
				JSON.parse(
					String(db.query("SELECT data FROM entity_history").rows[0].data),
				),
			).toEqual({ assignedToId: "historic", status: "DONE" });
			initializePostgresSchema(db);
			expect(db.query("SELECT id,data FROM entities ORDER BY id").rows).toEqual(
				rows,
			);
			db.exec(
				`INSERT INTO entities(collection,id,data,position,version,rev,deleted,created_at,updated_at) SELECT 'tasks','other-' || n,'{"assigneeId":"other"}',n,1,1,0,'','' FROM generate_series(1,2000) AS n; ANALYZE entities`,
			);
			const sql = `SELECT id FROM entities WHERE collection = 'tasks' AND deleted = 0 AND NULLIF(data::jsonb ->> 'deletedAt', '') IS NULL AND data::jsonb ->> 'assigneeId' = $1 ORDER BY id`;
			expect(db.query(sql, ["u"]).rows).toEqual([
				{ id: "blank" },
				{ id: "canonical" },
				{ id: "legacy" },
			]);
			expect(JSON.stringify(db.query("EXPLAIN " + sql, ["u"]).rows)).toContain(
				"idx_tasks_assignee",
			);
		} finally {
			try {
				db.exec(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
			} finally {
				db.close();
			}
		}
	},
);
it("normalizes raw database task writes so canonical indexed assignment reads retain legacy imports", async () => {
	const { createTestServer } = await import("../helpers");
	const server = await createTestServer();
	try {
		const row = server.db.writeRow(
			"tasks",
			"legacy-import-entry",
			{
				id: "legacy-import-entry",
				title: "Legacy import",
				assignedToId: "legacy-user",
				assignedToName: "Legacy User",
				status: "DONE",
				custom: { retain: true },
			},
			13,
			null,
		);
		expect(row.d).toMatchObject({
			assigneeId: "legacy-user",
			assigneeName: "Legacy User",
			status: "COMPLETED",
			custom: { retain: true },
		});
		expect(row.d).not.toHaveProperty("assignedToId");
		expect(server.db.assignedWorkIds("legacy-user")).toContain(
			"tasks:legacy-import-entry",
		);
	} finally {
		server.close();
	}
});
