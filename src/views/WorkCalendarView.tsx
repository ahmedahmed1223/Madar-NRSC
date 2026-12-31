import { UserNameSelect } from '../components/common/UserNameSelect';
import { GregorianDateField } from '../components/common/GregorianDateReadback';
import { type FormEvent, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
	CollectionCompletenessNotice,
	useCompleteCollections,
} from "../hooks/useCompleteCollections";
import { useLiveData } from "../hooks/useLiveData";
import { apiService } from "../services/api";
import { dataStore } from "../services/dataStore";
import { apiFetch } from "../services/http";
import { RbacService } from "../services/rbacService";
import { assignedWorkOnly } from "../shared/assignedWork";
import { assignmentScope } from "../shared/assignmentScope";
import { addDaysIso, fromLocalInputValue, stationTimeZone } from "../shared/dates";
import {
	departmentName,
	departmentsOf,
	departmentWorkScope,
} from "../shared/departments";
import { newId } from "../shared/ids";
import { statusLabel } from "../shared/labels";
import { stationWorkDay, stationWorkTime } from "../shared/myWork";
import { BOOKING_STATUSES } from "../shared/planning";
import { requestStatusName } from "../shared/production";
import { stepStatusName } from "../shared/productionCards";
import {
	buildWorkCalendar,
	calendarEventOnDay,
	WORK_CALENDAR_LABELS,
	type WorkCalendarEvent,
	dayWorkload,
	editorialCalendarConflicts,
	type WorkCalendarKind,
	workCalendarDays,
	workCalendarIcs,
} from "../shared/workCalendar";
import type { User } from "../types";

const field =
	"min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";
