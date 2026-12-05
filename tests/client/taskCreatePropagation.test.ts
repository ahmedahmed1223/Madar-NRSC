import { afterEach, expect, it, vi } from "vitest";
vi.mock("../../src/services/domains/storeContext", async (importOriginal) => ({
	...(await importOriginal<object>()),
	getStored: () => [],
	setStored: vi.fn(),
}));
vi.mock("../../src/shared/assignmentScope", () => ({
	assignmentScope: () => ({ errorFor: () => null }),
}));
import { apiService } from "../../src/services/api";
import { RbacService } from "../../src/services/rbacService";
import type { User } from "../../src/types";
afterEach(() => vi.restoreAllMocks());
it("preserves scheduling and customization through the normal new-task entry point", () => {
	const user = { id: "u", fullName: "User", role: "ADMIN" } as User;
	vi.spyOn(apiService, "getUsers").mockReturnValue([user]);
	vi.spyOn(apiService, "getSettings").mockReturnValue({} as never);
	vi.spyOn(apiService, "logActivity").mockImplementation(() => undefined);
	vi.spyOn(RbacService, "hasPermission").mockReturnValue(true);
	const draft = {
		title: "Recurring",
		recurrence: { frequency: "WEEKLY" as const, until: "2027-01-01" },
		dependsOnTaskIds: ["predecessor"],
		categoryId: "technical",
		customFieldValues: { detail: "retain me" },
		checklist: [{ id: "check", text: "check", done: false }],
	};
	const saved = apiService.saveTask(draft, user);
	expect(saved).toMatchObject(draft);
});

it("allows explicitly enabled self-creation while retaining the assigned-only restriction", () => {
	const user = { id: "self", fullName: "Self", role: "JOURNALIST" } as User;
	vi.spyOn(apiService, "getUsers").mockReturnValue([user]);
	vi.spyOn(apiService, "getSettings").mockReturnValue({
		taskWorkflow: { allowAssigneeCreateOwn: true },
	} as never);
	vi.spyOn(apiService, "logActivity").mockImplementation(() => undefined);
	vi.spyOn(RbacService, "leadsDepartment").mockReturnValue(false);
	const permissions = vi
		.spyOn(RbacService, "hasPermission")
		.mockImplementation((_user, permission) => permission === "tasks.view");
	expect(apiService.saveTask({ title: "My own task" }, user)).toMatchObject({
		title: "My own task",
		assigneeId: "self",
	});
	permissions.mockImplementation((_user, permission) =>
		["tasks.view", "work.assigned_only"].includes(permission),
	);
	expect(() => apiService.saveTask({ title: "Not permitted" }, user)).toThrow();
});

it("keeps an assignment offered to a department unassigned until someone claims it", () => {
	const user = { id: "u", fullName: "User", role: "ADMIN" } as User;
	vi.spyOn(apiService, "getUsers").mockReturnValue([user]);
	vi.spyOn(apiService, "getSettings").mockReturnValue({
		taskWorkflow: { allowSelfClaim: true },
	} as never);
	vi.spyOn(apiService, "logActivity").mockImplementation(() => undefined);
	vi.spyOn(RbacService, "hasPermission").mockReturnValue(true);
	const saved = apiService.saveTask({
		title: "Department assignment",
		assigneeId: undefined,
		departmentId: "production",
	}, user);
	expect(saved).toMatchObject({ departmentId: "production" });
	expect(saved.assigneeId).toBeUndefined();
	expect(saved.assigneeName).toBeUndefined();
});
