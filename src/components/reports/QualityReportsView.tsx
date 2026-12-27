import { GregorianDateField } from '../common/GregorianDateReadback';
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowRight, Download, ShieldCheck } from "lucide-react";
import { apiService } from "../../services/api";
import { apiFetch, ApiError } from "../../services/http";
import { dataStore } from "../../services/dataStore";
import { RbacService } from "../../services/rbacService";
import { downloadCsv } from "../../services/csvExport";
import { loadOperationalTaskReport } from "../../services/operationalTaskReport";
import { navigateTo } from "../../services/uiEvents";
import { useLiveData } from "../../hooks/useLiveData";
import {
	addDaysIso,
	fromLocalInputValue,
	localDateString,
} from "../../shared/dates";
import { basisZone } from "../../shared/dateFormat";
import {
	stationsOf,
	stationScope,
	hasStationScopeRestriction,
	stationGroupsOf,
} from "../../shared/stations";
import { managerScope } from "../../shared/managerToday";
import { assignedWorkOnly } from "../../shared/assignedWork";
import { departmentsOf } from "../../shared/departments";
import { allowsModuleScopes, moduleSubject } from "../../shared/moduleAccess";
import { findUserRole } from "../../shared/rbac";
import { isOperationalTaskDateRange } from "../../shared/operationalTaskMetrics";
import {
	qualityTaskMetrics,
	qualityOperationalMetrics,
	qualityWorkLogMetrics,
	qualityNewsMetrics,
	type QualityProjection,
} from "../../shared/qualityReports";
import type { summarizeOperationalWork } from "../../shared/operationalReports";
import type { workLogReportTotals } from "../../shared/workLogReport";
import type { NewsReport } from "../../shared/newsReport";
import type { User } from "../../types";
import { ReportBarChart } from "./ReportBarChart";
const sourceLabels = {
	tasks: "متابعة المهام والمراجعة",
	operations: "الالتزام وأسباب التعطل",
	worklog: "رقابة سجل العمل",
	news: "رقابة التحرير",
} as const;
type Source = keyof typeof sourceLabels;
const input =
	"block min-h-11 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900";
const secondary =
	"inline-flex min-h-11 min-w-0 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50";
const primary =
	"inline-flex min-h-11 min-w-0 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50";
