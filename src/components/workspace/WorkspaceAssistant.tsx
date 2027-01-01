import { ChevronDown, CircleHelp } from "lucide-react";
import { StationFacts, StationQuestions } from "./AssistantStationChecks";
import { AssistantReport } from "./AssistantReport";
import { personalReportQuestion, teamReportQuestion } from "../../shared/assistantReportQuery";
import { useEffect, useId, useRef, useState } from "react";
import { dataStore } from "../../services/dataStore";
import { TASK_STATUS_OPTIONS } from "../../services/taskBoard";
import {
	askWorkspaceAssistant,
	observeWorkspaceAssistantInvalidation,
	type WorkspaceAnswer,
	type WorkspaceAssistantFailure,
	workspaceAssistantAvailable,
	workspaceAssistantFailure,
} from "../../services/workspaceAssistant";
import type { HandoverSummaryDate } from "../../shared/assistantHandoverSummary";
import { durationWords } from "../../shared/bulletinReadiness";
import { appLocale, formatDay, zoneOptions } from "../../shared/dateFormat";
import { shiftName } from "../../shared/roster";
import { taskWorkloadForecastReasons } from "../../shared/taskWorkloadForecast";

const name = "مساعد مساحة العمل";
const taskQuestion = "مهامي اليوم";
const bulletinQuestion = "ما الذي ينقص هذه النشرة؟";
const handoverQuestion = "لخّص تسليم الوردية";
const achievementQuestion = "جهّز مسودة إنجاز";
const managementWaitQuestion = "ملخص انتظار المهام";
const episodePlanQuestion = "لخص خطة الحلقة";
const queueStageLabels = {
	TODO: "مطلوبة",
	IN_REVIEW: "قيد المراجعة",
	BLOCKED: "متوقفة",
} as const;
const handoverDateLabels: Record<HandoverSummaryDate["kind"], string> = {
	event: "تاريخ الحدث",
	published: "تاريخ النشر المسجّل",
	"scheduled-publication": "موعد النشر المجدول",
	air: "موعد البث",
	due: "موعد الاستحقاق",
};
const messages: Record<WorkspaceAssistantFailure, string> = {
	forbidden: "المصدر غير متاح لحسابك.",
	stale:
		"تغيّرت بيانات مساحة العمل أو الاتصال. اطلب الإجابة مجددًا للتحقق من المصدر.",
	disabled: "لم يعد المساعد مفعّلًا على هذا الخادم.",
	"rate-limited": "بلغت الحد المؤقت للطلبات. جرّب بعد دقيقة.",
	connection: "تعذّر الاتصال بالخادم. جرّب مرة أخرى.",
	request: "تعذّر الحصول على نتيجة. جرّب مرة أخرى.",
};
const secondary =
	"inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-60";
const sourceLink =
	"inline-flex min-h-11 items-center font-semibold text-blue-700 break-words underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700";

function SourceTime({ value, label }: { value?: string; label: string }) {
	if (!value) return null;
	const instant = new Date(value);
	if (!Number.isFinite(instant.getTime())) return null;
	return (
		<span className="text-sm text-slate-700">
			{label}:{" "}
			<time dateTime={value}>
				{instant.toLocaleString(appLocale(), {
					...zoneOptions(),
					dateStyle: "short",
					timeStyle: "medium",
				})}
			</time>
		</span>
	);
}

