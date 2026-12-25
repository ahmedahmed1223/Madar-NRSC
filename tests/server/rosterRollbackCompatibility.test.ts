import { describe, expect, it } from "vitest";
import {
	previewRosterCopy,
	type RosterEntry,
	rosterEntryId,
} from "../../src/shared/roster";
import { createTestServer, loginAgent } from "../helpers";

const headers = { "X-NRCS-Client": "web" };
const route = "/api/v1/data/sync";
const date = "2099-01-05";
const baseFields = {
	date,
	stationId: "gaza",
	departmentId: "newsroom",
	shift: "MORNING" as const,
	userId: "usr-3",
	userName: "Test employee",
};
const copied = {
	...baseFields,
	id: rosterEntryId(baseFields),
	startTime: "06:00",
	endTime: "08:00",
	shiftLabel: "Custom first",
	assignmentId: "inherited",
};
const secondFields = {
	...baseFields,
	startTime: "09:00",
	endTime: "11:00",
	shiftLabel: "Custom second",
	assignmentId: "second",
};
const second = { ...secondFields, id: rosterEntryId(secondFields) };

async function fixture(server: Awaited<ReturnType<typeof createTestServer>>) {
	const employee = server.db.getRow("users", baseFields.userId)!;
	server.db.writeRow(
		"users",
		employee.id,
		{ ...employee.d, stationId: "gaza", departmentId: "newsroom" },
		employee.p,
		null,
	);
	const settings = server.db.getRow("settings", "singleton")!;
	server.db.writeRow(
		"settings",
		settings.id,
		{ ...settings.d, defaultTimezone: "Asia/Riyadh" },
		settings.p,
		null,
	);
	const admin = await loginAgent(server.app, "admin@akhbar.tv");
	const worker = await loginAgent(server.app, employee.d.email);
	const sync = async (
		actor: typeof admin,
		entry: RosterEntry,
		baseV?: number,
	) =>
		(
			await actor
				.post(route)
				.set(headers)
				.send({
					ops: [{ c: "roster", id: entry.id, op: "upsert", baseV, d: entry }],
				})
				.expect(200)
		).body.results[0];
	return { admin, worker, sync };
}

describe("Roster rollback compatibility", () => {
	it("repairs only a matching persisted legacy copy on explicit authorized edit, without changing its identity or sibling", async () => {
		const server = await createTestServer();
		try {
			const { admin, worker, sync } = await fixture(server);
			// Shape produced by 9.5 previewRosterCopy: legacy base ID, but retained 9.6 suffix property.
			const original = server.db.writeRow(
				"roster",
				copied.id,
				copied,
				-10,
				null,
			);
			const sibling = server.db.writeRow(
				"roster",
				second.id,
				second,
				-11,
				null,
			);

			expect(
				await sync(worker, { ...copied, notes: "denied" }, original.v),
			).toMatchObject({ ok: false, code: "FORBIDDEN" });
			expect(
				await sync(admin, { ...copied, assignmentId: "forged" }, original.v),
			).toMatchObject({ ok: false });
			expect(
				await sync(admin, { ...copied, stationId: "beirut" }, original.v),
			).toMatchObject({ ok: false });
			expect(
				await sync(admin, { ...copied, endTime: "09:30" }, original.v),
			).toMatchObject({ ok: false });
			const fresh = {
				...copied,
				date: "2099-01-06",
				id: rosterEntryId({ ...baseFields, date: "2099-01-06" }),
			};
			expect(await sync(admin, fresh)).toMatchObject({ ok: false });
			expect(server.db.getRow("roster", fresh.id)).toBeNull();
			expect(server.db.getRow("roster", copied.id)?.d).toEqual(copied);

			expect(
				await sync(
					admin,
					{ ...copied, notes: "confirmed", isLead: true },
					original.v,
				),
			).toMatchObject({ ok: true });
			const repaired = server.db.getRow("roster", copied.id)!;
			const { assignmentId: _, ...expected } = copied;
			expect(repaired.d).toMatchObject({
				...expected,
				userName: server.db.getRow("users", copied.userId)!.d.fullName,
				notes: "confirmed",
				isLead: true,
			});
			expect(repaired.d.assignmentId).toBeUndefined();
			expect(repaired.id).toBe(copied.id);
			expect(server.db.getRow("roster", second.id)).toEqual(sibling);
		} finally {
			server.close();
		}
	});

	it("copies a legacy inherited-suffix row and a genuine split shift without manufacturing an identity", () => {
		const plan = previewRosterCopy([copied, second], date);
		const nextDate = "2099-01-12";
		const baseTargetId = rosterEntryId({ ...baseFields, date: nextDate });
		const suffixTargetId = rosterEntryId({ ...second, date: nextDate });
		expect(plan.copies).toHaveLength(2);
		expect(plan.copies[0]).toMatchObject({
			id: baseTargetId,
			date: nextDate,
			startTime: copied.startTime,
			endTime: copied.endTime,
		});
		expect(plan.copies[0].assignmentId).toBeUndefined();
		expect(plan.copies[1]).toMatchObject({
			id: suffixTargetId,
			assignmentId: second.assignmentId,
			startTime: second.startTime,
			endTime: second.endTime,
		});
		expect(plan.skipped).toEqual([]);
		const complete = previewRosterCopy([copied, second, ...plan.copies], date);
		expect(complete.copies).toEqual([]);
		expect(complete.skipped).toHaveLength(2);
	});

	it("rejects a new ordinary shift overlapping a custom overnight shift through legacy sync but permits nonoverlap", async () => {
		const server = await createTestServer();
		try {
			const { admin, sync } = await fixture(server);
			const overnight = {
				...baseFields,
				date: "2099-01-04",
				shift: "EVENING" as const,
				startTime: "20:00",
				endTime: "07:00",
				shiftLabel: "Custom overnight",
				assignmentId: "overnight",
			};
			const prior = { ...overnight, id: rosterEntryId(overnight) };
			expect(await sync(admin, prior)).toMatchObject({ ok: true });
			const conflict = { ...baseFields, id: rosterEntryId(baseFields) };
			expect(await sync(admin, conflict)).toMatchObject({ ok: false });
			expect(server.db.getRow("roster", conflict.id)).toBeNull();
			const eveningFields = { ...baseFields, shift: "EVENING" as const };
			const evening = { ...eveningFields, id: rosterEntryId(eveningFields) };
			expect(await sync(admin, evening)).toMatchObject({ ok: true });
			expect(server.db.getRow("roster", prior.id)?.d).toMatchObject({
				startTime: "20:00",
				endTime: "07:00",
				assignmentId: "overnight",
			});
		} finally {
			server.close();
		}
	});
});
