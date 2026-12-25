import { describe, expect, it } from "vitest";
import { type RosterEntry, rosterEntryId } from "../../src/shared/roster";
import { createTestServer, loginAgent } from "../helpers";

const route = "/api/v1/data/sync";
const headers = { "X-NRCS-Client": "web" };
const day = "2099-01-05";
const scope = { stationId: "gaza", departmentId: "newsroom" };

async function fixture(server: Awaited<ReturnType<typeof createTestServer>>) {
	const employee = server.db.getRow("users", "usr-3")!;
	const manager = server.db.getRow("users", "usr-2")!;
	server.db.writeRow(
		"users",
		employee.id,
		{ ...employee.d, ...scope },
		employee.p,
		null,
	);
	server.db.writeRow(
		"users",
		manager.id,
		{
			...manager.d,
			...scope,
			role: "STATION_MANAGER",
			customRoleId: undefined,
			customPermissions: [],
			stationScopeIds: ["gaza"],
		},
		manager.p,
		null,
	);
	const actor = await loginAgent(server.app, manager.d.email);
	const entry = (overrides: Partial<RosterEntry> = {}): RosterEntry => {
		const fields = {
			...scope,
			date: day,
			shift: "MORNING" as const,
			userId: employee.id,
			userName: employee.d.fullName,
			...overrides,
		};
		return { ...fields, id: rosterEntryId(fields) };
	};
	const sync = async (row: RosterEntry, baseV?: number) =>
		(
			await actor
				.post(route)
				.set(headers)
				.send({
					ops: [{ c: "roster", op: "upsert", id: row.id, d: row, baseV }],
				})
				.expect(200)
		).body.results[0];
	const remove = async (id: string, baseV: number) =>
		(
			await actor
				.post(route)
				.set(headers)
				.send({
					ops: [{ c: "roster", op: "delete", id, baseV }],
				})
				.expect(200)
		).body.results[0];
	return { entry, sync, remove };
}

describe("Roster station integrity on legacy sync", () => {
	it("refuses transfer of a genuine split assignment to another station but permits same-station note edits", async () => {
		const server = await createTestServer();
		try {
			const { entry, sync } = await fixture(server);
			const split = entry({
				assignmentId: "a",
				shiftLabel: "First",
				startTime: "06:00",
				endTime: "08:00",
			});
			const sibling = entry({
				assignmentId: "b",
				shiftLabel: "Second",
				startTime: "09:00",
				endTime: "11:00",
			});
			const row = server.db.writeRow("roster", split.id, split, -10, null);
			const other = server.db.writeRow(
				"roster",
				sibling.id,
				sibling,
				-11,
				null,
			);
			expect(
				await sync({ ...split, stationId: "beirut" }, row.v),
			).toMatchObject({ ok: false });
			expect(
				await sync({ ...split, stationId: undefined }, row.v),
			).toMatchObject({ ok: false });
			expect(server.db.getRow("roster", split.id)).toEqual(row);
			expect(
				await sync({ ...split, notes: "same station" }, row.v),
			).toMatchObject({ ok: true });
			expect(server.db.getRow("roster", split.id)?.d).toMatchObject({
				stationId: "gaza",
				assignmentId: "a",
				notes: "same station",
			});
			expect(server.db.getRow("roster", sibling.id)).toEqual(other);
		} finally {
			server.close();
		}
	});

	it("rejects forged station on ordinary creation and removal on update, while preserving stationless legacy rows", async () => {
		const server = await createTestServer();
		try {
			const { entry, sync } = await fixture(server);
			const forged = entry({ stationId: "beirut" });
			expect(await sync(forged)).toMatchObject({ ok: false });
			expect(server.db.getRow("roster", forged.id)).toBeNull();
			const legitimate = entry();
			expect(await sync(legitimate)).toMatchObject({ ok: true });
			const saved = server.db.getRow("roster", legitimate.id)!;
			expect(
				await sync({ ...legitimate, stationId: undefined }, saved.v),
			).toMatchObject({ ok: false });
			expect(server.db.getRow("roster", legitimate.id)).toEqual(saved);
			const old = entry({ stationId: undefined, date: "2099-01-06" });
			expect(await sync(old)).toMatchObject({ ok: true });
			const oldSaved = server.db.getRow("roster", old.id)!;
			expect(
				await sync({ ...old, notes: "legacy note" }, oldSaved.v),
			).toMatchObject({ ok: true });
			const after = server.db.getRow("roster", old.id)!;
			expect(after.d.stationId).toBeUndefined();
			expect(after.d.notes).toBe("legacy note");
		} finally {
			server.close();
		}
	});

	it("checks stored station scope even where the employee currently belongs to the manager's station", async () => {
		const server = await createTestServer();
		try {
			const { entry, sync, remove } = await fixture(server);
			const historical = entry({
				stationId: "beirut",
				date: "2099-01-07",
				assignmentId: "old",
				shiftLabel: "Historical",
				startTime: "06:00",
				endTime: "08:00",
			});
			const row = server.db.writeRow(
				"roster",
				historical.id,
				historical,
				-10,
				null,
			);
			expect(
				await sync({ ...historical, notes: "outside" }, row.v),
			).toMatchObject({ ok: false });
			expect(await remove(historical.id, row.v)).toMatchObject({ ok: false });
			expect(server.db.getRow("roster", historical.id)).toEqual(row);
		} finally {
			server.close();
		}
	});
	it("keeps a historical station for a manager allowed both stations but denies a manager scoped only to the old station after transfer", async () => {
		const server = await createTestServer();
		try {
			const { entry, sync, remove } = await fixture(server);
			const historical = entry({
				assignmentId: "transfer",
				shiftLabel: "Historical",
				startTime: "06:00",
				endTime: "08:00",
			});
			const row = server.db.writeRow(
				"roster",
				historical.id,
				historical,
				-10,
				null,
			);
			const employee = server.db.getRow("users", historical.userId)!;
			server.db.writeRow(
				"users",
				employee.id,
				{ ...employee.d, stationId: "beirut" },
				employee.p,
				null,
			);
			expect(
				await sync({ ...historical, notes: "old-only" }, row.v),
			).toMatchObject({ ok: false });
			expect(await remove(historical.id, row.v)).toMatchObject({ ok: false });
			expect(server.db.getRow("roster", historical.id)).toEqual(row);

			const both = await loginAgent(server.app, "admin@akhbar.tv");
			const snapshot = (await both.get("/api/v1/data").expect(200)).body
				.collections.roster;
			expect(snapshot).toContainEqual(
				expect.objectContaining({ id: historical.id }),
			);
			const edit = await both
				.post(route)
				.set(headers)
				.send({
					ops: [
						{
							c: "roster",
							op: "upsert",
							id: historical.id,
							baseV: row.v,
							d: { ...historical, notes: "coordinated" },
						},
					],
				})
				.expect(200);
			expect(edit.body.results[0]).toMatchObject({ ok: true });
			const preserved = server.db.getRow("roster", historical.id)!;
			expect(preserved.d).toMatchObject({
				stationId: "gaza",
				assignmentId: "transfer",
				notes: "coordinated",
			});
			const move = await both
				.post(route)
				.set(headers)
				.send({
					ops: [
						{
							c: "roster",
							op: "upsert",
							id: historical.id,
							baseV: preserved.v,
							d: { ...preserved.d, stationId: "beirut" },
						},
					],
				})
				.expect(200);
			expect(move.body.results[0]).toMatchObject({ ok: false });
			expect(server.db.getRow("roster", historical.id)).toEqual(preserved);
		} finally {
			server.close();
		}
	});
});