const button = `${field} font-semibold hover:bg-slate-50 disabled:opacity-50`;
const subscribeScope = (notify: () => void) => dataStore.subscribe(() => notify());
export function WorkCalendarView({
	currentUser,
	onNavigate,
}: {
	currentUser: User;
	onNavigate: (path: string) => void;
}) {
	useLiveData(
		[
			"tasks",
			"personalTasks",
			"productionCards",
			"requests",
			"roster",
			"rosterPlans",
			"bookings",
			"settings",
		],
		60_000,
	);
	const timezone = stationTimeZone(apiService.getSettings().defaultTimezone) ?? "UTC";
	const today = stationWorkDay(new Date(), timezone);
	const [day, setDay] = useState(today);
	const [mode, setMode] = useState<"day" | "week" | "month" | "agenda">("week");
	const [scope, setScope] = useState<"personal" | "department">("personal");
	const [kind, setKind] = useState("");
	const [query, setQuery] = useState("");
	const [status, setStatus] = useState("open");
	const [priority, setPriority] = useState("");
	const [assignee, setAssignee] = useState("");
	const [title, setTitle] = useState("");
	const [due, setDue] = useState(`${today}T09:00`);
	const [creating, setCreating] = useState(false);
	const [quickCreateOpen, setQuickCreateOpen] = useState(false);
	const titleInput = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (quickCreateOpen) titleInput.current?.focus();
	}, [quickCreateOpen]);
	const [createKind, setCreateKind] = useState<"personal" | "task">(() =>
		RbacService.canOpenScreen(currentUser, "personal-tasks")
			? "personal"
			: "task",
	);
	const [plannedStart, setPlannedStart] = useState("");
	const [newAssignee, setNewAssignee] = useState(currentUser.id);
	const [dragged, setDragged] = useState<string | null>(null);
	const [feedback, setFeedback] = useState("");
	const [editorialOn, setEditorialOn] = useState(false);
	const [editorialReload, setEditorialReload] = useState(0);
	const [editorial, setEditorial] = useState<{ key: string; events: WorkCalendarEvent[]; complete: boolean; error?: string }>();
	const scopeStamp = useSyncExternalStore(subscribeScope, () => dataStore.foregroundScope(currentUser.id), () => null);
	const maySeeEditorial = !assignedWorkOnly(permission => RbacService.hasPermission(currentUser, permission)) &&
		['episodes', 'bulletins', 'diary'].some(nav => RbacService.canOpenScreen(currentUser, nav));
	const canOpen = (nav: WorkCalendarKind) => nav === 'editorial' ? maySeeEditorial && editorialOn : RbacService.canOpenScreen(currentUser, nav);
	const completeness = useCompleteCollections([
		...(canOpen("tasks") ? ["tasks" as const] : []),
		...(canOpen("cards") ? ["productionCards" as const] : []),
		...(canOpen("requests") ? ["requests" as const] : []),
		...(canOpen("bookings") ? ["bookings" as const] : []),
	]);
	const assignedOnly = assignedWorkOnly((permission) =>
		RbacService.hasPermission(currentUser, permission),
	);
	const departmentScope =
		!assignedOnly &&
		(RbacService.hasPermission(currentUser, "tasks.create_assign") ||
			RbacService.hasPermission(currentUser, "cards.manage") ||
			RbacService.hasPermission(currentUser, "requests.manage") ||
			RbacService.leadsDepartment(currentUser));
	const canCreateTask =
		!assignedOnly &&
		canOpen("tasks") &&
		(RbacService.hasPermission(currentUser, "tasks.create_assign") ||
			RbacService.leadsDepartment(currentUser));
	const [department, setDepartment] = useState(currentUser.departmentId || "");
	// API getters contain the authenticated server projection; module/screen checks also prevent stale cached sources from appearing.
	const users = apiService.getUsers();
	const assignmentSettings = apiService.getSettings();
	const eligibility = assignmentScope(currentUser, assignmentSettings);
	const leadership = departmentWorkScope(
		currentUser.id,
		departmentsOf(assignmentSettings),
	);
	const scopedManager =
		leadership.led.length > 0 &&
		!["ADMIN", "SUPER_ADMIN"].includes(currentUser.role);
	const assignableUsers = users.filter(
		(user) =>
			!eligibility.errorFor(user) &&
			(!scopedManager ||
				user.id === currentUser.id ||
				leadership.departmentFor(user)),
	);

	const effectiveAssignee = assignableUsers.some(
		(user) => user.id === newAssignee,
	)
		? newAssignee
		: "";
	const days = workCalendarDays(day, mode === "agenda" ? "week" : mode);
	const calendarScope = departmentScope ? scope : 'personal';
	const editorialQuery = new URLSearchParams({ from: days[0], to: days[days.length - 1], scope: calendarScope,
		...(calendarScope === 'department' && { department }) }).toString();
	const editorialKey = JSON.stringify([scopeStamp, editorialQuery, editorialReload]);
	const currentEditorial = editorial?.key === editorialKey ? editorial : undefined;
	useEffect(() => {
		setEditorial(undefined);
		if (!editorialOn || !maySeeEditorial || !scopeStamp || calendarScope === 'department' && !department) return;
		const controller = new AbortController();
		const valid = () => !controller.signal.aborted && dataStore.foregroundScope(currentUser.id) === scopeStamp;
		void apiFetch<{ events: WorkCalendarEvent[]; complete: boolean; scope: { userId: string; dbId: string } }>(
			'/api/v1/work-focus/production-calendar?' + editorialQuery, { signal: controller.signal, cache: 'no-store' })
			.then(result => { if (valid() && result.scope.userId === currentUser.id && dataStore.workspaceDatabase(currentUser.id) === result.scope.dbId)
				setEditorial({ key: editorialKey, events: result.events, complete: result.complete }); })
			.catch(() => { if (valid()) setEditorial({ key: editorialKey, events: [], complete: false, error: 'تعذّر قراءة التخطيط التحريري ضمن النطاق الحالي.' }); });
		const off = dataStore.subscribe(event => {
			if (event.type === 'storage-warning' || event.type === 'data-changed' && event.collections.some(name => ['users', 'roles', 'settings', 'episodes', 'bulletins', 'diary'].includes(name))) {
				controller.abort(); setEditorial({ key: editorialKey, events: [], complete: false, error: 'تغيّرت بيانات التخطيط؛ حدّث العرض.' });
			}
		});
		return () => { off(); controller.abort(); };
	}, [editorialOn, maySeeEditorial, editorialKey, currentUser.id]);
	const data = {
		users,
		tasks: canOpen("tasks") ? apiService.getTasks() : [],
		personalTasks: canOpen("personal-tasks")
			? apiService.getPersonalTasks()
			: [],
		cards: canOpen("cards") ? apiService.getCards() : [],
		requests: canOpen("requests") ? apiService.getRequests() : [],
		roster: canOpen("roster")
			? apiService.getRoster(addDaysIso(days[0], -1), days[days.length - 1])
			: RbacService.canOpenScreen(currentUser, "my-roster")
				? apiService.getRoster(addDaysIso(days[0], -1), days[days.length - 1]).filter((entry) => entry.userId === currentUser.id)
				: [],
		bookings: canOpen("bookings") ? apiService.getBookings() : [],
	};
	const ownEvents = buildWorkCalendar(data, {
		userId: currentUser.id,
		assignedOnly,
		canOpen,
		scope: departmentScope ? scope : "personal",
		departmentId: department,
		timezone,
	});
	const allEvents = [...ownEvents, ...(editorialOn && maySeeEditorial ? currentEditorial?.events ?? [] : [])].sort((a,b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
	const visible = allEvents.filter(
		(e) =>
			(!kind || e.kind === kind) &&
			(!query ||
				e.title.toLocaleLowerCase().includes(query.toLocaleLowerCase())) &&
			(!assignee || e.assigneeId === assignee) &&
			(!priority || e.priority === priority) &&
			(status === "all" || e.completed === (status === "done")) &&
			days.some((d) => calendarEventOnDay(e, d, timezone)),
	);
	const conflicts=editorialOn?editorialCalendarConflicts(visible):undefined;
	const departments = [
		...new Set(
			[
				...data.tasks.map((t) => t.departmentId),
				...data.cards.flatMap((c) => c.steps.map((s) => s.departmentId)),
				...data.requests.map((r) => r.departmentId),
				...data.roster.map((r) => r.departmentId),
				...users.map((user) => user.departmentId),
				currentUser.departmentId,
			].filter((id): id is string => !!id),
		),
	];
	const assignees = [
		...new Set(
			allEvents.map((e) => e.assigneeId).filter((id): id is string => !!id),
		),
	];
	const overdue = visible.filter(
		(e) =>
			e.kind !== 'editorial' && !e.completed &&
			(e.allDay ? e.start < today : Date.parse(e.end || e.start) < Date.now()),
	).length;
	const save = async (event: FormEvent) => {
		event.preventDefault();
		if (
			creating ||
			(createKind === "personal" ? !canOpen("personal-tasks") : !canCreateTask)
		)
			return;
		const dueAt = fromLocalInputValue(due, timezone);
		if (!title.trim() || !dueAt) {
			setFeedback("أدخل العنوان والموعد.");
			return;
		}
		if (createKind === "task" && !effectiveAssignee) {
			setFeedback("اختر مسؤولًا متاحًا قبل إضافة المهمة.");
			return;
		}
		const id = newId(createKind === "personal" ? "personal-task" : "tsk");
		const startDate = plannedStart
			? fromLocalInputValue(plannedStart, timezone)
			: undefined;
		if (
			createKind === "task" &&
			plannedStart &&
			(!startDate || Date.parse(startDate) > Date.parse(dueAt))
		) {
			setFeedback("يجب أن تبدأ المهمة قبل موعد التسليم.");
			return;
		}
		setCreating(true);
		setFeedback("");
		try {
			if (createKind === "task")
				apiService.saveTask(
					{
						id,
						title: title.trim(),
						startDate,
						dueDate: dueAt,
						assigneeId: effectiveAssignee,
						status: "TODO",
						priority: "NORMAL",
					},
					currentUser,
				);
			else
				apiService.savePersonalTask(id, {
					title: title.trim(),
					notes: "",
					dueAt,
					reminderAt: null,
					completed: false,
				});
			const result = await dataStore.awaitWrite(
				createKind === "personal" ? "personalTasks" : "tasks",
				id,
			);
			if (result.ok || result.pending || result.queued) {
				setTitle("");
				setFeedback(
					result.ok
						? "حُفظت المهمة."
						: "حُفظت المهمة على هذا الجهاز بانتظار المزامنة.",
				);
			} else setFeedback(result.message || "تعذر حفظ المهمة.");
		} catch (error) {
			setFeedback(error instanceof Error ? error.message : "تعذر حفظ المهمة.");
		} finally {
			setCreating(false);
		}
	};
	const reschedule = async (targetDay: string) => {
		const id = dragged?.startsWith("task:") ? dragged.slice(5) : null;
		setDragged(null);
		if (!id || !canCreateTask || creating) return;
		const task = apiService.getTasks().find((t) => t.id === id);
		if (!task || !task.dueDate || dataStore.hasPendingWrite("tasks", id))
			return;
		const dueDate =
			task.dueDate.length === 10
				? targetDay
				: fromLocalInputValue(
						`${targetDay}T${stationWorkTime(new Date(task.dueDate), timezone)}`,
						timezone,
					);
		if (task.startDate && Date.parse(dueDate) < Date.parse(task.startDate)) {
			setFeedback("لا يمكن نقل التسليم قبل بداية المهمة.");
			return;
		}
		setCreating(true);
		try {
			apiService.saveTask({ id, dueDate }, currentUser);
			const result = await dataStore.awaitWrite("tasks", id);
			setFeedback(
				result.ok
					? "حُدّث موعد التسليم."
					: result.message || "لم يؤكد الخادم الموعد الجديد بعد.",
			);
		} catch (error) {
			setFeedback(error instanceof Error ? error.message : "تعذر نقل الموعد.");
		} finally {
			setCreating(false);
		}
	};
	const exportCalendar = () => {
		const blob = new Blob([workCalendarIcs(visible)], {
			type: "text/calendar;charset=utf-8",
		});
		const url = URL.createObjectURL(blob);
		const link = document.createElement("a");
		link.href = url;
		link.download = `madar-work-${day}.ics`;
		link.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	};
	const shift = (direction: number) => {
		if (mode !== "month")
			setDay(
				addDaysIso(
					day,
					direction * (mode === "week" || mode === "agenda" ? 7 : 1),
				),
			);
		else {
			const d = new Date(`${day.slice(0, 7)}-01T12:00:00Z`);
			d.setUTCMonth(d.getUTCMonth() + direction);
			setDay(d.toISOString().slice(0, 10));
		}
	};
	return (
		<section
			className="mx-auto max-w-[96rem] space-y-5 "
			dir="rtl"
			data-midone-daily="work-calendar" aria-label="تقويم العمل"
		>
			<CollectionCompletenessNotice
				state={completeness}
				label="بيانات التقويم"
			/>
			<div className="workspace-heading flex flex-wrap items-center justify-between gap-3">
				<div>
					<h1 className="text-xl font-bold text-slate-900">تقويم العمل</h1>
					<p className="mt-1 text-xs text-slate-600">
						مواعيد العمل المسموح لك بعرضها · توقيت المحطة {timezone}
					</p>
				</div>
				<div className="workspace-actions flex flex-wrap items-center gap-2">
					{maySeeEditorial && <button type="button" className={button + ' aria-pressed:border-blue-500 aria-pressed:bg-blue-50'}
						aria-pressed={editorialOn} onClick={() => { if (editorialOn && kind === 'editorial') setKind(''); setEditorialOn(value => !value); }}>
						التخطيط التحريري
					</button>}
					{(canOpen("personal-tasks") || canCreateTask) && (
						<button
							type="button"
							className="min-h-11 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-2xs transition-colors hover:bg-blue-700"
							aria-expanded={quickCreateOpen}
							aria-controls="calendar-quick-create"
							onClick={() => setQuickCreateOpen((open) => !open)}
						>
							إضافة موعد
						</button>
					)}
					<button
						type="button"
						className={button}
						onClick={exportCalendar}
						disabled={!visible.length}
					>
						تصدير المعروض ‎.ics
					</button>
				</div>
			</div>
			<div
				className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-2xs max-sm:[&>button]:flex-1 max-sm:[&>input]:w-full max-sm:[&>select]:min-w-0 max-sm:[&>select]:grow max-sm:[&>select]:basis-[45%]"
				aria-label="الفترة وفلاتر التقويم"
			>
				<button
					type="button"
					className={button}
					onClick={() => shift(-1)}
					aria-label="الفترة السابقة"
				>
					السابق
				</button>
				<button type="button" className={button} onClick={() => setDay(today)}>
					اليوم
				</button>
				<button
					type="button"
					className={button}
					onClick={() => shift(1)}
					aria-label="الفترة التالية"
				>
					التالي
				</button>
				<GregorianDateField
					className={field}
					type="date"
					aria-label="تاريخ التقويم"
					value={day}
					onChange={(e) => {
						if (e.target.value) setDay(e.target.value);
					}}
				/>
				<div
					role="group"
					aria-label="مدة العرض"
					className="flex w-full flex-wrap gap-1 rounded-2xl border border-slate-200/80 bg-slate-100/80 p-1 sm:w-auto"
				>
					{(
						[
							["day", "يوم"],
							["week", "أسبوع"],
							["month", "شهر"],
							["agenda", "قائمة المواعيد"],
						] as const
					).map(([value, label]) => (
						<button
							key={value}
							type="button"
							aria-pressed={mode === value}
							onClick={() => setMode(value)}
							className={`min-h-11 sm:min-h-9 flex-auto rounded-xl px-2 sm:px-3 py-1.5 text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${mode === value ? "bg-blue-600 text-white shadow-2xs" : "text-slate-700 hover:bg-white"}`}
						>
							{label}
						</button>
					))}
				</div>
				{departmentScope && (
					<>
						<select
							className={`${field} max-sm:min-w-full`}
							aria-label="نطاق التقويم"
							value={scope}
							onChange={(e) => setScope(e.target.value as typeof scope)}
						>
							<option value="personal">عملي</option>
							<option value="department">القسم · البيانات المتاحة</option>
						</select>
						{scope === "department" && (
							<select
								className={field}
								aria-label="القسم"
								value={department}
								onChange={(e) => setDepartment(e.target.value)}
							>
								<option value="">اختر القسم</option>
								{departments.map((id) => (
									<option key={id} value={id}>
										{departmentName(id)}
									</option>
								))}
							</select>
						)}
					</>
				)}
				<select
					className={field}
					aria-label="نوع العمل"
					value={kind}
					onChange={(e) => setKind(e.target.value)}
				>
					<option value="">كل الأنواع</option>
					{(Object.keys(WORK_CALENDAR_LABELS) as WorkCalendarKind[])
						.filter(canOpen)
						.map((k) => (
							<option key={k} value={k}>
								{WORK_CALENDAR_LABELS[k]}
							</option>
						))}
				</select>
				<select
					className={field}
					aria-label="حالة العمل"
					value={status}
					onChange={(e) => setStatus(e.target.value)}
				>
					<option value="open">مفتوح</option>
					<option value="done">منجز / مغلق</option>
					<option value="all">كل الحالات</option>
				</select>
				<UserNameSelect
					className={field}
					aria-label="المكلّف"
					value={assignee}
					onChange={(e) => setAssignee(e.target.value)}
				>
					<option value="">كل المكلّفين</option>
					{assignees.map((id) => (
						<option key={id} value={id}>
							{users.find((user) => user.id === id)?.fullName ||
								(id === currentUser.id ? currentUser.fullName : "مكلّف")}
						</option>
					))}
				</UserNameSelect>
				<select
					className={field}
					aria-label="أولوية العمل"
					value={priority}
					onChange={(e) => setPriority(e.target.value)}
				>
					<option value="">كل الأولويات</option>
					{[
						["CRITICAL", "حرجة"],
						["URGENT", "عاجلة"],
						["HIGH", "مرتفعة"],
						["MEDIUM", "متوسطة"],
						["NORMAL", "عادية"],
						["LOW", "منخفضة"],
					].map(([id, label]) => (
						<option key={id} value={id}>
							{label}
						</option>
					))}
				</select>
				<input
					className={`${field} w-full min-w-0 sm:w-auto sm:flex-1 sm:min-w-[12rem]`}
					aria-label="بحث في تقويم العمل"
					placeholder="بحث بالعنوان"
					value={query}
					onChange={(e) => setQuery(e.target.value)}
				/>
			</div>
			{editorialOn && maySeeEditorial && <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700">
				<span>{!scopeStamp ? 'التخطيط التحريري يتطلب اتصالًا بالخادم.' : currentEditorial?.error || (!currentEditorial ? 'جارٍ قراءة مواعيد التخطيط…' : currentEditorial.complete ? 'مواعيد تحريرية مخططة؛ لا تُحتسب كإنجازات أو ساعات عمل.' : 'العرض التحريري جزئي؛ لا يمثل جميع المواعيد.')}</span>
				<button type="button" className={button} disabled={!scopeStamp} onClick={() => setEditorialReload(n => n+1)}>تحديث التخطيط</button>
			</div>}
            {conflicts && conflicts.pairs.length>0 && <section aria-label="تداخل المواعيد المخططة" className="space-y-2 rounded-xl border border-amber-200 bg-white p-3 text-sm">
                <h3 className="font-bold text-amber-800">تداخل مواعيد لنفس المسؤول ({conflicts.pairs.length}{conflicts.complete?'':'+'})</h3>
                <p className="text-xs text-slate-600">المواعيد المؤقتة الظاهرة فقط؛ راجع التسليم والتغطية قبل تغيير أي حجز.</p>
                {conflicts.pairs.slice(0,5).map(({first,second})=><p key={first.id+':'+second.id}><button type="button" className="min-h-10 font-semibold text-blue-800 underline" onClick={()=>onNavigate(first.path)}>{first.title}</button> · <button type="button" className="min-h-10 font-semibold text-blue-800 underline" onClick={()=>onNavigate(second.path)}>{second.title}</button></p>)}
            </section>}
			<p
				role="status"
				className="flex flex-wrap gap-1 text-sm tabular-nums text-slate-600"
			>
				{visible.length} موعد · {visible.filter((e) => !e.completed).length}{" "}
				مفتوح · {overdue} متأخر
			</p>
			{quickCreateOpen && (canOpen("personal-tasks") || canCreateTask) && (
				<form
					id="calendar-quick-create"
					aria-label="إضافة موعد جديد"
					onSubmit={save}
					className="flex flex-wrap gap-2 rounded-xl border border-slate-200 bg-white p-3"
				>
					<div className="w-full">
						<h2 className="text-sm font-bold text-slate-900">موعد جديد</h2>
						<p className="mt-1 text-xs text-slate-500">
							يُحفظ بعد تأكيد الخادم، وجميع الأوقات بتوقيت المحطة.
						</p>
					</div>
					<select
						className={field}
						aria-label="نوع المهمة الجديدة"
						value={canOpen("personal-tasks") ? createKind : "task"}
						onChange={(e) =>
							setCreateKind(e.target.value as "personal" | "task")
						}
					>
						<option value="personal" disabled={!canOpen("personal-tasks")}>
							مهمة شخصية
						</option>
						{canCreateTask && <option value="task">مهمة مسندة</option>}
					</select>
					<input
						className={`${field} flex-1`}
						aria-label="عنوان المهمة الجديدة"
						ref={titleInput}
						placeholder="مهمة سريعة"
						maxLength={160}
						required
						value={title}
						onChange={(e) => setTitle(e.target.value)}
					/>
					<GregorianDateField
						className={field}
						aria-label="موعد المهمة بتوقيت المحطة"
						type="datetime-local"
						required
						value={due}
						onChange={(e) => setDue(e.target.value)}
					/>
					{(createKind === "task" || !canOpen("personal-tasks")) &&
						canCreateTask && (
							<>
								<label className="text-xs">
									بداية مخططة
									<GregorianDateField
										className={field}
										aria-label="بداية المهمة المخططة"
										type="datetime-local"
										value={plannedStart}
										onChange={(e) => setPlannedStart(e.target.value)}
									/>
								</label>
								<UserNameSelect
									className={field}
									aria-label="المكلّف بالمهمة الجديدة"
									value={effectiveAssignee}
									onChange={(e) => setNewAssignee(e.target.value)}
								>
									<option value="" disabled>اختر المسؤول عن المهمة</option>
									{assignableUsers.map((user) => (
										<option key={user.id} value={user.id}>
											{user.fullName}{user.id === currentUser.id ? " (أنت)" : ""}
										</option>
									))}
								</UserNameSelect>
							</>
						)}
					<button
						className="min-h-11 rounded-lg bg-blue-600 px-4 py-2 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50"
						disabled={creating}
						type="submit"
					>
						{creating ? "جارٍ الحفظ…" : "إضافة المهمة"}
					</button>
					<button
						type="button"
						className={button}
						disabled={creating}
						data-dismiss-inline onClick={() => setQuickCreateOpen(false)}
					>
						إغلاق
					</button>
				</form>
			)}
			{feedback && (
				<p role="status" className="text-sm">
					{feedback}
				</p>
			)}
			{mode === "agenda" && !visible.length && (
				<div className="rounded-xl border border-dashed border-slate-300 bg-white px-5 py-10 text-center">
					<h2 className="text-sm font-bold text-slate-900">
						لا توجد مواعيد في هذه الفترة
					</h2>
					<p className="mt-2 text-sm text-slate-600">
						انتقل إلى فترة أخرى أو غيّر الفلاتر لعرض أعمال إضافية.
					</p>
				</div>
			)}
			<div
				className={`midone-work-calendar-grid grid gap-2 ${mode === "day" || mode === "agenda" ? "" : "md:grid-cols-3 xl:grid-cols-7"}`}
			>
				{days
					.filter(
						(d) =>
							mode !== "agenda" ||
							visible.some((event) => calendarEventOnDay(event, d, timezone)),
					)
					.map((d) => (
						<CalendarDay
							key={d}
							day={d}
							today={today}
							timezone={timezone}
							events={visible.filter((e) => calendarEventOnDay(e, d, timezone))}
							onNavigate={onNavigate}
							canReschedule={canCreateTask}
							canCreate={canOpen("personal-tasks") || canCreateTask}
							onDrag={setDragged}
							onDrop={(droppedDay) => void reschedule(droppedDay)}
							onChoose={(chosenDay) => {
								setDue(`${chosenDay}T09:00`);
								setQuickCreateOpen(true);
								requestAnimationFrame(() =>
									titleInput.current?.scrollIntoView({
										block: "center",
										behavior: "instant",
									}),
								);
							}}
						/>
					))}
			</div>
		</section>
	);
}

function CalendarDay({
	day,
	today,
	timezone,
	events,
	onNavigate,
	canReschedule,
	canCreate,
	onDrag,
	onDrop,
	onChoose,
}: {
	day: string;
	today: string;
	timezone?: string;
	events: WorkCalendarEvent[];
	onNavigate: (path: string) => void;
	canReschedule: boolean;
	canCreate: boolean;
	onDrag: (id: string | null) => void;
	onDrop: (day: string) => void;
	onChoose: (day: string) => void;
}) {
	const open = events.filter((event) => !event.completed && event.kind !== 'roster' && event.kind !== 'editorial').length;
	const load = dayWorkload(events, day, timezone);
	const heat =
		(load.percent ?? 0) > 100
			? "bg-rose-50"
			: (load.percent ?? 0) >= 75
				? "bg-amber-50"
				: open
					? "bg-blue-50/40"
					: "bg-white";
	const dayLabel = new Intl.DateTimeFormat("ar", {
		timeZone: "UTC",
		weekday: "short",
		day: "numeric",
		month: "short",
	}).format(new Date(`${day}T12:00:00Z`));
	return (
		<section
			aria-label={day}
			onDragOver={(event) => {
				if (canReschedule) event.preventDefault();
			}}
			onDrop={(event) => {
				event.preventDefault();
				if (canReschedule) onDrop(day);
			}}
			className={`midone-calendar-day min-w-0 rounded-xl border p-2 ${heat} ${day === today ? "border-blue-400" : "border-slate-200"}`}
		>
			<h2 className="mb-2 flex items-center justify-between gap-1 text-sm font-bold xl:text-xs">
				{canCreate ? (
					<button
						type="button"
						onClick={() => onChoose(day)}
						title="استخدم هذا اليوم لموعد المهمة الجديدة"
						className="min-h-11 rounded-md text-start focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
					>
						{dayLabel}
					</button>
				) : (
					<span className="inline-flex min-h-11 items-center">{dayLabel}</span>
				)}
				<span className="shrink-0 text-xs text-slate-500 tabular-nums"> ({events.length})</span>
			</h2>
			<p className="mb-2 text-xs text-slate-500">
				{open} مفتوح
				<span className="block">{load.minutes} د مقدّرة · {load.percent === null ? 'مدة المناوبة غير متاحة' : `${load.percent}% من ${load.capacity} د متاحة`}</span>
				{!!load.unknown && <span className="block">{load.unknown} بلا تقدير</span>}
				{load.capacity > 0 && load.excess > 0 && <strong className="block text-rose-800">تجاوز {load.excess} د</strong>}
			</p>
			<div className="space-y-2">
				{events.map((event) => (
					<CalendarEventButton
						key={event.id}
						event={event}
						timezone={timezone}
						onNavigate={onNavigate}
						draggable={
							canReschedule && event.kind === "tasks" && !event.completed
						}
						onDrag={onDrag}
					/>
				))}
				{!events.length && (
					<p className="py-4 text-xs text-slate-500">لا مواعيد</p>
				)}
			</div>
		</section>
	);
}
function CalendarEventButton({
	event,
	timezone,
	onNavigate,
	draggable,
	onDrag,
}: {
	event: WorkCalendarEvent;
	timezone?: string;
	onNavigate: (path: string) => void;
	draggable: boolean;
	onDrag: (id: string | null) => void;
}) {
	const state =
		event.kind === "requests"
			? requestStatusName(event.status)
			: event.kind === "cards"
				? stepStatusName(event.status)
				: event.kind === "roster"
					? "مناوبة"
					: event.kind === "bookings"
						? BOOKING_STATUSES.find((s) => s.id === event.status)?.name ||
							event.status
						: event.kind === "editorial" ? (event.completed ? "مغلق في المصدر" : "موعد مخطط") : statusLabel(event.status, "task");
	return (
		<button
			type="button"
			draggable={draggable}
			onDragStart={(drag) => {
				drag.dataTransfer.setData("text/plain", event.id);
				onDrag(event.id);
			}}
			onDragEnd={() => onDrag(null)}
			onClick={() => onNavigate(event.path)}
			title={draggable ? "اسحب المهمة إلى يوم آخر لتغيير التسليم" : undefined}
			className={`w-full break-words rounded-lg border p-2 text-right text-xs hover:border-blue-400 ${event.completed ? "border-slate-200 bg-slate-50 text-slate-500" : "border-blue-100 bg-blue-50 text-slate-900"}`}
		>
			<span className="block font-bold">{event.title}</span>
			<span className="mt-1 block">
				{WORK_CALENDAR_LABELS[event.kind]} ·{" "}
				{event.allDay
					? "طوال اليوم"
					: stationWorkTime(new Date(event.start), timezone)}
			</span>
			<span className="mt-1 block">{state}</span>
		</button>
	);
}
