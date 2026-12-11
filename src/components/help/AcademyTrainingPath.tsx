import {
	ArrowUpRight,
	BadgeCheck,
	CheckCircle2,
	ShieldAlert,
} from "lucide-react";
import { useState } from "react";
import { navigateTo } from "../../services/uiEvents";
import type { AcademyTrainingPath } from "../../shared/academyTraining";
import { gradeAcademyScenario } from "../../shared/academyTraining";

export function AcademyTrainingPath({ path }: { path: AcademyTrainingPath }) {
	const [answers, setAnswers] = useState<Record<string, string>>({});
	const [reviewed, setReviewed] = useState(false);
	const grade = gradeAcademyScenario(path.scenario, answers);
	const missedSafety = path.scenario.steps.filter(
		(step) => step.safetyCritical && answers[step.id] !== step.correctOptionId,
	);

	return (
		<details className="group rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
			<summary className="flex min-h-12 cursor-pointer list-none flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg px-4 py-3 focus-visible:outline-2 focus-visible:outline-blue-600 group-open:border-b group-open:border-slate-200 dark:text-slate-100 dark:group-open:border-slate-700">
				<span className="inline-flex min-w-0 items-center gap-2 font-semibold">
					<BadgeCheck
						size={18}
						className="shrink-0 text-blue-700 dark:text-blue-300"
						aria-hidden="true"
					/>
					<span>{path.title}</span>
				</span>
				<span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-200">
					{path.roleLabel}
				</span>
			</summary>
			<div className="space-y-5 px-4 py-4">
				<p className="max-w-prose text-sm leading-relaxed text-slate-700 dark:text-slate-300">
					{path.description}
				</p>
				<div>
					<h2 className="mb-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
						مسارك داخل مدار
					</h2>
					<ol className="space-y-2">
						{path.journey.map((step, index) => (
							<li
								key={`${step.screen}-${index}`}
								className="flex min-w-0 items-start gap-3 rounded-lg bg-slate-50 p-3 dark:bg-slate-800"
							>
								<span
									className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-blue-100 text-xs font-semibold text-blue-800 dark:bg-blue-950 dark:text-blue-200"
									aria-hidden="true"
								>
									{index + 1}
								</span>
								<div className="min-w-0 flex-1">
									<p className="m-0 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
										{step.action}
									</p>
									<button
										type="button"
										className="mt-2 inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-blue-700 underline underline-offset-4 dark:text-blue-300"
										aria-label={`فتح ${step.screenLabel}`}
										onClick={() => navigateTo.emit(`/${step.screen}`)}
									>
										{step.screenLabel}
										<ArrowUpRight size={15} aria-hidden="true" />
									</button>
								</div>
							</li>
						))}
					</ol>
				</div>
				<section
					aria-labelledby={`academy-scenario-${path.id}`}
					className="border-t border-slate-200 pt-4 dark:border-slate-700"
				>
					<h2
						id={`academy-scenario-${path.id}`}
						className="m-0 text-base font-semibold text-slate-900 dark:text-slate-100"
					>
						{path.scenario.title}
					</h2>
					<p className="mt-1 max-w-prose text-sm leading-relaxed text-slate-700 dark:text-slate-300">
						{path.scenario.setup}
					</p>
					<p className="mt-2 inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-200">
						<ShieldAlert size={14} aria-hidden="true" /> محاكاة بلا بيانات أو
						تغييرات حقيقية
					</p>
					<form
						className="mt-4 space-y-4"
						onSubmit={(event) => {
							event.preventDefault();
							setReviewed(true);
						}}
					>
						{path.scenario.steps.map((step, index) => (
							<fieldset
								key={step.id}
								className="min-w-0 space-y-2 border-b border-slate-100 pb-4 last:border-0 dark:border-slate-800"
							>
								<legend className="pb-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
									{index + 1}. {step.prompt}
									{step.safetyCritical && (
										<span className="ms-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200">
											نقطة سلامة
										</span>
									)}
								</legend>
								<div className="space-y-1.5">
									{step.options.map((option) => (
										<label
											key={option.id}
											className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-slate-200 px-3 py-2 text-sm leading-relaxed text-slate-800 has-checked:border-blue-600 has-checked:bg-blue-50 dark:border-slate-700 dark:text-slate-200 dark:has-checked:bg-blue-950"
										>
											<input
												type="radio"
												name={`academy-${path.id}-${step.id}`}
												value={option.id}
												className="mt-1 shrink-0 accent-blue-600"
												checked={answers[step.id] === option.id}
												onChange={() => {
													setAnswers((current) => ({
														...current,
														[step.id]: option.id,
													}));
													setReviewed(false);
												}}
											/>
											<span>{option.label}</span>
										</label>
									))}
								</div>
								{reviewed && answers[step.id] && (
									<p
										className={`mb-0 text-xs leading-relaxed ${answers[step.id] === step.correctOptionId ? "text-emerald-800 dark:text-emerald-200" : "text-amber-900 dark:text-amber-200"}`}
									>
										{answers[step.id] === step.correctOptionId
											? "صحيح. "
											: "راجع القرار. "}
										{step.feedback}
									</p>
								)}
							</fieldset>
						))}
						<div className="flex flex-wrap items-center gap-2">
							<button
								type="submit"
								disabled={grade.answered === 0}
								className="min-h-11 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
							>
								مراجعة نتيجة المحاكاة
							</button>
							{grade.answered > 0 && (
								<span className="text-xs text-slate-600 dark:text-slate-300">
									أُجيب عن {grade.answered} من {grade.total}
								</span>
							)}
						</div>
					</form>
					{reviewed && (
						<div
							role="status"
							aria-live="polite"
							className={`mt-3 rounded-lg border p-3 text-sm ${grade.passed ? "border-emerald-300 bg-emerald-50 text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-100" : "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100"}`}
						>
							<p className="m-0 flex items-center gap-2 font-semibold">
								{grade.passed ? (
									<CheckCircle2 size={17} aria-hidden="true" />
								) : (
									<ShieldAlert size={17} aria-hidden="true" />
								)}
								{grade.passed
									? "اجتزت المحاكاة"
									: grade.complete
										? "لم تجتز المحاكاة بعد"
										: "أكمل خطوات المحاكاة أولًا"}
							</p>
							<p className="mb-0 mt-1">
								النتيجة {grade.correct} من {grade.total} ({grade.percent}٪).
								معيار الاجتياز ٨٠٪ مع اجتياز جميع نقاط السلامة.
							</p>
							{grade.criticalMisses > 0 && (
								<ul className="mb-0 mt-2 list-inside list-disc">
									{missedSafety.map((step) => (
										<li key={step.id}>{step.safetyFeedback}</li>
									))}
								</ul>
							)}
							{grade.complete &&
								!grade.passed &&
								grade.criticalMisses === 0 && (
									<p className="mb-0 mt-1">
										راجع التغذية الراجعة داخل الرحلة ثم أعد المحاولة.
									</p>
								)}
							<button
								type="button"
								className="mt-2 inline-flex min-h-11 items-center gap-2 rounded-lg border border-current px-3 text-sm font-semibold"
								onClick={() => {
									setAnswers({});
									setReviewed(false);
								}}
							>
								إعادة المحاكاة
							</button>
						</div>
					)}
				</section>
			</div>
		</details>
	);
}
