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
	it("resolves legacy department names against current settings and leaves ambiguous or missing membership unassigned", async () => {
		const server = await createTestServer();
		try {
			const settings = server.db.getRow("settings", "singleton")!;
			server.db.writeRow(
				"settings",
				settings.id,
				{
					...settings.d,
					stations: [{ id: "legacy-test", name: "محطة الاختبار" }],
					departments: [
						{ id: "production", name: "الإنتاج" },
						{ id: "montage", name: "المونتاج" },
						{ id: "desk-a", name: "مكتب مشترك" },
						{ id: "desk-b", name: "مكتب مشترك" },
					],
				},
				settings.p,
				null,
			);
			for (const [id, department] of [
				["usr-3", "الإنتاج والبرامج"],
				["usr-4", "المونتاج"],
				["usr-5", ""],
				["usr-6", "مكتب مشترك"],
				["usr-7", "قسم غير معروف"],
			]) {
				const row = server.db.getRow("users", id)!;
				server.db.writeRow(
					"users",
					id,
					{
						...row.d,
						stationId: "legacy-test",
						departmentId: undefined,
						department,
					},
					row.p,
					null,
				);
			}
			const admin = await loginAgent(server.app, "admin@akhbar.tv");
			const query = {
				from: "2026-12-01",
				to: "2026-12-07",
				stationId: "legacy-test",
			};
			const result = (await admin.get(endpoint).query(query).expect(200)).body
				.data;
			expect(
				Object.fromEntries(
					result.users.map((u: { id: string; departmentId: string }) => [
						u.id,
						u.departmentId,
					]),
				),
			).toEqual({
				"usr-3": "production",
				"usr-4": "montage",
				"usr-5": "__none__",
				"usr-6": "__none__",
				"usr-7": "__none__",
			});
			const filtered = (
				await admin
					.get(endpoint)
					.query({ ...query, departmentId: "montage" })
					.expect(200)
			).body.data;
			expect(filtered.users.map((u: { id: string }) => u.id)).toEqual([
				"usr-4",
			]);
			const unassigned = (
				await admin
					.get(endpoint)
					.query({ ...query, departmentId: "__none__" })
					.expect(200)
			).body.data;
			expect(
				unassigned.users.every(
					(u: { department: string }) => u.department === "بلا قسم محدد",
				),
			).toBe(true);
			expect(unassigned.users).toHaveLength(3);
		} finally {
			await server.close();
		}
	});
});
