import { describe, expect, it } from "vitest";
import { ACADEMY_TRAINING_PATHS } from "../../src/content/academy";
import {
	type AcademyScenario,
	type AcademyTrainingPath,
	filterAcademyTrainingPaths,
	gradeAcademyScenario,
} from "../../src/shared/academyTraining";
import {
	DEFAULT_ROLE_DEFINITIONS,
	evaluatePermission,
} from "../../src/shared/rbac";
import { canOpenScreen } from "../../src/shared/screens";

const scenario: AcademyScenario = {
	id: "synthetic-review",
	title: "مراجعة مصطنعة",
	setup: "موقف غير حقيقي للتدريب.",
	steps: [
		{
			id: "s1",
			prompt: "تحقق",
			options: [
				{ id: "safe", label: "تحقق أولًا" },
				{ id: "unsafe", label: "انشر" },
			],
			correctOptionId: "safe",
			safetyCritical: true,
			feedback: "تحقق قبل النشر.",
			safetyFeedback: "تحقق قبل النشر.",
		},
		{
			id: "s2",
			prompt: "احفظ",
			options: [
				{ id: "save", label: "احفظ المسودة" },
				{ id: "skip", label: "تجاوز" },
			],
			correctOptionId: "save",
			feedback: "احفظ المسودة.",
		},
		{
			id: "s3",
			prompt: "وثّق",
			options: [
				{ id: "note", label: "وثّق المصدر" },
				{ id: "omit", label: "لا توثق" },
			],
			correctOptionId: "note",
			feedback: "وثق المصدر.",
		},
		{
			id: "s4",
			prompt: "أكد",
			options: [
				{ id: "confirm", label: "تأكد من الهدف" },
				{ id: "blind", label: "نفذ مباشرة" },
			],
			correctOptionId: "confirm",
			safetyCritical: true,
			feedback: "تحقق من الهدف.",
			safetyFeedback: "تحقق من الهدف.",
		},
		{
			id: "s5",
			prompt: "سلّم",
			options: [
				{ id: "handoff", label: "سلم السياق" },
				{ id: "close", label: "أغلق" },
			],
			correctOptionId: "handoff",
			feedback: "سلم السياق.",
		},
	],
};

const path: AcademyTrainingPath = {
	id: "reviewer",
	title: "المراجع",
	roleLabel: "المراجع",
	description: "تدريب قائم على صلاحيات المراجعة.",
	requiredPermissions: ["news.review", "news.approve"],
	journey: [
		{ screen: "news", screenLabel: "الأخبار", action: "افتح قائمة المراجعة" },
	],
	scenario,
};

describe("Academy synthetic training", () => {
	it("passes at the published threshold only when every critical safety decision is correct", () => {
		const passing = gradeAcademyScenario(scenario, {
			s1: "safe",
			s2: "save",
			s3: "omit",
			s4: "confirm",
			s5: "handoff",
		});
		expect(passing).toMatchObject({
			answered: 5,
			correct: 4,
			percent: 80,
			criticalMisses: 0,
			passed: true,
		});
		const criticalFailure = gradeAcademyScenario(scenario, {
			s1: "unsafe",
			s2: "save",
			s3: "note",
			s4: "confirm",
			s5: "handoff",
		});
		expect(criticalFailure).toMatchObject({
			correct: 4,
			percent: 80,
			criticalMisses: 1,
			passed: false,
		});
	});

	it("keeps incomplete scenarios in progress rather than passing by a partial score", () => {
		expect(
			gradeAcademyScenario(scenario, { s1: "safe", s4: "confirm" }),
		).toMatchObject({
			answered: 2,
			complete: false,
			passed: false,
		});
	});

	it("shows a path only when all capabilities and all linked screens are allowed", () => {
		const visible = filterAcademyTrainingPaths(
			[path],
			() => true,
			(permission) => ["news.review", "news.approve"].includes(permission),
		);
		expect(visible.map((item) => item.id)).toEqual(["reviewer"]);
		expect(
			filterAcademyTrainingPaths(
				[path],
				() => true,
				() => false,
			),
		).toEqual([]);
		expect(
			filterAcademyTrainingPaths(
				[path],
				(screen) => screen !== "news",
				() => true,
			),
		).toEqual([]);
	});

	it("matches the shipped reporter and system-admin role capabilities", () => {
		const visibleForRole = (
			roleCode:
				| "REPORTER"
				| "QUALITY"
				| "MEDIA"
				| "DIRECTOR"
				| "PRODUCER"
				| "STATION_MANAGER"
				| "SUPER_ADMIN",
		) => {
			const role = DEFAULT_ROLE_DEFINITIONS.find(
				(item) => item.roleCode === roleCode,
			);
			const user = { role: roleCode, isActive: true };
			const has = (permission: string) =>
				evaluatePermission(user, permission, DEFAULT_ROLE_DEFINITIONS);
			return filterAcademyTrainingPaths(
				ACADEMY_TRAINING_PATHS,
				(screen) =>
					canOpenScreen(screen, role, has, roleCode === "SUPER_ADMIN"),
				has,
			).map((path) => path.id);
		};
		expect(visibleForRole("REPORTER")).toEqual(["reporter", "media"]);
		expect(visibleForRole("QUALITY")).toEqual(["reviewer"]);
		expect(visibleForRole("MEDIA")).toEqual(["media"]);
		expect(visibleForRole("DIRECTOR")).toContain("director");
		expect(visibleForRole("PRODUCER")).toContain("producer");
		expect(visibleForRole("STATION_MANAGER")).toContain("manager");
		expect(visibleForRole("SUPER_ADMIN")).toHaveLength(8);
	});
});
