import { GregorianDateField } from '../common/GregorianDateReadback';
import {
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
	type FormEvent,
} from "react";
import { BarChart3, Download, Printer } from "lucide-react";
import { apiService } from "../../services/api";
import { apiFetch, ApiError } from "../../services/http";
import { dataStore } from "../../services/dataStore";
import { RbacService } from "../../services/rbacService";
import { loadOperationalTaskReport } from "../../services/operationalTaskReport";
import { downloadCsv } from "../../services/csvExport";
import { exportDocument } from "../../services/documents/exportDoc";
import { fileNameOf } from "../../services/documents/model";
import { useLiveData } from "../../hooks/useLiveData";
import {
	customReportDraft,
	customTemplate,
	CUSTOM_REPORT_TEMPLATES,
	parseCustomReportDraft,
	parseCustomReportPresets,
	projectNewsReport,
	projectOperationsReport,
	projectTaskReport,
	reportCsvRows,
	type CustomReportDraft,
	type CustomReportPreset,
	type CustomReportProjection,
	type CustomReportTemplate,
} from "../../shared/customReports";
import type { NewsReport } from "../../shared/newsReport";
import type { summarizeOperationalWork } from "../../shared/operationalReports";
import {
	addDaysIso,
	fromLocalInputValue,
	localDateString,
	stationTimeZone,
} from "../../shared/dates";
import { basisZone } from "../../shared/dateFormat";
import { stationWall } from "../../shared/stationTime";
import { managerScope } from "../../shared/managerToday";
import {
	hasStationScopeRestriction,
	stationGroupsOf,
	stationsOf,
	stationScope,
} from "../../shared/stations";
import { assignedWorkOnly } from "../../shared/assignedWork";
import { departmentsOf } from "../../shared/departments";
import { taskCategoriesOf } from "../../shared/taskCustomization";
import { stepTypesOf } from "../../shared/productionCards";
import { allowsModuleScopes, moduleSubject } from "../../shared/moduleAccess";
import { findUserRole } from "../../shared/rbac";
import { ComparisonChart, DistributionChart } from "./AnalyticCharts";
import type { Category, User } from "../../types";

const field =
	"block min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900";
const secondary =
	"inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50";
const primary =
	"inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50";
const number = new Intl.NumberFormat("ar", { maximumFractionDigits: 2 });

function availableTemplates(user: User): CustomReportTemplate[] {
	if (
		!RbacService.hasPermission(user, "reports.export") ||
		!RbacService.canOpenScreen(user, "reports") ||
		!RbacService.canUseModule(user, "reports")
	)
		return [];
	const news =
		RbacService.hasPermission(user, "news.view") &&
		RbacService.canUseModule(user, "news") &&
		!assignedWorkOnly((p) => RbacService.hasPermission(user, p)) &&
		choices(user, [], customReportDraft("news-station", localDateString()))
			.allowed.length > 0;
	const taskAccess = RbacService.canOpenScreen(user, "tasks");
	const tasks =
		taskAccess &&
		choices(user, [], customReportDraft("task-open", localDateString())).allowed
			.length > 0;
	const operations = taskAccess || RbacService.canOpenScreen(user, "cards");
	return (
		Object.keys(CUSTOM_REPORT_TEMPLATES) as CustomReportTemplate[]
	).filter((id) => ({ news, tasks, operations })[customTemplate(id).source]);
}
export const canBuildCustomReports = (user: User) =>
	availableTemplates(user).length > 0;
const readPresets = (key: string | null): CustomReportPreset[] => {
	try {
		return key
			? parseCustomReportPresets(JSON.parse(localStorage.getItem(key) || "[]"))
			: [];
	} catch {
		return [];
	}
};
type OperationsPayload = {
	summary: ReturnType<typeof summarizeOperationalWork>;
	departmentIds: string[];
	categoryIds: string[];
	complete: boolean;
};
type Result = {
	projection: CustomReportProjection;
	scope: string;
	prepared: string;
	meta?: { departmentIds: string[]; categoryIds: string[] };
};
type Run = { key: string; value: Result };

