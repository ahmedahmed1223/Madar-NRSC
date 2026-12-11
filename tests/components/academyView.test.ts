import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AcademyView } from "../../src/components/help/AcademyView";

vi.mock("../../src/services/rbacService", () => ({
	RbacService: {
		canOpenScreen: (user: { academyScreens?: string[] }, screen: string) =>
			user.academyScreens?.includes(screen) ?? false,
		hasPermission: (
			user: { academyPermissions?: string[] },
			permission: string,
		) => user.academyPermissions?.includes(permission) ?? false,
	},
}));

vi.mock("../../src/services/uiEvents", () => ({
	navigateTo: { emit: vi.fn() },
}));

type AcademyTestUser = {
	id: string;
	name: string;
	username: string;
	role: string;
	isActive: boolean;
	academyScreens: string[];
	academyPermissions: string[];
};

const user = (permissions: string[], screens: string[] = []) =>
	({
		id: "training-user",
		name: "متدرب",
		username: "trainee",
		role: "REPORTER",
		isActive: true,
		academyScreens: screens,
		academyPermissions: permissions,
	}) as AcademyTestUser;

const htmlFor = (account: AcademyTestUser) =>
	renderToStaticMarkup(
		React.createElement(AcademyView, { currentUser: account as never }),
	);

describe("AcademyView capability-based journeys", () => {
	beforeEach(() => vi.clearAllMocks());

	it("shows only paths whose required permissions and actual linked screens are allowed", () => {
		const html = htmlFor(
			user(
				["news.create", "cards.work", "media.upload", "media.view"],
				["news", "cards", "media"],
			),
		);
		expect(html).toContain("رحلة المراسل");
		expect(html).not.toContain("رحلة المراجع");
		expect(html).not.toContain("رحلة المدير");
		expect(html).not.toContain("رحلة مسؤول النظام");
	});

	it("requires every route and management capability before showing the system-admin path", () => {
		const permissions = [
			"system.settings",
			"system.database_manage",
			"users.manage_roles_permissions",
			"audit.view",
		];
		const allowed = htmlFor(
			user(permissions, ["users", "settings", "tests", "audit"]),
		);
		expect(allowed).toContain("رحلة مسؤول النظام");
		const missingDiagnosticScreen = htmlFor(
			user(permissions, ["users", "settings", "audit"]),
		);
		expect(missingDiagnosticScreen).not.toContain("رحلة مسؤول النظام");
	});

	it("keeps the existing safe short exercises available without enabling write actions", () => {
		const html = htmlFor(user(["cards.work"], ["cards"]));
		expect(html).toContain("استلام العمل في بداية المناوبة");
		expect(html).toContain("تستخدم الأكاديمية مواقف مصطنعة");
		expect(html).not.toContain("حفظ التقدم");
		expect(html).not.toContain("إرسال إلى البث");
	});
});