function Facts({
	answer,
	onNavigate,
	onChooseTemplate,
}: {
	answer: WorkspaceAnswer;
	onNavigate: (path: string) => void;
	onChooseTemplate: (id: string) => void;
}) {
	const link = (path: string, title: string) => (
		<a
			href={path}
			className={sourceLink}
			onClick={(event) => {
				if (
					event.button !== 0 ||
					event.metaKey ||
					event.ctrlKey ||
					event.shiftKey ||
					event.altKey
				)
					return;
				event.preventDefault();
				onNavigate(path);
			}}
		>
			{title}
		</a>
	);
	switch (answer.kind) {
		case "assistant-report":
			return <AssistantReport answer={answer} onNavigate={onNavigate} />;
		case "my-tasks-today":
			return (
				<>
					<p className="text-sm text-slate-700">
						{formatDay(answer.day)} · <bdi dir="ltr">{answer.timeZone}</bdi>
					</p>
					{answer.tasks.length > 0 ? (
						<ul className="divide-y divide-slate-200">
							{answer.tasks.map((task) => (
								<li
									key={task.id}
									className="flex flex-wrap items-center justify-between gap-x-3 py-1 text-sm"
								>
									<span className="grid">
										{link(task.path, task.title)}
										<SourceTime
											label="آخر حدث مسجّل للمهمة"
											value={task.recordedAt}
										/>
									</span>
									<span className="text-slate-700">
										<span
											className={
												task.when === "overdue"
													? "font-semibold text-amber-800"
													: "font-semibold"
											}
										>
											{task.when === "overdue" ? "متأخرة" : "مستحقة اليوم"}
										</span>
										{" · "}
										{TASK_STATUS_OPTIONS.find(
											(option) => option.value === task.status,
										)?.label || "حالة غير محددة"}
									</span>
								</li>
							))}
						</ul>
					) : answer.complete ? (
						<p className="text-sm text-slate-700">
							لا توجد مهام مسندة إليك مستحقة اليوم أو متأخرة.
						</p>
					) : null}
					{!answer.complete && (
						<p className="text-sm text-slate-700">
							النتيجة جزئية.{" "}
							{link("/tasks", "افتح قائمة المهام لمراجعة الباقي")}
						</p>
					)}
				</>
			);
		case "handover-summary":
			return (
				<section aria-label="ملخص الوردية" className="space-y-3">
					<div className="flex flex-wrap items-center gap-x-3">
						{link(answer.source.path, answer.source.title)}
						<SourceTime label="نُشر التسليم" value={answer.source.publishedAt} />
					</div>
					<dl className="grid gap-2 text-sm text-slate-700 sm:grid-cols-2">
						{answer.source.sourceDate && (
							<div>
								<dt className="font-semibold">الوردية المسلّمة</dt>
								<dd>
									{formatDay(answer.source.sourceDate)} ·{" "}
									{shiftName(answer.source.sourceShift)}
								</dd>
							</div>
						)}
						<div>
							<dt className="font-semibold">الوردية المستلمة</dt>
							<dd>
								{formatDay(answer.source.recipientDate)} ·{" "}
								{shiftName(answer.source.recipientShift)}
							</dd>
						</div>
					</dl>
					{answer.source.note && (
						<p className="whitespace-pre-wrap break-words text-sm text-slate-800">
							{answer.source.note}
						</p>
					)}
					<h3 className="text-sm font-bold text-slate-900">
						مراجع التسليم المتاحة لك
					</h3>
					{answer.source.references.length ? (
						<ul className="divide-y divide-slate-200">
							{answer.source.references.map((reference) => (
								<li
									key={reference.collection + ":" + reference.id}
									className="min-w-0 pb-2 text-sm"
								>
									{reference.path
										? link(reference.path, reference.title)
										: reference.title}
									{reference.dates?.map((date) =>
										date.precision === "instant" ? (
											<div key={date.kind}>
												<SourceTime
													label={handoverDateLabels[date.kind]}
													value={date.value}
												/>
											</div>
										) : (
											<div key={date.kind} className="text-slate-700">
												{handoverDateLabels[date.kind]}
												{" · "}
												<time dateTime={date.value}>
													{formatDay(date.value)}
												</time>
											</div>
										),
									)}
									{reference.followUp && (
										<p className="font-semibold text-amber-800">
											{reference.followUp === "blocked"
												? "متعطل ويحتاج إلى متابعة"
												: "موعد الاستحقاق غير مسجّل"}
										</p>
									)}
								</li>
							))}
						</ul>
					) : (
						<p className="text-sm text-slate-700">
							لا توجد مراجع متاحة في هذا التسليم لحسابك.
						</p>
					)}
				</section>
			);
		case "achievement-template-required":
			return (
				<div className="space-y-2 text-sm text-slate-700">
					<p className="font-semibold">اختر نموذج المعاينة</p>
					<p className="break-words">
						{answer.source.title} · {formatDay(answer.workDate)}
					</p>
					<div className="flex flex-wrap gap-2">
						{answer.templates.map((template) => (
							<button
								key={template.id}
								type="button"
								className={secondary}
								onClick={() => onChooseTemplate(template.id)}
							>
								{template.title}
							</button>
						))}
					</div>
				</div>
			);
		case "achievement-preview":
			return (
				<div className="min-w-0 space-y-2 text-sm text-slate-700">
					<h3 className="text-base font-bold text-slate-900">
						معاينة مسودة إنجاز
					</h3>
					<p>
						لم تُحفظ هذه المسودة. إكمال المهمة مسجّل بالفعل؛ استخدم سجل العمل فقط
						لإضافة تفاصيل جديدة.
					</p>
					<dl className="grid gap-2">
						<div>
							<dt className="font-semibold">المهمة المرتبطة</dt>
							<dd className="break-words">
								{link(answer.source.path, answer.source.title)}
							</dd>
							<dd>
								<SourceTime
									label="الإكمال المسجّل"
									value={answer.source.completedAt}
								/>
							</dd>
						</div>
						<div>
							<dt className="font-semibold">تاريخ العمل</dt>
							<dd>{formatDay(answer.workDate)}</dd>
						</div>
						<div>
							<dt className="font-semibold">النموذج</dt>
							<dd>{answer.template.title}</dd>
						</div>
						{answer.prefilledTitle && (
							<div>
								<dt className="font-semibold">عنوان الإنجاز المقترح</dt>
								<dd className="break-words">{answer.prefilledTitle}</dd>
							</div>
						)}
					</dl>
					{answer.missingFields.length > 0 && (
						<div>
							<p className="font-semibold">حقول تحتاج إلى استكمال</p>
							<ul className="list-inside list-disc">
								{answer.missingFields.map((label, index) => (
									<li key={label + index}>{label}</li>
								))}
							</ul>
						</div>
					)}
					{answer.validationIssue && answer.missingFields.length === 0 && (
						<p>{answer.validationIssue}</p>
					)}
					<p>لا تُنقل هذه المعاينة تلقائيًا إلى السجل.</p>
					{link("/work-log", "فتح سجل العمل")}
				</div>
			);
		case "achievement-blocked":
			return (
				<p className="text-sm text-slate-700">
					{answer.reason === "date"
						? answer.message
						: "لا يوجد إكمال مؤكّد قابل للربط لهذه المهمة. لم يُسجّل أي إنجاز."}
				</p>
			);
		case "bulletin-readiness":
			return (
				<div className="min-w-0 space-y-3 text-sm text-slate-700">
					<h3 className="text-base font-bold text-slate-900">جاهزية النشرة</h3>
					<p>
						تعرض النتيجة الفقرات المحفوظة ومصادرها المتاحة لحسابك فقط. للمراجعة
						فقط، ولا يُعدّ اعتمادًا للبث.
					</p>
					<dl className="grid gap-2 border-y border-slate-200 py-2 sm:grid-cols-2">
						<div>
							<dt className="font-semibold">التقدير الأساسي للفقرات المتاحة</dt>
							<dd className="tabular-nums">
								{durationWords(answer.timing.estimatedSeconds)}
							</dd>
						</div>
						<div>
							<dt className="font-semibold">المدة المخططة للنشرة</dt>
							<dd className="tabular-nums">
								{durationWords(answer.timing.plannedSeconds)}
							</dd>
						</div>
					</dl>
					{answer.issues.length ? (
						<ul
							className="divide-y divide-slate-200"
							aria-label="ملاحظات الفقرات المتاحة"
						>
							{answer.issues.map((issue) => (
								<li
									key={`${issue.severity}:${issue.code}:${issue.message}`}
									className="flex flex-wrap items-baseline gap-x-2 py-2"
								>
									<span
										className={
											issue.severity === "blocker"
												? "font-semibold text-rose-700"
												: "font-semibold text-amber-800"
										}
									>
										{issue.severity === "blocker" ? "مانع" : "تنبيه"}
									</span>
									<span className="break-words">{issue.message}</span>
									{issue.count > 1 && (
										<span className="tabular-nums">({issue.count})</span>
									)}
								</li>
							))}
						</ul>
					) : (
						<p>
							{answer.visibleStoryCount
								? "لم تظهر نواقص في الفقرات والمصادر المتاحة."
								: "لا توجد فقرات مدرجة ومتاحة لحسابك."}
						</p>
					)}
					{link(
						answer.source.path,
						`فتح لوحة الجاهزية: ${answer.source.title}`,
					)}
					<SourceTime
						label="آخر تحديث للنشرة"
						value={answer.source.updatedAt}
					/>
				</div>
			);
		case "management-task-wait":
			return (
				<section aria-label="مؤشرات انتظار المهام" className="space-y-3 text-sm text-slate-700">
					<div className="flex flex-wrap items-center gap-x-3">
						{link(answer.source.path, `تقرير انتظار المهام · ${answer.source.stationName}`)}
						<span>فترة عينة التوقع: <time dateTime={answer.source.from}>{formatDay(answer.source.from)}</time> – <time dateTime={answer.source.to}>{formatDay(answer.source.to)}</time></span>
						<bdi dir="ltr">{answer.source.timeZone}</bdi>
					</div>
					<SourceTime label="وقت القياس" value={answer.measuredAt} />
					<p>مؤشرات الانتظار التالية لقطة عند وقت القياس أعلاه. {answer.definition.label}: {answer.definition.note}</p>
					<dl className="grid gap-2 sm:grid-cols-3">
						{(Object.keys(queueStageLabels) as (keyof typeof queueStageLabels)[]).map((stage) => {
							const bucket = answer.byStage[stage];
							return <div key={stage} className="rounded-lg border border-slate-200 p-3">
								<dt className="font-semibold">{queueStageLabels[stage]}</dt>
								<dd>المهام: {bucket.total} · المعلوم: {bucket.known} · غير المعلوم: {bucket.unknown}</dd>
								<dd>p50: {bucket.p50Seconds === null ? "غير متاح" : durationWords(bucket.p50Seconds)} · p95: {bucket.p95Seconds === null ? "غير متاح" : durationWords(bucket.p95Seconds)}</dd>
							</div>;
						})}
					</dl>
					<div className="rounded-lg border border-blue-200 bg-blue-50 p-3">
						<h3 className="font-bold">توقع عبء المحطة · ليس قياسًا محققًا</h3>
						{answer.forecast.status === "observed" ? (
							<p>من {formatDay(answer.forecast.window.from)} إلى {formatDay(answer.forecast.window.to)}، يتراوح عدد المهام المفتوحة المتوقع بعد {answer.forecast.horizonDays} أيام بين {answer.forecast.projectedOpenTasks.minimum} و{answer.forecast.projectedOpenTasks.maximum}، استنادًا إلى {answer.forecast.sample.incomingTasks} مهمة واردة و{answer.forecast.sample.completedTasks} إتمام موثق. العدد المفتوح الآن: {answer.forecast.currentOpenTasks}.</p>
						) : (
							<>
								<p>{taskWorkloadForecastReasons[answer.forecast.reason] || "العينة غير كافية."}</p>
								{answer.forecast.reason !== "invalid-thresholds" && <p>
									يتطلّب التوقع {answer.forecast.minimumSample.incomingTasks} مهمة واردة و{answer.forecast.minimumSample.completedTasks} إتمامًا و{answer.forecast.minimumSample.activeDays} أيام نشاط.
									{answer.forecast.sample && <> يتوفر {answer.forecast.sample.incomingTasks} مهمة واردة و{answer.forecast.sample.completedTasks} إتمامًا.</>}
								</p>}
							</>
						)}
						<p className="mt-1">{answer.forecastNote}</p>
					</div>
				</section>
			);
		case "episode-plan":
			return (
				<section aria-label="ملخص خطة الحلقة" className="space-y-3 text-sm text-slate-700">
					<div className="flex flex-wrap items-center gap-3">
						{link(answer.source.path, `فتح الحلقة: ${answer.source.title}`)}
						<span>نسخة الخطة {answer.source.revision}</span>
						<SourceTime label="آخر حفظ" value={answer.source.updatedAt} />
					</div>
					{answer.source.programTitle && <p>البرنامج: {answer.source.programTitle}</p>}
					{Object.entries({ "فكرة الحلقة": answer.brief.idea, "الزاوية": answer.brief.angle, "الرسالة": answer.brief.message, "الجمهور": answer.brief.audience, "المصادر": answer.brief.sources }).filter(([, value]) => value).map(([label, value]) => <div key={label} className="rounded-lg border border-slate-200 p-3"><h3 className="font-semibold">{label}</h3><p className="whitespace-pre-wrap">{value}</p></div>)}
					{answer.topics.length > 0 && <div><h3 className="font-semibold">المحاور</h3><ul className="list-disc ps-5">{answer.topics.map((topic) => <li key={topic.id}>{topic.title}{topic.angle ? ` — ${topic.angle}` : ""}</li>)}</ul></div>}
					{answer.questions.length > 0 && <div><h3 className="font-semibold">الأسئلة المحفوظة</h3><ul className="list-disc ps-5">{answer.questions.map((question) => <li key={question.id}>{question.text}</li>)}</ul></div>}
					{answer.guestSuggestions.length > 0 && <div><h3 className="font-semibold">ضيوف مرتبطون بمحاور الخطة</h3><ul className="list-disc ps-5">{answer.guestSuggestions.map((suggestion, index) => <li key={`${suggestion.topicId}-${suggestion.guestId}-${index}`}>{suggestion.guestName} — {suggestion.topicTitle}{suggestion.jobTitle ? ` · ${suggestion.jobTitle}` : ""}</li>)}</ul></div>}
					{!answer.guestKnowledgeAvailable && <p>لا تتوفر صلاحية قراءة دليل الضيوف؛ أُخفيت تفاصيل الضيوف والأسئلة المرتبطة بهم.</p>}
					<p className="rounded-lg bg-slate-50 p-3">{answer.limitation}</p>
				</section>
			);
		case "context-required":
			return (
				<p className="text-sm text-slate-700">
					{answer.intent === "episode-plan"
						? "افتح الحلقة المحفوظة أولًا لعرض ملخص خطتها ضمن صلاحياتك."
						: answer.intent === "achievement-draft"
						? "افتح مهمة مكتملة ومسندة إليك أولًا لإعداد معاينة الإنجاز."
						: answer.intent === "bulletin-readiness"
							? "افتح النشرة أولًا واطلب فحص الجاهزية من داخلها."
							: answer.intent === "management-task-wait"
								? "لا توجد محطة مرتبطة بحسابك لعرض مؤشرات الانتظار."
								: "افتح تسليم وردية منشورًا أولًا، ثم اطلب ملخصه من داخل التسليم."}
				</p>
			);
		case "guide-results":
			return (
				<ul className="divide-y divide-slate-200" aria-label="نتائج الدليل">
					{answer.matches.map((source) => (
						<li className="space-y-1 py-2 text-sm" key={source.id}>
							{link(source.path, source.title)}
							<p className="break-words text-slate-700">{source.text}</p>
						</li>
					))}
				</ul>
			);
		case "guide-query-required":
			return (
				<p className="text-sm text-slate-700">
					اكتب موضوعًا بعد كلمة «دليل»، مثل «دليل التحقق بخطوتين».
				</p>
			);
		case "guide-no-results":
			return (
				<p className="text-sm text-slate-700">
					لم أجد نتيجة في الدليل المتاح لحسابك. جرّب كلمات أبسط.
				</p>
			);
		case "unsupported":
			return (
				<p className="text-sm text-slate-700">
					هذا السؤال غير مدعوم بعد. جرّب أحد الأسئلة المقترحة.
				</p>
			);
	}
}

