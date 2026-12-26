import { describe, expect, it } from "vitest";
import { createTestServer, loginAgent } from "../helpers";

const endpoint = "/api/v1/reports/user-usage";
describe("user usage report", () => {
	it("counts historical successful logins, distinct active days and current scope without exposing raw logs", async () => {
		const server = await createTestServer();
		try {
			const settings = server.db.getRow("settings", "singleton")!;
			server.db.writeRow(
				"settings",
				settings.id,
				{
					...settings.d,
					defaultTimezone: "UTC",
					stations: [
						{ id: "gaza", name: "غزة" },
						{ id: "beirut", name: "بيروت" },
					],
				},
				settings.p,
				null,
			);
			const u = server.db.getRow("users", "usr-4")!;
			server.db.writeRow(
				"users",
				u.id,
				{
					...u.d,
					fullName: "موظف-أ",
					stationId: "gaza",
					departmentId: "production",
					lastLogin: "2026-12-20T12:00:00.000Z",
				},
				u.p,
				null,
			);
			const outside = server.db.getRow("users", "usr-3")!;
			server.db.writeRow(
				"users",
				outside.id,
				{
					...outside.d,
					fullName: "خارج-النطاق",
					stationId: "beirut",
					departmentId: "production",
				},
				outside.p,
				null,
			);
			for (const [id, userId, actionType, timestamp] of [
				["test-login-1", "usr-4", "LOGIN", "2026-12-01T10:00:00.000Z"],
				["test-login-2", "usr-4", "LOGIN", "2026-12-01T11:00:00.000Z"],
				[
					"test-login-fail",
					"usr-4",
					"LOGIN_FAILED",
					"2026-12-02T11:00:00.000Z",
				],
				["test-login-out", "usr-3", "LOGIN", "2026-12-02T11:00:00.000Z"],
			])
				server.db.writeRow(
					"auditLogs",
					id,
					{
						id,
						userId,
						actionType,
						timestamp,
						details: "private-log",
						ipAddress: "127.0.0.99",
					},
					0,
					null,
				);
			for (const [id, userId, timestamp] of [
				["act-1", "usr-4", "2026-12-01T10:00:00.000Z"],
				["act-2", "usr-4", "2026-12-01T11:00:00.000Z"],
				["act-3", "usr-4", "2026-12-02T10:00:00.000Z"],
				["act-out", "usr-3", "2026-12-02T10:00:00.000Z"],
			])
				server.db.writeRow(
					"activityLogs",
					id,
					{
						id,
						userId,
						timestamp,
						entityType: "NEWS",
						entityTitle: "private-material",
					},
					0,
					null,
				);
			const admin = await loginAgent(server.app, "admin@akhbar.tv");
			const other = await loginAgent(server.app, "journalist@akhbar.tv");
			const query = {
				from: "2026-12-01",
				to: "2026-12-07",
				stationId: "gaza",
				departmentId: "production",
			};
			const r = await admin
				.get(endpoint)
				.query(query)
				.expect(200)
				.expect("Cache-Control", "no-store");
			const data = r.body.data;
			expect(data.users).toEqual([
				expect.objectContaining({
					id: "usr-4",
					name: "موظف-أ",
					loggedIn: true,
					activityCount: 3,
					activityDays: 2,
				}),
			]);
			expect(data.users[0].lastLoginInPeriod).toBe("2026-12-01T11:00:00.000Z");
			expect(JSON.stringify(data)).not.toContain("private-material");
			expect(JSON.stringify(data)).not.toContain("private-log");
			expect(JSON.stringify(data)).not.toContain("127.0.0.99");
			expect(JSON.stringify(data.users)).not.toContain("خارج-النطاق");
			await other.get(endpoint).query(query).expect(403);
			await admin
				.get(endpoint)
				.query({ ...query, from: "2026-02-30" })
				.expect(400);
			await admin
				.get(endpoint)
				.query({ ...query, stationId: "forbidden-or-unknown" })
				.expect(403);
			await admin
				.get(endpoint)
				.query({ ...query, from: "2024-01-01" })
				.expect(400);
		} finally {
			await server.close();
		}
	});
});