const number = new Intl.NumberFormat("ar", { maximumFractionDigits: 2 });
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
function stationOptions(user: User, source: Source) {
	const settings = apiService.getSettings(),
		all = stationsOf(settings),
		groups = stationGroupsOf(settings);
	const scope =
		source === "news"
			? managerScope(
					user,
					all,
					RbacService.hasPermission(user, "workload.view_all"),
					groups,
				)
			: !hasStationScopeRestriction(user) &&
					RbacService.hasPermission(user, "system.settings")
				? new Set(all.map((s) => s.id))
				: stationScope(all, user, groups);
	const subject = moduleSubject(
		user,
		findUserRole(user, RbacService.getRoleDefinitions())?.id,
		departmentsOf(settings),
	);
	return all.filter(
		(s) =>
			scope.has(s.id) &&
			allowsModuleScopes(settings.moduleAccess, "reports", subject, s.id) &&
			allowsModuleScopes(
				settings.moduleAccess,
				source === "news" ? "news" : "tasks",
				subject,
				s.id,
			),
	);
}
function sourcesOf(user: User): Source[] {
	if (
		!RbacService.hasPermission(user, "reports.export") ||
		!RbacService.canOpenScreen(user, "reports") ||
		!RbacService.canUseModule(user, "reports")
	)
		return [];
	const tasks = RbacService.canOpenScreen(user, "tasks");
	const list: Source[] = [];
	if (tasks && stationOptions(user, "tasks").length) list.push("tasks");
	if (tasks || RbacService.canOpenScreen(user, "cards"))
		list.push("operations");
	if (
		RbacService.canOpenScreen(user, "work-log-reports") &&
		stationOptions(user, "worklog").length
	)
		list.push("worklog");
	if (
		RbacService.hasPermission(user, "news.view") &&
		RbacService.canUseModule(user, "news") &&
		!assignedWorkOnly((p) => RbacService.hasPermission(user, p)) &&
		stationOptions(user, "news").length
	)
		list.push("news");
	return list;
}
export const canOpenQualityReports = (user: User) => sourcesOf(user).length > 0;
async function checkUser(user: User, signal: AbortSignal) {
	const fresh = await apiFetch<{
		user: User;
		permissions: string[];
		mustChangePassword?: boolean;
	}>("/api/v1/auth/me", { cache: "no-store", signal });
	if (
		!fresh?.user ||
		fresh.mustChangePassword ||
		fresh.user.isActive === false ||
		binding(user) !== binding(fresh.user) ||
		!fresh.permissions.includes("reports.export")
	)
		throw new ApiError(403, "تغيّرت صلاحية التقرير.");
}
interface Filter {
	source: Source;
	station: string;
	from: string;
	to: string;
	days: string;
}
interface Snapshot {
	projection: QualityProjection;
	canExport: boolean;
	scope: string;
	prepared: string;
}
function valid(user: User, f: Filter) {
	return (
		sourcesOf(user).includes(f.source) &&
		(f.source === "operations"
			? ["7", "30", "90", "365"].includes(f.days)
			: stationOptions(user, f.source).some((s) => s.id === f.station) &&
				isOperationalTaskDateRange(f.from, f.to))
	);
}
async function load(
	user: User,
	f: Filter,
	signal: AbortSignal,
): Promise<Snapshot> {
	if (!valid(user, f)) throw new Error("اختر نطاقًا مسموحًا وفترة صحيحة.");
	await checkUser(user, signal);
	let projection: QualityProjection;
	let canExport = true;
	let scope = "";
	let prepared = new Date().toISOString();
	const q = new URLSearchParams({ station: f.station, from: f.from, to: f.to });
	const station = stationOptions(user, f.source).find(
		(s) => s.id === f.station,
	)?.name;
	const range = f.from + " إلى " + f.to;
	if (f.source === "tasks") {
		const { report } = await loadOperationalTaskReport(
			{ station: f.station, from: f.from, to: f.to },
			signal,
		);
		if (!report.sourceComplete) throw new Error("مصدر التقرير غير مكتمل.");
		projection = qualityTaskMetrics(report);
		prepared = report.asOf;
		scope = station + " · " + range + " · " + report.timeZone;
	} else if (f.source === "operations") {
		const { data } = await apiFetch<{
			data: {
				complete: boolean;
				summary: ReturnType<typeof summarizeOperationalWork>;
			};
		}>(
			"/api/v1/data/operational-summary?" +
				new URLSearchParams({ days: f.days, department: "", category: "" }),
			{ cache: "no-store", signal },
		);
		if (!data?.complete) throw new Error("مصدر التقرير غير مكتمل.");
		projection = qualityOperationalMetrics(data.summary);
		scope = "آخر " + f.days + " يومًا · جميع الأعمال المتاحة لهذا الحساب";
	} else if (f.source === "worklog") {
		q.delete("station");
		q.set("stationId", f.station);
		q.set("includeRows", "0");
		const data = await apiFetch<{
			canReport: boolean;
			canExport: boolean;
			reportStations: { id: string }[];
			report: { totals: ReturnType<typeof workLogReportTotals> };
			timeZone: string;
		}>("/api/v1/work-log?" + q, { cache: "no-store", signal });
		if (!data.canReport || !data.reportStations.some((s) => s.id === f.station))
			throw new ApiError(403, "لا يتاح تقرير سجل العمل لهذه المحطة.");
		projection = qualityWorkLogMetrics(data.report.totals);
		canExport = data.canExport === true && RbacService.hasPermission(user, "workLog.export");
		scope =
			station +
			" · " +
			range +
			" · " +
			data.timeZone +
			" · الأقسام المتاحة للمدير";
	} else {
		const since = new Date(
				fromLocalInputValue(f.from + "T00:00"),
			).toISOString(),
			until = new Date(
				fromLocalInputValue(addDaysIso(f.to, 1) + "T00:00"),
			).toISOString();
		const { data } = await apiFetch<{ data: NewsReport }>(
			"/api/v1/reports/news?" +
				new URLSearchParams({
					station: f.station,
					category: "ALL",
					since,
					until,
				}),
			{ cache: "no-store", signal },
		);
		projection = qualityNewsMetrics(data);
		scope = station + " · " + range + " · " + (basisZone() || "توقيت الجهاز");
	}
	await checkUser(user, signal);
	return { projection, scope, prepared, canExport };
}
export function QualityReportsView({ onBack }: { onBack: () => void }) {
	const user = apiService.getCurrentUser();
	const options = sourcesOf(user);
	const entry = useSyncExternalStore(
		(cb) => dataStore.subscribe(cb),
		() => dataStore.workspaceEntryScope(user.id),
	);
	const revision = useLiveData(["users", "roles", "settings"]);
	const today = localDateString();
	const [filter, setFilter] = useState<Filter>(() => {
		const source = options[0] || "tasks";
		return {
			source,
			station:
				stationOptions(user, source).find((s) => s.id === user.stationId)?.id ||
				stationOptions(user, source)[0]?.id ||
				"",
			from: addDaysIso(today, -6),
			to: today,
			days: "30",
		};
	});
	const [result, setResult] = useState<{ key: string; snapshot: Snapshot }>();
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const controller = useRef<AbortController | undefined>(undefined);
	const key = JSON.stringify([entry, revision, binding(user), filter]);
	const currentKey = useRef(key);
	const resultRef = useRef<HTMLElement>(null);
	const focusResult = useRef(false);
	currentKey.current = key;
	useLayoutEffect(() => {
		setBusy(false);
		setError("");
		return () => {
			controller.current?.abort();
			controller.current = undefined;
		};
	}, [key]);
	const permitted = !!entry && valid(user, filter);
	const visible =
		permitted && result?.key === key ? result.snapshot : undefined;
	useLayoutEffect(() => {
		if (visible && focusResult.current && resultRef.current) {
			focusResult.current = false;
			resultRef.current.scrollIntoView({ block: "start" });
			resultRef.current.focus({ preventScroll: true });
		}
	}, [visible]);
	const change = (patch: Partial<Filter>) => {
		setFilter((old) => ({ ...old, ...patch }));
		setResult(undefined);
	};
	const selectSource = (source: Source) => {
		const choices = stationOptions(user, source);
		change({
			source,
			station:
				choices.find((s) => s.id === filter.station)?.id ||
				choices.find((s) => s.id === user.stationId)?.id ||
				choices[0]?.id ||
				"",
		});
	};
	async function run(exporting = false) {
		if (!permitted || busy || (exporting && !visible?.canExport)) return;
		controller.current?.abort();
		const token = new AbortController();
		controller.current = token;
		setBusy(true);
		setError("");
		const active = () =>
			!token.signal.aborted &&
			currentKey.current === key &&
			dataStore.workspaceEntryScope(user.id) === entry &&
			binding(apiService.getCurrentUser()) === binding(user) &&
			valid(apiService.getCurrentUser(), filter);
		try {
			const snapshot = await load(user, filter, token.signal);
			if (!active()) return;
			focusResult.current = !exporting;
			setResult({ key, snapshot });
			if (exporting && snapshot.canExport) {
				const { projection } = snapshot;
				downloadCsv("مدار-تقرير-الرقابة-والجودة", [
					[sourceLabels[filter.source]],
					[snapshot.scope],
					[snapshot.prepared],
					[projection.note],
					[
						"المؤشر",
						"القيمة",
						"الوحدة",
						"حد أدنى",
						"البسط",
						"المقام",
						"التعريف",
					],
					...projection.metrics.map((m) => [
						m.label,
						m.value ?? "غير متاح",
						m.unit,
						m.lowerBound ? "نعم" : "",
						m.numerator ?? "",
						m.denominator ?? "",
						m.note,
					]),
					[],
					["البند", "العدد"],
					...(projection.breakdown || []).map((r) => [r.label, r.value]),
				]);
			}
		} catch (e) {
			if (active()) {
				setResult(undefined);
				setError(
					e instanceof ApiError && [401, 403, 404].includes(e.status)
						? "لم يعد التقرير متاحًا لهذا الحساب. لم يُصدّر شيء."
						: e instanceof Error
							? e.message
							: "تعذر عرض التقرير.",
				);
			}
		} finally {
			if (active()) setBusy(false);
		}
	}
	const stationList = stationOptions(user, filter.source);
	if (!options.length) return null;
	return (
		<section
			dir="rtl"
			aria-label="الرقابة والجودة"
			className="grid min-w-0 gap-4"
		>
			<header className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
				<div className="min-w-0">
					<h2 className="flex items-center gap-2 text-xl font-bold text-slate-900">
						<ShieldCheck
							className="size-5 shrink-0 text-blue-700"
							aria-hidden
						/>
						الرقابة والجودة
					</h2>
					<p className="mt-1 max-w-prose text-sm text-slate-600">
						تابع الاستثناءات والالتزام والمراجعة اعتمادًا على السجلات الموثقة،
						ضمن صلاحياتك.
					</p>
				</div>
				<button type="button" className={secondary} onClick={onBack}>
					<ArrowRight size={16} aria-hidden />
					العودة للتقارير
				</button>
			</header>
			<div className="grid min-w-0 gap-3 rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
				<div
					className="flex flex-wrap gap-2"
					role="group"
					aria-label="مصادر الرقابة"
				>
					{options.map((s) => (
						<button
							type="button"
							key={s}
							className={s === filter.source ? primary : secondary}
							aria-pressed={s === filter.source}
							onClick={() => selectSource(s)}
						>
							{sourceLabels[s]}
						</button>
					))}
				</div>
				<form
					className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3"
					onSubmit={(e) => {
						e.preventDefault();
						void run();
					}}
				>
					{filter.source === "operations" ? (
						<label className="grid min-w-0 gap-1 text-sm font-semibold">
							الفترة
							<select
								className={input}
								value={filter.days}
								onChange={(e) => change({ days: e.target.value })}
							>
								{["7", "30", "90", "365"].map((d) => (
									<option key={d} value={d}>
										آخر {d} يومًا
									</option>
								))}
							</select>
						</label>
					) : (
						<>
							<label className="grid min-w-0 gap-1 text-sm font-semibold">
								المحطة
								<select
									aria-label="المحطة"
									className={input}
									value={filter.station}
									onChange={(e) => change({ station: e.target.value })}
								>
									{stationList.map((s) => (
										<option key={s.id} value={s.id}>
											{s.name}
										</option>
									))}
								</select>
							</label>
							<label className="grid min-w-0 gap-1 text-sm font-semibold">
								من تاريخ
								<GregorianDateField
									aria-label="من تاريخ"
									type="date"
									className={input}
									value={filter.from}
									onChange={(e) => change({ from: e.target.value })}
								/>
							</label>
							<label className="grid min-w-0 gap-1 text-sm font-semibold">
								إلى تاريخ
								<GregorianDateField
									aria-label="إلى تاريخ"
									type="date"
									className={input}
									value={filter.to}
									onChange={(e) => change({ to: e.target.value })}
								/>
							</label>
						</>
					)}
					<button
						type="submit"
						className={primary + " sm:col-span-full"}
						disabled={!permitted || busy}
					>
						{busy ? "جارٍ التحقق…" : "عرض تقرير الجودة"}
					</button>
				</form>
				{!permitted && (
					<p role="status" className="text-sm text-slate-600">
						اختر محطة مسموحًا بها وفترة صحيحة لا تتجاوز 366 يومًا.
					</p>
				)}
			</div>
			{error && (
				<p
					role="alert"
					className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-slate-900"
				>
					{error}
				</p>
			)}
			{busy && (
				<p role="status" className="text-sm text-slate-600">
					جارٍ تحديث بيانات الرقابة والتحقق من الصلاحية…
				</p>
			)}
			{visible && (
				<section
					ref={resultRef}
					tabIndex={-1}
					aria-label="نتائج الرقابة والجودة"
					className="grid min-w-0 gap-3 rounded-xl border border-slate-200 bg-white p-3 sm:p-4"
				>
					<div className="flex flex-wrap items-start justify-between gap-2">
						<div className="min-w-0">
							<h3 className="text-lg font-bold text-slate-900">
								{sourceLabels[filter.source]}
							</h3>
							<p className="break-words text-sm text-slate-600">
								{visible.scope}
							</p>
							<p className="text-xs text-slate-600">
								{visible.projection.note}
							</p>
						</div>
						{visible.canExport && <button
							type="button"
							className={secondary}
							onClick={() => void run(true)}
							disabled={busy}
						>
							<Download size={16} aria-hidden />
							تصدير تقرير الجودة CSV
						</button>}
					</div>
					<dl className="grid min-w-0 gap-2 sm:grid-cols-2 xl:grid-cols-3">
						{visible.projection.metrics.map((m) => (
							<div
								key={m.id}
								data-testid={"quality-" + m.id}
								className="min-w-0 rounded-lg border border-slate-200 p-3"
							>
								<dt className="text-sm font-semibold text-slate-800">
									{m.label}
								</dt>
								<dd className="my-1 text-xl font-bold tabular-nums text-slate-900">
									{m.value === null
										? "غير متاح"
										: `${m.lowerBound ? "على الأقل " : ""}${number.format(m.value)}${m.unit === "%" ? "%" : ""}`}
								</dd>
								<p className="text-xs leading-relaxed text-slate-600">
									{m.note}
									{m.denominator !== undefined &&
										m.numerator !== undefined &&
										` ${number.format(m.numerator)} من ${number.format(m.denominator)} عملًا.`}
								</p>
							</div>
						))}
					</dl>
					{!!visible.projection.breakdown?.length && (
						<ReportBarChart
							title={
								filter.source === "operations"
									? "أسباب التعطل في نطاق التقرير"
									: "توزيع الحالات الموثقة"
							}
							rows={visible.projection.breakdown.slice(0, 24)}
						/>
					)}
					{visible.projection.breakdown &&
						visible.projection.breakdown.length > 24 && (
							<p className="text-xs text-slate-600">
								يعرض الرسم أول 24 بندًا؛ يشمل CSV جميع البنود.
							</p>
						)}
					<div className="flex flex-wrap gap-2">
						<button type="button" className={secondary} onClick={onBack}>
							فتح التقارير التفصيلية
						</button>
						{filter.source === "tasks" &&
							RbacService.canOpenScreen(user, "tasks") && (
								<button
									type="button"
									className={secondary}
									onClick={() => navigateTo.emit("/tasks")}
								>
									فتح المهام
								</button>
							)}
						{filter.source === "worklog" && (
							<button
								type="button"
								className={secondary}
								onClick={() => navigateTo.emit("/work-log-reports")}
							>
								فتح تقارير سجل العمل
							</button>
						)}
						{filter.source === "news" &&
							RbacService.canOpenScreen(user, "news") && (
								<button
									type="button"
									className={secondary}
									onClick={() => navigateTo.emit("/news")}
								>
									فتح غرفة الأخبار
								</button>
							)}
					</div>
				</section>
			)}
			<aside className="rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-600">
				<strong className="text-slate-800">حدود القياس</strong>
				<p>
					لا يسجل هذا القسم حوادث الجودة أو الإجراءات التصحيحية أو نسبة الاعتماد
					من أول محاولة. هذه المؤشرات تحتاج سجلات موثقة مستقلة؛ لا يعرضها النظام
					كأصفار أو درجات افتراضية.
				</p>
			</aside>
		</section>
	);
}
