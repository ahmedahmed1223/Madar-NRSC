import { describe, expect, it } from "vitest";
import {
	mayReadDepartmentRequest,
	mayHandleDepartmentRequest,
} from "../../src/shared/requestScope";
import type { DeptRequest } from "../../src/shared/production";
const request = {
	id: "r",
	requesterId: "sender",
	departmentId: "montage",
	status: "OPEN",
} as DeptRequest;
const user = { id: "handler", departmentId: "montage", department: "المونتاج" };
const stations = new Set(["main"]);
describe("department request scope", () => {
	it("hides other departments and out of station requests, even for scoped managers", () => {
		expect(
			mayReadDepartmentRequest(
				request,
				{ ...user, departmentId: "newsroom" },
				false,
				stations,
				"main",
			),
		).toBe(false);
		expect(
			mayReadDepartmentRequest(request, user, false, stations, "remote"),
		).toBe(false);
		expect(
			mayReadDepartmentRequest(request, user, true, stations, "remote"),
		).toBe(false);
		expect(
			mayReadDepartmentRequest(
				request,
				{ ...user, id: "sender" },
				false,
				stations,
				"remote",
			),
		).toBe(true);
	});
	it("does not let a colleague take or finish another named persons request", () => {
		const named = { ...request, addressedToId: "named" };
		expect(mayReadDepartmentRequest(named, user, false, stations, "main")).toBe(
			false,
		);
		expect(
			mayHandleDepartmentRequest(named, user, false, stations, "main"),
		).toBe(false);
		expect(
			mayHandleDepartmentRequest(
				{ ...request, status: "ACCEPTED", assigneeId: "named" },
				user,
				false,
				stations,
				"main",
			),
		).toBe(false);
		expect(
			mayHandleDepartmentRequest(named, user, true, stations, "main"),
		).toBe(true);
	});
});