function choices(user: User, categories: Category[], draft: CustomReportDraft) {
	const settings = apiService.getSettings(),
		all = stationsOf(settings),
		groups = stationGroupsOf(settings);
	const scope = managerScope(
		user,
		all,
		RbacService.hasPermission(user, "workload.view_all"),
		groups,
	);
	const taskScope = stationScopeForReport(user, all, groups);
	const subject = moduleSubject(
		user,
		findUserRole(user, RbacService.getRoleDefinitions())?.id,
		departmentsOf(settings),
	);
	const moduleStation = (id: string, source: "news" | "tasks") =>
		allowsModuleScopes(settings.moduleAccess, source, subject, id) &&
		allowsModuleScopes(settings.moduleAccess, "reports", subject, id);
	const source = customTemplate(draft.template).source;
	const allowed =
		source === "tasks"
			? all.filter((s) => taskScope.has(s.id) && moduleStation(s.id, "tasks"))
			: all.filter((s) => scope.has(s.id) && moduleStation(s.id, "news"));
	const departments = Object.fromEntries(
		departmentsOf(settings).map((d) => [d.id, d.name]),
	);
	const categoryLabels = Object.fromEntries(
		categories.map((c) => [c.id, c.nameAr]),
	);
	const operationsLabels = Object.fromEntries([
		...taskCategoriesOf(settings).map((c) => [
			"task:" + c.id,
			"مهمة: " + c.name,
		]),
		...stepTypesOf(settings).map((c) => ["step:" + c.id, "خطوة: " + c.name]),
		["task:", "مهمة بلا تصنيف"],
	]);
	return {
		allowed,
		allNewsStationsAllowed: scope.size === allowed.length,
		departments,
		categoryLabels,
		operationsLabels,
		settings,
	};
}
function stationScopeForReport(
	user: User,
	stations: ReturnType<typeof stationsOf>,
	groups: ReturnType<typeof stationGroupsOf>,
) {
	if (
		!hasStationScopeRestriction(user) &&
		RbacService.hasPermission(user, "system.settings")
	)
		return new Set(stations.map((s) => s.id));
	return stationScope(stations, user, groups);
}

function validate(
	user: User,
	draft: CustomReportDraft,
	categories: Category[],
) {
	const parsed = parseCustomReportDraft(draft);
	if (!parsed || !availableTemplates(user).includes(draft.template))
		return false;
	const d = customTemplate(draft.template),
		{ allowed, categoryLabels, allNewsStationsAllowed } = choices(
			user,
			categories,
			draft,
		);
	if (d.source === "tasks" && !allowed.some((s) => s.id === draft.station))
		return false;
	if (
		d.source === "news" &&
		(draft.station === "ALL"
			? !allNewsStationsAllowed
			: !allowed.some((s) => s.id === draft.station))
	)
		return false;
	if (
		d.source === "news" &&
		draft.template !== "news-category" &&
		draft.category &&
		!Object.hasOwn(categoryLabels, draft.category)
	)
		return false;
	return true;
}

async function verifyAuthority(user: User, signal: AbortSignal) {
	const fresh = await apiFetch<{
		user: User;
		permissions: string[];
		mustChangePassword: boolean;
	}>("/api/v1/auth/me", { signal, cache: "no-store" });
	const binding = (u: User) =>
		JSON.stringify([
			u.id,
			u.role,
			u.customRoleId,
			u.stationId,
			u.departmentId,
			u.stationScopeIds,
			u.managedStationIds,
			u.managedGroupIds,
		]);
	if (
		!fresh?.user ||
		fresh.mustChangePassword ||
		fresh.user.isActive === false ||
		binding(fresh.user) !== binding(user) ||
		!fresh.permissions.includes("reports.export")
	)
		throw new ApiError(403, "صلاحيّة التقرير تغيّرت.");
}

