import { GregorianDateField } from '../common/GregorianDateReadback';
import { useState } from "react";
import type { EditorialTask, User } from "../../types";
import { apiService } from "../../services/api";
import { dataStore } from "../../services/dataStore";
import { RbacService } from "../../services/rbacService";
import { useLiveData } from "../../hooks/useLiveData";
import { useCompleteCollections, CollectionCompletenessNotice } from "../../hooks/useCompleteCollections";
import {
	approvalQueue,
	orderDecisions,
	type ApprovalQueueItem,
} from "../../shared/approvalQueue";
import { assignedWorkOnly, taskAssigneeId } from "../../shared/assignedWork";
import { departmentsOf, departmentWorkScope } from "../../shared/departments";
import { fromLocalInputValue } from "../../shared/dates";
import { transitionDenial } from "../../shared/newsWorkflow";
import {
	canActOnStep,
	nextApprovalStep,
	plainText,
} from "../../shared/bulletins";
import { StoryEditor } from "../bulletins/StoryEditor";
import { Modal } from "../common/Modal";
import { when } from "../cards/cardUi";
import { stepStartError } from "../../shared/cardExecution";
const button =
	"min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold disabled:opacity-50";
const names = {
	task: "مراجعة مهمة",
	step: "مخرجات خطوة",
	deadline: "موعد بديل",
	news: "اعتماد خبر",
};
export function ApprovalsPanel({ currentUser }: { currentUser: User }) {
	useLiveData(
		[
			"tasks",
			"productionCards",
			"requests",
			"news",
			"bulletins",
			"bulletinStories",
			"settings",
			"users",
		],
		30_000,
	);
	const [selected, setSelected] = useState<ApprovalQueueItem | null>(null);
	const [selectedStory, setSelectedStory] = useState<string | null>(null);
	const [note, setNote] = useState("");
	const [due, setDue] = useState("");
	const [query, setQuery] = useState("");
	const [kind, setKind] = useState("");
	const [impact, setImpact] = useState(false);
	const [busy, setBusy] = useState(false);
	const [feedback, setFeedback] = useState("");
	const can = (permission: string) =>
		RbacService.hasPermission(currentUser, permission);
	const canOpen = (screen: string) =>
		RbacService.canOpenScreen(currentUser, screen);
	const completeness = useCompleteCollections([
		...(canOpen("tasks") ? ["tasks" as const] : []),
		...(canOpen("cards") ? ["productionCards" as const] : []),
		...(canOpen("requests") ? ["requests" as const] : []),
		...(canOpen("bulletins") ? ["bulletins" as const, "bulletinStories" as const] : []),
	]);
	const settings = apiService.getSettings();
	const scope = departmentWorkScope(currentUser.id, departmentsOf(settings));
	const scopedManager =
		!assignedWorkOnly(can) &&
		scope.led.length > 0 &&
		!["ADMIN", "SUPER_ADMIN"].includes(currentUser.role);
	const teamIds = new Set(
		apiService
			.getUsers()
			.filter((user) => scope.departmentFor(user))
			.map((user) => user.id),
	);
	const canManageTask = (task: EditorialTask) =>
		scopedManager
			? teamIds.has(taskAssigneeId(task) || "")
			: !assignedWorkOnly(can) && can("tasks.create_assign");
	const data = {
		tasks: canOpen("tasks") ? apiService.getTasks() : [],
		cards: canOpen("cards") ? apiService.getCards() : [],
		requests: canOpen("requests") ? apiService.getRequests() : [],
		news: canOpen("news") ? apiService.getNews() : [],
	};
	const items = approvalQueue(data, {
		userId: currentUser.id,
		canOpen,
		can,
		canManageTask,
	});
	const currentItem = items.find((i) => i.key === selected?.key);
	const item = currentItem ?? (busy ? selected : null);
	const actor = {
		id: currentUser.id,
		canApprove: can("bulletins.approve"),
		canEdit: can("bulletins.edit"),
		role: currentUser.role,
	};
	const bulletins = canOpen("bulletins") ? apiService.getBulletins() : [];
	const stories = canOpen("bulletins")
		? apiService.getBulletinStories().filter((story) => {
				const bulletin = bulletins.find((b) => b.id === story.bulletinId);
				const next = bulletin && nextApprovalStep(bulletin, story);
				return (
					!story.deletedAt &&
					story.status === "READY" &&
					!!bulletin &&
					!!next &&
					canActOnStep(next, bulletin, actor)
				);
			})
		: [];
	const story = stories.find((s) => s.id === selectedStory);
	const bulletin = story && bulletins.find((b) => b.id === story.bulletinId);
	const filtered = items.filter(
		(i) =>
			(!kind || i.kind === kind) &&
			(!query || i.title.includes(query) || i.preview.includes(query)),
	);
	const filteredStories = stories.filter(
		(s) =>
			(!kind || kind === "bulletin") &&
			(!query || s.slug.includes(query) || s.script.includes(query)),
	);
	const now = Date.now();
	const decisions = orderDecisions([
		...filtered.map(entry => ({ entry, story: undefined, air: Infinity, requestedAt: entry.requestedAt })),
		...filteredStories.map(story => {
			const show = bulletins.find(value => value.id === story.bulletinId);
			const at = show && Date.parse(fromLocalInputValue(`${show.date}T${show.startTime}`, apiService.getSettings().defaultTimezone));
			return { story, entry: undefined, air: at && at >= now ? at : Infinity, requestedAt: story.updatedAt || story.createdAt };
		}),
	], impact);
	const news =
		item?.kind === "news" ? data.news.find((n) => n.id === item.id) : undefined;
	const approveDenied = news
		? news.aiAssisted ? "افتح الخبر لمراجعة النص ومصادره قبل الاعتماد" : transitionDenial(can, currentUser.id, news, "APPROVED")
		: null;
	const decide = async (approve: boolean) => {
		if (busy || !currentItem || !item || apiService.getCurrentUser().id !== currentUser.id)
			return;
		if (!approve && !note.trim()) {
			setFeedback("اذكر سبب الإعادة أو الرفض.");
			return;
		}
		setBusy(true);
		setFeedback("");
		try {
			let collection: "tasks" | "productionCards" | "requests" | "news";
			if (item.kind === "task") {
				const task = apiService.getTasks().find((t) => t.id === item.id);
				if (!task || task.status !== "IN_REVIEW" || !canManageTask(task))
					throw new Error("تغيّرت حالة المهمة أو صلاحية مراجعتها.");
				apiService.saveTask(
					{
						id: task.id,
						status: approve ? "COMPLETED" : "IN_PROGRESS",
						...(!approve || note.trim()
							? {
									deliveryNote: [
										task.deliveryNote,
										`${approve ? "ملاحظة المراجعة" : "أُعيدت للتعديل"}: ${note.trim()}`,
									]
										.filter(Boolean)
										.join("\n"),
								}
							: {}),
					},
					currentUser,
				);
				collection = "tasks";
			} else if (item.kind === "step") {
				const card = apiService.getCards().find((c) => c.id === item.id);
				const step = card?.steps.find((s) => s.id === item.stepId);
				if (
					!card ||
					!step ||
					step.status !== "IN_REVIEW" ||
					step.reviewerId !== currentUser.id
				)
					throw new Error("تغيّرت مراجعة الخطوة.");
				if (approve) {
					const blocker = stepStartError(card, { ...step, status: "DONE" });
					if (blocker) throw new Error(blocker);
					apiService.updateCardStep(card.id, step.id, { status: "DONE" });
				} else {
					const dueAt = fromLocalInputValue(due, settings.defaultTimezone);
					if (!dueAt) throw new Error("اختر موعد التسليم الجديد.");
					apiService.sendBackCardStep(
						card.id,
						step.id,
						note.trim(),
						undefined,
						dueAt,
					);
				}
				collection = "productionCards";
			} else if (item.kind === "deadline") {
				const request = apiService.getRequests().find((r) => r.id === item.id);
				if (!request?.proposedDueAt || request.requesterId !== currentUser.id)
					throw new Error("لم يعد الموعد المقترح متاحًا.");
				apiService.updateRequest(request.id, {
					...(approve ? { dueAt: request.proposedDueAt } : {}),
					proposedDueAt: null,
					...(note.trim()
						? {
								details: [request.details, `قرار الموعد: ${note.trim()}`]
									.filter(Boolean)
									.join("\n"),
							}
						: {}),
				});
				collection = "requests";
			} else {
				const current = apiService.getNews().find((n) => n.id === item.id);
				const status = approve ? "APPROVED" : "NEEDS_REVISION";
				const denial = transitionDenial(can, currentUser.id, current, status);
				if (denial) throw new Error(denial);
				apiService.updateNewsStatus(item.id, status, currentUser, note.trim());
				collection = "news";
			}
			const result = await dataStore.awaitWrite(collection, item.id);
			if (!result.ok)
				throw new Error(result.message || "لم يؤكد الخادم القرار بعد.");
			setSelected(null);
			setFeedback(approve ? "حُفظ قرار الاعتماد." : "حُفظت الإعادة مع الملاحظة.");
		} catch (error) {
			setFeedback(error instanceof Error ? error.message : "تعذر حفظ القرار.");
		} finally {
			setBusy(false);
		}
	};
	const open = (entry: ApprovalQueueItem) => {
		if (busy) return;
		setSelected(entry);
		setNote("");
		setDue("");
		setFeedback("");
	};
	return (
		<section className="space-y-4 p-3" aria-label="قائمة الاعتمادات">
			<CollectionCompletenessNotice state={completeness} label="قائمة الاعتمادات" />
			<header>
				<h1 className="text-xl font-bold">الاعتمادات بانتظار قراري</h1>
				<p className="text-sm text-slate-600">
					مراجعاتك المسموح بها من المهام والتكليفات والطلبات والأخبار وقصص
					النشرات.
				</p>
			</header>
			<div className="flex flex-wrap gap-2">
				<input
					className={`${button} bg-white`}
					aria-label="بحث في الاعتمادات"
					placeholder="بحث بالعنوان أو المخرجات"
					value={query}
					onChange={(e) => setQuery(e.target.value)}
				/>
				<select
					className={`${button} bg-white`}
					aria-label="نوع الاعتماد"
					value={kind}
					onChange={(e) => setKind(e.target.value)}
				>
					<option value="">كل الأنواع</option>
					{Object.entries(names).map(([id, label]) => (
						<option key={id} value={id}>
							{label}
						</option>
					))}
					<option value="bulletin">قصة نشرة</option>
				</select>
				<button type="button" className={button} aria-pressed={impact} onClick={() => setImpact(value => !value)}>
					{impact ? 'العودة إلى الطلب الأقدم أولًا' : 'الأقرب إلى البث أولًا'}
				</button>
			</div>
			{feedback && (
				<p role="status" className="text-sm">
					{feedback}
				</p>
			)}
			<p className="text-sm text-slate-500">
				{filtered.length + filteredStories.length} بانتظار القرار
			</p>
			<ul className="space-y-2">
				{decisions.map(({ entry, story: s, air }) => entry ? (
					<li
						key={entry.key}
						className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3"
					>
						<div>
							<p className="font-bold">{entry.title}</p>
							<p className="text-xs text-slate-500">
								{names[entry.kind]} {entry.assignee && `· ${entry.assignee}`}{" "}
								{entry.dueAt && `· ${when(entry.dueAt)}`}
							</p>
						</div>
						<button
							type="button"
							className={button}
							disabled={busy}
							onClick={() => open(entry)}
						>
							معاينة واتخاذ القرار
						</button>
					</li>
				) : (
					<li
						key={s.id}
						className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3"
					>
						<div>
							<p className="font-bold">{s.slug}</p>
							{impact && Number.isFinite(air) && <p className="text-xs font-bold text-blue-700">تُبث النشرة بعد {Math.ceil((air - now) / 60000)} دقيقة</p>}
							<p className="text-xs text-slate-500">
								قصة نشرة · {bulletins.find((b) => b.id === s.bulletinId)?.title}
							</p>
						</div>
						<button
							type="button"
							className={button}
							disabled={busy}
							onClick={() => setSelectedStory(s.id)}
						>
							معاينة واعتماد القصة
						</button>
					</li>
				))}
			</ul>
			{item && (
				<Modal
					isOpen
					onClose={() => {
						if (!busy) setSelected(null);
					}}
					title={item.title}
					maxWidth="4xl"
				>
					<div className="space-y-4">
						<p className="text-xs text-slate-500">{names[item.kind]}</p>
						<div className="max-h-80 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-sm">
							{plainText(item.preview) || "لا توجد ملاحظة تسليم."}
						</div>
						<label className="block text-sm font-semibold">
							ملاحظة القرار (مطلوبة للإعادة أو الرفض)
							<textarea
								className="mt-1 min-h-24 w-full rounded-lg border border-slate-300 p-2"
								maxLength={1000}
								value={note}
								onChange={(e) => setNote(e.target.value)}
							/>
						</label>
						{item.kind === "step" && (
							<label className="block text-sm">
								موعد جديد عند الإعادة
								<GregorianDateField
									className="ms-2 min-h-11 rounded-lg border p-2"
									type="datetime-local"
									value={due}
									onChange={(e) => setDue(e.target.value)}
								/>
							</label>
						)}
						<div className="flex flex-wrap gap-2">
							<button
								type="button"
								className={`${button} bg-emerald-700 text-white`}
								disabled={busy || !!approveDenied}
								title={approveDenied || ""}
								onClick={() => void decide(true)}
							>
								{item.kind === "deadline" ? "اعتماد الموعد" : "اعتماد"}
							</button>
							<button
								type="button"
								className={button}
								disabled={
									busy || !note.trim() || (item.kind === "step" && !due)
								}
								onClick={() => void decide(false)}
							>
								{item.kind === "deadline"
									? "رفض الموعد مع الملاحظة"
									: "إعادة للتعديل مع الملاحظة"}
							</button>
						</div>
						{busy && <p role="status">جارٍ تأكيد القرار مع الخادم…</p>}
						{feedback && <p role="status">{feedback}</p>}
					</div>
				</Modal>
			)}
			{story && bulletin && (
				<StoryEditor
					bulletin={bulletin}
					story={story}
					currentUser={currentUser}
					onClose={() => setSelectedStory(null)}
					onSaved={(text) => {
						setFeedback(text);
						setSelectedStory(null);
					}}
				/>
			)}
		</section>
	);
}
