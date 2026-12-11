export interface AcademyScenarioChoice {
	id: string;
	label: string;
}

export interface AcademyScenarioStep {
	id: string;
	prompt: string;
	options: readonly AcademyScenarioChoice[];
	correctOptionId: string;
	safetyCritical?: boolean;
	feedback: string;
	safetyFeedback?: string;
}

export interface AcademyScenario {
	id: string;
	title: string;
	setup: string;
	steps: readonly AcademyScenarioStep[];
}

export interface AcademyJourneyStep {
	screen: string;
	screenLabel: string;
	action: string;
	permission?: string;
}

export interface AcademyTrainingPath {
	id: string;
	title: string;
	roleLabel: string;
	description: string;
	requiredPermissions: readonly string[];
	journey: readonly AcademyJourneyStep[];
	scenario: AcademyScenario;
}

export interface AcademyScenarioGrade {
	total: number;
	answered: number;
	correct: number;
	percent: number;
	criticalMisses: number;
	complete: boolean;
	passed: boolean;
}

export const ACADEMY_PASS_PERCENT = 80;

export function gradeAcademyScenario(
	scenario: AcademyScenario,
	answers: Readonly<Record<string, string | undefined>>,
): AcademyScenarioGrade {
	const total = scenario.steps.length;
	let answered = 0;
	let correct = 0;
	let criticalMisses = 0;
	for (const step of scenario.steps) {
		const answer = answers[step.id];
		if (!step.options.some((option) => option.id === answer)) continue;
		answered += 1;
		if (answer === step.correctOptionId) correct += 1;
		else if (step.safetyCritical) criticalMisses += 1;
	}
	const complete = total > 0 && answered === total;
	const percent = total === 0 ? 0 : Math.round((correct / total) * 100);
	return {
		total,
		answered,
		correct,
		percent,
		criticalMisses,
		complete,
		passed: complete && percent >= ACADEMY_PASS_PERCENT && criticalMisses === 0,
	};
}

/** The curriculum is capability-gated and every linked screen is checked independently. */
export function filterAcademyTrainingPaths<T extends AcademyTrainingPath>(
	paths: readonly T[],
	canOpenScreen: (screen: string) => boolean,
	hasPermission: (permission: string) => boolean,
): T[] {
	return paths.filter(
		(path) =>
			path.requiredPermissions.every(hasPermission) &&
			path.journey.every(
				(step) =>
					canOpenScreen(step.screen) &&
					(!step.permission || hasPermission(step.permission)),
			),
	);
}