async function load(
	user: User,
	draft: CustomReportDraft,
	categories: Category[],
	signal: AbortSignal,
): Promise<Result> {
	if (!validate(user, draft, categories))
		throw new Error("نطاق أو إعداد التقرير غير صالح لحسابك.");
	await verifyAuthority(user, signal);
	const d = customTemplate(draft.template),
		c = choices(user, categories, draft);
	const station =
		c.allowed.find((s) => s.id === draft.station)?.name || "كل المحطات المتاحة";
	const prepared = new Date().toISOString();
	if (d.source === "news") {
		const since = new Date(
			fromLocalInputValue(draft.from + "T00:00"),
		).toISOString();
		const until = new Date(
			fromLocalInputValue(addDaysIso(draft.to, 1) + "T00:00"),
		).toISOString();
		const category =
			draft.template === "news-category" ? "ALL" : draft.category || "ALL";
		const q = new URLSearchParams({
			station: draft.station,
			category,
			since,
			until,
		});
		const { data } = await apiFetch<{ data: NewsReport }>(
			"/api/v1/reports/news?" + q,
			{ signal, cache: "no-store" },
		);
		return {
			projection: projectNewsReport(
				draft.template,
				data,
				Object.fromEntries(c.allowed.map((s) => [s.id, s.name])),
				c.categoryLabels,
			),
			prepared,
			scope:
				station +
				" · " +
				draft.from +
				" إلى " +
				draft.to +
				" · " +
				(basisZone() || "توقيت الجهاز") +
				" · " +
				(c.categoryLabels[category] || "كل التصنيفات"),
		};
	}
	if (d.source === "tasks") {
		const day = stationWall(
			Date.now(),
			stationTimeZone(c.settings.defaultTimezone) || "UTC",
		).date;
		const range =
			d.date === "today"
				? { from: day, to: day }
				: { from: draft.from, to: draft.to };
		const { report, scope } = await loadOperationalTaskReport(
			{ station: draft.station, ...range },
			signal,
		);
		if (!report.sourceComplete) throw new Error("مصدر التقرير غير مكتمل.");
		return {
			projection: projectTaskReport(draft.template, report),
			prepared: report.asOf,
			scope:
				station +
				" · " +
				(d.date === "today"
					? "الحالة الحالية"
					: range.from + " إلى " + range.to) +
				" · " +
				report.timeZone +
				(scope.timeZoneSource === "utc-fallback" ? " (توقيت احتياطي)" : ""),
		};
	}
	const q = new URLSearchParams({
		days: draft.days,
		category: draft.category,
		department: draft.department,
	});
	const { data } = await apiFetch<{ data: OperationsPayload }>(
		"/api/v1/data/operational-summary?" + q,
		{ signal, cache: "no-store" },
	);
	if (
		!data.complete ||
		(draft.category && !data.categoryIds.includes(draft.category)) ||
		(draft.department && !data.departmentIds.includes(draft.department))
	)
		throw new Error("لم يعد القسم أو التصنيف المحدد متاحًا لهذا الحساب.");
	return {
		projection: projectOperationsReport(
			draft.template,
			data.summary,
			c.operationsLabels,
		),
		prepared,
		scope:
			"آخر " +
			draft.days +
			" يومًا · " +
			(draft.department
				? c.departments[draft.department] || "القسم المختار"
				: "كل الأقسام المتاحة") +
			" · " +
			(draft.category
				? c.operationsLabels[draft.category] || "تصنيف سابق"
				: "كل التصنيفات المتاحة"),
		meta: { departmentIds: data.departmentIds, categoryIds: data.categoryIds },
	};
}
function sameResult(a: Result, b: Result) {
	const sorted = (r: Result) => [
		r.scope,
		r.projection.note,
		[...r.projection.rows].sort((x, y) => x.id.localeCompare(y.id)),
	];
	return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
}

