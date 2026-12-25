import { describe, expect, it } from "vitest";
import type { RosterCenterResponse } from "../../src/shared/rosterCenter";
import { createTestServer, loginAgent } from "../helpers";

const route = "/api/v1/roster-center";
const headers = { "X-NRCS-Client": "web" };
const from = "2099-01-05";
const to = from;

async function fixture(server: Awaited<ReturnType<typeof createTestServer>>) {
	const admin = await loginAgent(server.app, "admin@akhbar.tv");
	const first = server.db.getRow("users", "usr-3")!;
	const second = server.db.getRow("users", "usr-2")!;
	const scope = { stationId: "gaza", departmentId: first.d.departmentId };
	const memberA = { ...first.d, ...scope };
	const memberB = { ...second.d, ...scope };
	server.db.writeRow("users", first.id, memberA, first.p, null);
	server.db.writeRow("users", second.id, memberB, second.p, null);
	const worker = await loginAgent(server.app, memberB.email);
	const window = { ...scope, from, to };
	await admin
		.put(route + "/policy")
		.set(headers)
		.send({
			...scope,
			policy: {
				mode: "fixed",
				workingDays: [0, 1, 2, 3, 4, 5, 6],
				restDays: [],
				minCoverage: 2,
				minCoverageByShift: { MORNING: 2 },
				delegateUserIds: [],
			},
		})
		.expect(200);
	const entry = (userId: string, userName: string) => ({
		...scope,
		date: from,
		shift: "MORNING",
		userId,
		userName,
		id: [from, scope.departmentId, "MORNING", userId].join(":"),
	});
	const confirmed = entry(first.id, memberA.fullName);
	server.db.writeRow("roster", confirmed.id, confirmed, -10, null);
	const proposed = entry(second.id, memberB.fullName);
	const read = async () =>
		(await admin.get(route).query(window).expect(200))
			.body as RosterCenterResponse;
	const save = async (revision: number, entries: (typeof proposed)[]) =>
		admin
			.put(route + "/draft")
			.set(headers)
			.send({ ...window, revision, entries })
			.expect(200);
	const publish = (revision: number) =>
		admin
			.post(route + "/publish")
			.set(headers)
			.send({ ...window, revision });
	const myShifts = async () =>
		(await worker.get("/api/v1/my-roster").query({ from, to }).expect(200)).body
			.shifts;
	return { admin, worker, proposed, read, save, publish, myShifts };
}

const morning = (count: number) =>
	expect.objectContaining({
		date: from,
		shiftId: "MORNING",
		planned: count,
		available: count,
		minimum: 2,
	});
const day = (count: number) => ({
	date: from,
	planned: count,
	available: count,
	minimum: 2,
});

function expectConfirmed(response: RosterCenterResponse, count: number) {
	expect(response.coverage).toEqual([day(count)]);
	expect(response.periodCoverage).toContainEqual(morning(count));
	expect(response.report).toMatchObject({
		plannedHours: count * 8,
		actualHours: null,
	});
}

describe("Roster center confirmed and forecast coverage", () => {
	it("maintains confirmed shortage until successful publication and never shows a draft on an employee schedule", async () => {
		const server = await createTestServer();
		try {
			const { read, save, publish, proposed, myShifts } = await fixture(server);
			const initial = await read();
			expectConfirmed(initial, 1);
			expect(await myShifts()).toEqual([]);

			await save(0, [proposed]);
			const draft = await read();
			expectConfirmed(draft, 1);
			expect(draft.forecast?.coverage).toEqual([day(2)]);
			expect(draft.forecast?.periodCoverage).toContainEqual(morning(2));
			expect(await myShifts()).toEqual([]);
			expect(server.db.getRow("roster", proposed.id)).toBeNull();

			await save(1, []);
			const discarded = await read();
			expectConfirmed(discarded, 1);
			expect(discarded.forecast).toBeNull();
			await publish(2).expect(409);
			expect(await myShifts()).toEqual([]);

			await save(2, [proposed]);
			await publish(3).expect(200);
			const published = await read();
			expectConfirmed(published, 2);
			expect(published.forecast).toBeNull();
			expect(await myShifts()).toContainEqual(
				expect.objectContaining({ id: proposed.id }),
			);
		} finally {
			server.close();
		}
	});

	it("does not forecast a saved draft that became blocked by approved leave", async () => {
		const server = await createTestServer();
		try {
			const { admin, worker, read, save, publish, proposed, myShifts } =
				await fixture(server);
			await save(0, [proposed]);
			const leave = (
				await worker
					.post("/api/v1/roster-leaves")
					.set(headers)
					.send({ from, to, type: "ANNUAL" })
					.expect(201)
			).body;
			await admin
				.patch("/api/v1/roster-leaves/" + leave.id)
				.set(headers)
				.send({ action: "APPROVE" })
				.expect(200);
			const blocked = await read();
			expectConfirmed(blocked, 1);
			expect(blocked.conflicts).toContainEqual(
				expect.objectContaining({ kind: "leave", entryId: proposed.id }),
			);
			expect(blocked.forecast).toBeNull();
			await publish(1).expect(409);
			expectConfirmed(await read(), 1);
			expect(await myShifts()).toEqual([]);
		} finally {
			server.close();
		}
	});
});