/** Render only with confirmed server capability. Context IDs must come from authorized loaded rows. */
export function WorkspaceAssistant({
	handoverId,
	bulletinId,
	episodeId,
	taskId,
	showTaskSuggestion = true,
	showManagementSuggestion = false,
	onNavigate,
}: {
	handoverId?: string;
	bulletinId?: string;
	episodeId?: string;
	taskId?: string;
	showTaskSuggestion?: boolean;
	showManagementSuggestion?: boolean;
	onNavigate: (path: string) => void;
}) {
	const region = useId();
	const inputId = useId();
	const input = useRef<HTMLInputElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	const pendingRequest = useRef<AbortController | null>(null);
	const displayedFacts = useRef(false);
	const [available, setAvailable] = useState(false);
	const [open, setOpen] = useState(false);
	const [question, setQuestion] = useState("");
	const [working, setWorking] = useState(false);
	const [answer, setAnswer] = useState<WorkspaceAnswer | null>(null);
	const [failure, setFailure] = useState<WorkspaceAssistantFailure>();

	useEffect(() => {
		let check: AbortController | undefined;
		const refresh = async () => {
			check?.abort();
			const current = new AbortController();
			check = current;
			const enabled = await workspaceAssistantAvailable(current.signal);
			if (!current.signal.aborted) setAvailable(enabled);
		};
		void refresh();
		window.addEventListener("online", refresh);
		return () => {
			check?.abort();
			pendingRequest.current?.abort();
			window.removeEventListener("online", refresh);
		};
	}, []);

	useEffect(() => {
		const invalidate = () => {
			if (!pendingRequest.current && !displayedFacts.current) return;
			pendingRequest.current?.abort();
			pendingRequest.current = null;
			displayedFacts.current = false;
			setAnswer(null);
			setWorking(false);
			setFailure("stale");
		};
		const stop = observeWorkspaceAssistantInvalidation(
			(listener) => dataStore.subscribe(listener),
			invalidate,
		);
		window.addEventListener("offline", invalidate);
		return () => {
			stop();
			window.removeEventListener("offline", invalidate);
		};
	}, []);

	useEffect(() => {
		if (open && available) input.current?.focus();
	}, [open, available]);

	function close() {
		pendingRequest.current?.abort();
		pendingRequest.current = null;
		setWorking(false);
		displayedFacts.current = false;
		setAnswer(null);
		setFailure(undefined);
		setQuestion("");
		setOpen(false);
		trigger.current?.focus();
	}

	async function ask(value: string, templateId?: string) {
		const trimmed = value.trim();
		if (!available || !trimmed || pendingRequest.current) return;
		const controller = new AbortController();
		pendingRequest.current = controller;
		setQuestion(trimmed);
		setWorking(true);
		setFailure(undefined);
		displayedFacts.current = false;
		setAnswer(null);
		try {
			const result = await askWorkspaceAssistant(
				trimmed,
				{ handoverId, bulletinId, episodeId, taskId, templateId },
				controller.signal,
			);
			if (!controller.signal.aborted && pendingRequest.current === controller) {
				displayedFacts.current = true;
				setAnswer(result);
			}
		} catch (error) {
			if (controller.signal.aborted) return;
			const reason = workspaceAssistantFailure(error);
			setFailure(reason);
			if (reason === "disabled") setAvailable(false);
		} finally {
			if (pendingRequest.current === controller) {
				pendingRequest.current = null;
				setWorking(false);
			}
		}
	}

	if (!available && !open) return null;
	const suggested = episodeId
		? episodePlanQuestion
		: handoverId
		? handoverQuestion
		: bulletinId
			? bulletinQuestion
			: taskId
				? achievementQuestion
				: taskQuestion;
	return (
		<div className="min-w-0 pb-3">
			<button
				ref={trigger}
				type="button"
				className={secondary}
				aria-expanded={open}
				aria-controls={open ? region : undefined}
				onClick={() => (open ? close() : setOpen(true))}
			>
				<CircleHelp size={18} aria-hidden="true" />
				{name}
				<ChevronDown
					size={14}
					className={open ? "rotate-180" : ""}
					aria-hidden="true"
				/>
			</button>
			{open && (
				<section
					id={region}
					aria-label={name}
					onKeyDown={(event) => {
						if (event.key === "Escape") {
							event.preventDefault();
							event.stopPropagation();
							close();
						}
					}}
					className="mt-2 max-w-2xl space-y-3 rounded-lg border border-slate-200 bg-white p-4 text-slate-900"
				>
					{available && (
						<>
							<p className="text-sm text-slate-700">
								يعرض معلومات من مدار ضمن صلاحياتك، ولا يغيّر أي سجل.
							</p>
							<form
								className="space-y-2"
								onSubmit={(event) => {
									event.preventDefault();
									void ask(question);
								}}
							>
								<label
									className="block text-sm font-semibold"
									htmlFor={inputId}
								>
									سؤالك
								</label>
								<div className="flex flex-col gap-2 sm:flex-row">
									<input
										ref={input}
										id={inputId}
										value={question}
										maxLength={160}
										onChange={(event) => setQuestion(event.target.value)}
										className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
									/>
									<button
										type="submit"
										className="min-h-11 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-60"
										disabled={!question.trim() || working}
									>
										عرض الإجابة
									</button>
								</div>
							</form>
							<StationQuestions busy={working} ask={value => void ask(value)} />
							<div className="flex flex-wrap gap-2">
								{!handoverId && !bulletinId && !taskId && !episodeId && <>
									{showTaskSuggestion && <button type="button" className={secondary} disabled={working} onClick={() => void ask(personalReportQuestion)}>{personalReportQuestion}</button>}
									{showManagementSuggestion && <button type="button" className={secondary} disabled={working} onClick={() => void ask(teamReportQuestion)}>{teamReportQuestion}</button>}
								</>}
								{showManagementSuggestion && !handoverId && !bulletinId && !taskId && (
									<button type="button" className={secondary} disabled={working} onClick={() => void ask(managementWaitQuestion)}>
										{managementWaitQuestion}
									</button>
								)}
								{(episodeId || handoverId || bulletinId || taskId || showTaskSuggestion) && (
									<button
										type="button"
										className={secondary}
										disabled={working}
										onClick={() => void ask(suggested)}
									>
										{suggested}
									</button>
								)}
								<button
									type="button"
									className={secondary}
									disabled={working}
									onClick={() => {
										setQuestion("دليل ");
										displayedFacts.current = false;
										setAnswer(null);
										setFailure(undefined);
										input.current?.focus();
									}}
								>
									ابحث في الدليل
								</button>
							</div>
						</>
					)}
					<div
						role="status"
						className={working ? "text-sm text-slate-700" : "sr-only"}
					>
						{working
							? "جارٍ جلب المعلومات…"
							: answer
								? "أصبحت النتيجة متاحة."
								: ""}
					</div>
					{failure && (
						<p role="alert" className="text-sm font-semibold text-slate-800">
							{messages[failure]}
						</p>
					)}
					{answer && (
						<div className="space-y-2 border-t border-slate-200 pt-3">
							<StationFacts answer={answer} onNavigate={path => { close(); onNavigate(path); }} />
							<Facts
								answer={answer}
								onChooseTemplate={(id) => {
									void ask(achievementQuestion, id);
								}}
								onNavigate={(path) => {
									close();
									onNavigate(path);
								}}
							/>
						</div>
					)}
				</section>
			)}
		</div>
	);
}