/** Local templates contain only filter configuration. Results always come from the existing authorized report endpoints. */
export function CustomReportsView({
	categories,
	onBack,
	onManagement,
}: {
	categories: Category[];
	onBack: () => void;
	onManagement?: () => void;
}) {
	const user = apiService.getCurrentUser();
	const entry = useSyncExternalStore(
		(cb) => dataStore.subscribe(cb),
		() => dataStore.workspaceEntryScope(user.id),
	);
	const dbId = dataStore.workspaceDatabase(user.id);
	const revision = useLiveData(["users", "roles", "settings"]);
	const available = availableTemplates(user);
	const storageKey = dbId
		? "madar:custom-reports:v1:" + JSON.stringify([dbId, user.id])
		: null;
	const [draft, setDraft] = useState(() =>
		customReportDraft(available[0] || "news-station", localDateString()),
	);
	const [presets, setPresets] = useState(() => readPresets(storageKey));
	const [selected, setSelected] = useState("");
	const [name, setName] = useState("");
	const [notice, setNotice] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const [result, setResult] = useState<Run>();
	const [meta, setMeta] = useState<{
		key: string;
		departmentIds: string[];
		categoryIds: string[];
	}>();
	const controller = useRef<AbortController | undefined>(undefined);
	const boundary = useRef<AbortController | undefined>(undefined);
	const resultRef = useRef<HTMLElement>(null);
	const focusResult = useRef(false);
	const sourceKey = JSON.stringify([entry, revision]);
	const key = JSON.stringify([sourceKey, draft]);
	const visible = result?.key === key ? result.value : undefined;
	useLayoutEffect(() => {
		if (!visible || !focusResult.current || !resultRef.current) return;
		focusResult.current = false;
		resultRef.current.scrollIntoView({ block: "start" });
		resultRef.current.focus({ preventScroll: true });
	}, [visible]);
	const currentMeta = meta?.key === sourceKey ? meta : undefined;
	const def = customTemplate(draft.template),
		c = choices(user, categories, draft);
	const valid = !!entry && validate(user, draft, categories);
	useLayoutEffect(() => {
		const token = new AbortController();
		boundary.current = token;
		setBusy(false);
		return () => {
			token.abort();
			controller.current?.abort();
			controller.current = undefined;
		};
	}, [key]);
	useLayoutEffect(() => {
		setPresets(readPresets(storageKey));
		setSelected("");
		setDraft(
			customReportDraft(available[0] || "news-station", localDateString()),
		);
		setResult(undefined);
		setMeta(undefined);
	}, [storageKey]);
	const update = (patch: Partial<CustomReportDraft>) => {
		setDraft((old) => ({ ...old, ...patch }));
		setResult(undefined);
		setBusy(false);
		setError("");
		setNotice("");
	};
	const changeTemplate = (id: CustomReportTemplate) => {
		if (!available.includes(id)) return;
		setDraft(customReportDraft(id, localDateString()));
		setResult(undefined);
		setBusy(false);
		setError("");
		setNotice("");
	};
	const store = (next: CustomReportPreset[]) => {
		if (!storageKey) return;
		try {
			localStorage.setItem(storageKey, JSON.stringify(next));
			setPresets(next);
			setNotice("حُفظت إعدادات القالب على هذا الجهاز فقط.");
		} catch {
			setError("تعذّر حفظ إعدادات القالب على هذا الجهاز.");
		}
	};
	const active = (signal: AbortSignal) =>
		!signal.aborted &&
		!!entry &&
		dataStore.workspaceEntryScope(user.id) === entry &&
		apiService.getCurrentUser().id === user.id &&
		validate(apiService.getCurrentUser(), draft, categories);
	const failure = (e: unknown) =>
		e instanceof ApiError && [401, 403, 404].includes(e.status)
			? "لم يعد التقرير متاحًا لهذا الحساب. لم يُصدّر شيء."
			: e instanceof Error
				? e.message
				: "تعذّر التحقق من التقرير.";
	async function run(event: FormEvent) {
		event.preventDefault();
		if (!valid || !boundary.current || busy) return;
		const signal = boundary.current.signal,
			req = new AbortController();
		controller.current = req;
		setBusy(true);
		setError("");
		setNotice("");
		setResult(undefined);
		try {
			const value = await load(user, draft, categories, req.signal);
			if (active(signal) && !req.signal.aborted) {
				focusResult.current = true;
				setResult({ key, value });
				if (value.meta) setMeta({ key: sourceKey, ...value.meta });
			}
		} catch (e) {
			if (!signal.aborted && !req.signal.aborted) setError(failure(e));
		} finally {
			if (controller.current === req) {
				controller.current = undefined;
				setBusy(false);
			}
		}
	}
	async function exportReport(format: "csv" | "print") {
		if (!visible || !boundary.current || !valid || busy) return;
		const signal = boundary.current.signal,
			original = visible,
			req = new AbortController();
		controller.current = req;
		setBusy(true);
		setError("");
		setNotice("");
		const authorize = async (checkSignal: AbortSignal) => {
			if (!active(signal) || checkSignal.aborted) return false;
			try {
				const fresh = await load(
					apiService.getCurrentUser(),
					draft,
					categories,
					checkSignal,
				);
				if (!active(signal) || checkSignal.aborted) return false;
				await verifyAuthority(apiService.getCurrentUser(), checkSignal);
				if (!active(signal) || checkSignal.aborted) return false;
				if (!sameResult(original, fresh)) {
					setResult({ key, value: fresh });
					setNotice("تغيّرت الأرقام؛ راجع التقرير المحدّث ثم أعد التصدير.");
					return false;
				}
				return true;
			} catch (e) {
				if (!signal.aborted && !checkSignal.aborted) {
					setResult(undefined);
					setError(failure(e));
				}
				return false;
			}
		};
		try {
			if (!(await authorize(req.signal))) return;
			const rows = reportCsvRows(draft, original.projection, [
				"النطاق",
				original.scope + " · أُعد في " + original.prepared,
			]);
			const fileName = fileNameOf("تقرير مدار", def.title, localDateString());
			if (format === "csv") downloadCsv(fileName, rows);
			else {
				const columns = def.metrics.filter((m) => draft.metrics.includes(m.id));
				await exportDocument(
					{
						title: def.title,
						fileName,
						organization: c.settings.organizationName,
						orientation: columns.length > 3 ? "landscape" : "portrait",
						blocks: [
							{
								t: "meta",
								rows: [
									["النطاق", original.scope],
									["أُعد في (UTC)", original.prepared],
									["الوحدة", def.unit],
								],
							},
							{ t: "paragraph", text: original.projection.note },
							{
								t: "table",
								head: [def.dimension, ...columns.map((m) => m.label)],
								rows: original.projection.rows.map((r) => ({
									cells: [
										r.label,
										...columns.map((m) =>
											r.values[m.id] === null || r.values[m.id] === undefined
												? "غير متاح"
												: number.format(r.values[m.id]!),
										),
									],
								})),
							},
						],
					},
					"pdf",
					authorize,
				);
			}
		} finally {
			if (controller.current === req) {
				controller.current = undefined;
				setBusy(false);
			}
		}
	}

	if (!available.length)
		return <p role="status">لا تتوفر تقارير مخصصة لحسابك.</p>;
	const columns = def.metrics.filter((m) => draft.metrics.includes(m.id));
	const rows = visible?.projection.rows ?? [];
	const allowDistribution = def.chartPartition && columns.length === 1;
	const eligiblePresets = presets.filter((p) =>
		available.includes(p.draft.template),
	);
	const options = (
		ids: string[] | undefined,
		labels: Record<string, string>,
		saved: string,
	) => {
		const list = [...(ids || [])];
		if (saved && !list.includes(saved)) list.push(saved);
		return list.map((id) => (
			<option key={id} value={id}>
				{labels[id] || "نطاق محفوظ يحتاج التحقق"}
			</option>
		));
	};
	return (
		<section aria-label="منشئ التقارير المخصصة" className="min-w-0 space-y-4">
			<header className="workspace-heading no-print">
				<div>
					<h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
						<BarChart3 className="size-5 text-blue-700" />
						منشئ التقارير المخصصة
					</h1>
					<p className="mt-1 text-sm text-slate-600">
						اختر تقريرًا معتمد المصدر وأبعاده ومؤشراته. تُجلب الأرقام من الخادم
						حسب صلاحياتك.
					</p>
				</div>
				{onManagement&&<button type="button" className={secondary} onClick={onManagement}>تخصيص تقارير الإدارة والتشغيل</button>}
				<button type="button" className={secondary} onClick={onBack}>
					العودة إلى التقارير
				</button>
			</header>
			<form
				onSubmit={run}
				className="no-print min-w-0 rounded-xl border border-slate-200 bg-white p-3 sm:p-4 space-y-4"
			>
				<div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-4">
					<label className="sm:col-span-2 grid gap-1 min-w-0 text-sm font-semibold">
						نوع التقرير
						<select
							aria-label="نوع التقرير"
							className={field}
							value={draft.template}
							onChange={(e) =>
								changeTemplate(e.target.value as CustomReportTemplate)
							}
						>
							{available.map((id) => (
								<option key={id} value={id}>
									{customTemplate(id).title}
								</option>
							))}
						</select>
					</label>
					{def.source !== "operations" && (
						<label className="grid gap-1 min-w-0 text-sm font-semibold">
							المحطة
							<select
								aria-label="المحطة"
								className={field}
								value={draft.station}
								onChange={(e) => update({ station: e.target.value })}
							>
								{def.source === "news" && c.allNewsStationsAllowed ? (
									<option value="ALL">كل المحطات المتاحة</option>
								) : (
									<option value={def.source === "news" ? "ALL" : ""}>
										اختر محطة
									</option>
								)}
								{c.allowed.map((s) => (
									<option key={s.id} value={s.id}>
										{s.name}
									</option>
								))}
							</select>
						</label>
					)}
					{def.source === "news" && draft.template !== "news-category" && (
						<label className="grid gap-1 min-w-0 text-sm font-semibold">
							تصنيف الأخبار
							<select
								className={field}
								value={draft.category}
								onChange={(e) => update({ category: e.target.value })}
							>
								<option value="">كل التصنيفات</option>
								{Object.entries(c.categoryLabels).map(([id, label]) => (
									<option key={id} value={id}>
										{label}
									</option>
								))}
							</select>
						</label>
					)}
					{def.date === "range" && (
						<>
							<label className="grid gap-1 min-w-0 text-sm font-semibold">
								من تاريخ
								<GregorianDateField
									aria-label="من تاريخ"
									type="date"
									className={field}
									value={draft.from}
									required
									onChange={(e) => update({ from: e.target.value })}
								/>
							</label>
							<label className="grid gap-1 min-w-0 text-sm font-semibold">
								إلى تاريخ
								<GregorianDateField
									aria-label="إلى تاريخ"
									type="date"
									className={field}
									value={draft.to}
									required
									onChange={(e) => update({ to: e.target.value })}
								/>
							</label>
						</>
					)}
					{def.date === "rolling" && (
						<>
							<label className="grid gap-1 min-w-0 text-sm font-semibold">
								الفترة
								<select
									className={field}
									value={draft.days}
									onChange={(e) => update({ days: e.target.value })}
								>
									{["7", "30", "90", "365"].map((days) => (
										<option key={days} value={days}>
											آخر {days} يومًا
										</option>
									))}
								</select>
							</label>
							<label className="grid gap-1 min-w-0 text-sm font-semibold">
								القسم
								<select
									className={field}
									value={draft.department}
									onChange={(e) => update({ department: e.target.value })}
								>
									<option value="">كل الأقسام المتاحة</option>
									{options(
										currentMeta?.departmentIds,
										c.departments,
										draft.department,
									)}
								</select>
							</label>
							<label className="grid gap-1 min-w-0 text-sm font-semibold">
								تصنيف العمل
								<select
									className={field}
									value={draft.category}
									onChange={(e) => update({ category: e.target.value })}
								>
									<option value="">كل التصنيفات المتاحة</option>
									{options(
										currentMeta?.categoryIds,
										c.operationsLabels,
										draft.category,
									)}
								</select>
							</label>
							{!currentMeta && (
								<p className="self-end text-xs text-slate-600">
									اعرض التقرير أولًا لجلب الأقسام والتصنيفات المتاحة لحسابك.
								</p>
							)}
						</>
					)}
				</div>
				<div className="grid gap-3 border-t border-slate-200 pt-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
					<fieldset className="min-w-0">
						<legend className="text-sm font-bold mb-1">
							المؤشرات والأعمدة
						</legend>
						<div className="flex flex-wrap gap-x-3 gap-y-1">
							{def.metrics.map((m) => (
								<label
									key={m.id}
									className="inline-flex min-h-11 items-center gap-2 text-sm"
								>
									<input
										type="checkbox"
										checked={draft.metrics.includes(m.id)}
										disabled={
											columns.length === 1 && draft.metrics.includes(m.id)
										}
										onChange={(e) =>
											update({
												metrics: e.target.checked
													? [...draft.metrics, m.id]
													: draft.metrics.filter((id) => id !== m.id),
												chart:
													draft.chart === "distribution"
														? "comparison"
														: draft.chart,
											})
										}
									/>
									{m.label}
								</label>
							))}
						</div>
					</fieldset>
					<label className="grid content-start gap-1 text-sm font-semibold">
						طريقة العرض
						<select
							aria-label="طريقة العرض"
							className={field}
							value={draft.chart}
							onChange={(e) =>
								update({ chart: e.target.value as CustomReportDraft["chart"] })
							}
						>
							<option value="comparison">أعمدة وجدول</option>
							{allowDistribution && (
								<option value="distribution">توزيع دائري وجدول</option>
							)}
							<option value="table">جدول فقط</option>
						</select>
					</label>
				</div>
				<p className="text-xs text-slate-600">
					{def.date === "range"
						? "الفترة لا تتجاوز 366 يومًا."
						: def.date === "today"
							? "الحالة الحالية؛ لا تُعد إحصاءً تاريخيًا."
							: "نطاق متحرك حسب الأيام يدعمه تقرير العمل الحالي."}{" "}
					الوحدة: {def.unit}.
				</p>
				<button className={primary} type="submit" disabled={!valid || busy}>
					{busy ? "جارٍ التحقق…" : "عرض التقرير المخصص"}
				</button>
				{!valid && (
					<p className="text-xs text-slate-600">
						اختر نطاقًا مسموحًا وتواريخ صحيحة.
					</p>
				)}
			</form>
			<section
				aria-label="قوالب التقارير"
				className="no-print min-w-0 rounded-xl border border-slate-200 bg-white p-3 sm:p-4 space-y-3"
			>
				<h2 className="text-sm font-bold">قوالبي على هذا الجهاز</h2>
				<p className="text-xs text-slate-600">
					تُحفظ اختياراتك لا بيانات التقرير، وتُعاد مراجعة صلاحياتها عند
					الاستخدام.
				</p>
				<div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
					<label className="grid gap-1 text-sm font-semibold">
						اسم القالب
						<input
							aria-label="اسم القالب"
							className={field}
							maxLength={80}
							value={name}
							onChange={(e) => setName(e.target.value)}
						/>
					</label>
					<button
						type="button"
						className={secondary + " self-end"}
						disabled={
							!storageKey ||
							!valid ||
							!name.trim() ||
							(presets.length >= 20 &&
								!presets.some((p) => p.name === name.trim()))
						}
						onClick={() => {
							store([
								...presets.filter((p) => p.name !== name.trim()),
								{ name: name.trim(), draft: parseCustomReportDraft(draft)! },
							]);
							setName("");
						}}
					>
						حفظ القالب على هذا الجهاز
					</button>
				</div>
				<div className="grid grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap">
					<label className="col-span-2 grid flex-1 min-w-0 gap-1 text-sm font-semibold">
						القوالب المحفوظة
						<select
							aria-label="القوالب المحفوظة"
							className={field}
							value={selected}
							onChange={(e) => setSelected(e.target.value)}
						>
							<option value="">اختر قالباً</option>
							{eligiblePresets.map((p) => (
								<option key={p.name} value={p.name}>
									{p.name}
								</option>
							))}
						</select>
					</label>
					<button
						type="button"
						className={secondary}
						disabled={!selected}
						onClick={() => {
							const p = eligiblePresets.find((p) => p.name === selected);
							if (p) {
								setDraft({ ...p.draft });
								setResult(undefined);
								setError("");
								setNotice(
									"تم اختيار القالب؛ اعرض التقرير للتحقق من النطاق والأرقام.",
								);
								setBusy(false);
							}
						}}
					>
						استخدام القالب
					</button>
					<button
						type="button"
						className={secondary}
						disabled={!selected}
						onClick={() => {
							store(presets.filter((p) => p.name !== selected));
							setSelected("");
						}}
					>
						حذف القالب
					</button>
				</div>
			</section>
			{error && (
				<p
					role="alert"
					className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
				>
					{error}
				</p>
			)}
			{notice && (
				<p role="status" className="text-sm text-slate-700">
					{notice}
				</p>
			)}
			{visible && valid && (
				<section
					aria-label="نتائج التقرير المخصص"
					ref={resultRef}
					tabIndex={-1}
					className="scroll-mt-24 min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-3 sm:p-4"
				>
					<div className="flex flex-wrap items-start justify-between gap-2">
						<div className="min-w-0">
							<h2 className="text-base font-bold">{def.title}</h2>
							<p className="text-xs text-slate-600 wrap-anywhere">
								{visible.scope}
							</p>
							<p className="mt-1 text-xs text-slate-600">
								{visible.projection.note}
							</p>
						</div>
						<div className="no-print flex flex-wrap gap-2">
							<button
								type="button"
								className={secondary}
								disabled={busy}
								onClick={() => void exportReport("csv")}
							>
								<Download size={16} />
								تصدير التقرير المخصص CSV
							</button>
							<button
								type="button"
								className={secondary}
								disabled={busy}
								onClick={() => void exportReport("print")}
							>
								<Printer size={16} />
								معاينة الطباعة
							</button>
						</div>
					</div>
					{rows.length === 0 ? (
						<p role="status" className="rounded-lg bg-slate-50 p-3 text-sm">
							لا توجد نتائج للفلاتر الحالية.
						</p>
					) : (
						<>
							{draft.chart === "comparison" && (
								<ComparisonChart
									title={def.title}
									unit={def.unit}
									description={
										rows.length > 24
											? "تُعرض أول 24 مجموعة في الرسم، بينما يتضمن الجدول والتصدير جميع المجموعات."
											: undefined
									}
									points={rows.slice(0, 24).map((r) => ({
										id: r.id,
										label: r.label,
										values: columns.map((m) => r.values[m.id] ?? null),
									}))}
									series={columns.map((m) => ({ id: m.id, label: m.label }))}
								/>
							)}
							{draft.chart === "distribution" &&
								allowDistribution &&
								rows.length > 16 && (
									<p role="status" className="text-sm text-slate-600">
										عدد المجموعات كبير لعرض توزيع دائري مقروء. يحتوي الجدول جميع
										القيم.
									</p>
								)}
							{draft.chart === "distribution" &&
								allowDistribution &&
								rows.length <= 16 && (
									<DistributionChart
										title={def.title}
										unit={def.unit}
										rows={rows.map((r) => ({
											id: r.id,
											label: r.label,
											value: r.values[columns[0].id] ?? NaN,
										}))}
									/>
								)}
							<div
								role="region"
								aria-label="جدول التقرير المخصص"
								tabIndex={0}
								className="min-w-0 overflow-x-auto rounded-lg border border-slate-200"
							>
								<table className="w-full min-w-max text-sm">
									<thead>
										<tr className="bg-slate-50 border-b border-slate-200">
											<th scope="col" className="p-3 text-start">
												{def.dimension}
											</th>
											{columns.map((m) => (
												<th key={m.id} scope="col" className="p-3">
													{m.label}
												</th>
											))}
										</tr>
									</thead>
									<tbody>
										{rows.map((r) => (
											<tr
												key={r.id}
												className="border-b last:border-0 border-slate-200"
											>
												<th
													scope="row"
													className="max-w-56 wrap-anywhere p-3 text-start font-medium"
												>
													{r.label}
												</th>
												{columns.map((m) => (
													<td
														key={m.id}
														className="p-3 text-center tabular-nums"
													>
														{r.values[m.id] === null ||
														r.values[m.id] === undefined
															? "غير متاح"
															: number.format(r.values[m.id]!)}
													</td>
												))}
											</tr>
										))}
									</tbody>
								</table>
							</div>
						</>
					)}
				</section>
			)}
		</section>
	);
}
