import { apiFetch } from "../../services/http";
import { useState, useEffect } from "react";
import { useLiveData } from "../../hooks/useLiveData";
import { apiService } from "../../services/api";
import { downloadCsv } from "../../services/csvExport";
import { RbacService } from "../../services/rbacService";
import { departmentsOf } from "../../shared/departments";
import { taskCategoriesOf } from "../../shared/taskCustomization";
import { stepStatusName, stepTypesOf } from "../../shared/productionCards";
import {
	summarizeOperationalWork,
	type ProductionStagesReport,
} from "../../shared/operationalReports";
import { WORKFLOW_TRACK_LABEL } from "../../shared/workflowTracks";
import { stationTimeZone } from "../../shared/dates";
import {
	stationGroupsOf,
	stationScope,
	stationsOf,
} from "../../shared/stations";
import { OperationalTaskReport, type TaskReportSelection } from "./OperationalTaskReport";
import { ReportBarChart } from "./ReportBarChart";

type Filters = { days: string; category: string; department: string };
type Preset = Filters & { name: string };
const initial: Filters = { days: "30", category: "", department: "" };
const count = new Intl.NumberFormat("ar");
const select =
	"min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm";
function readPresets(key: string): Preset[] {
	try {
		const value: unknown = JSON.parse(localStorage.getItem(key) || "[]");
		return Array.isArray(value)
			? value
					.filter(
						(item): item is Preset =>
							!!item &&
							typeof item === "object" &&
							["name", "days", "category", "department"].every(
								(field) => typeof item[field] === "string",
							),
					)
					.slice(0, 20)
			: [];
	} catch {
		return [];
	}
}
export function OperationalReports({ deferDisplay, ...selection }: TaskReportSelection & { deferDisplay: boolean }) {
	const revision = useLiveData(
		["tasks", "productionCards", "settings", "users", "roles"],
		30_000,
	);
	const user = apiService.getCurrentUser();
	const settings = apiService.getSettings();
	const departments = departmentsOf(settings);
	const canTasks = RbacService.canOpenScreen(user, "tasks");
	const canCards = RbacService.canOpenScreen(user, "cards");
	const allowed = canTasks || canCards;
	const storageKey = `madar:operational-report-presets:${user.id}`;
	const [filters, setFilters] = useState<Filters>(initial);
	const [presets, setPresets] = useState<Preset[]>(() =>
		readPresets(storageKey),
	);
	const [name, setName] = useState("");
	const [error, setError] = useState("");
	const query = new URLSearchParams(filters).toString();
	const [report, setReport] = useState<{
		query: string;
		revision: number;
		productionStages?: ProductionStagesReport;
		summary: ReturnType<typeof summarizeOperationalWork>;
		departmentIds: string[];
		categoryIds: string[];
	}>();
	const [loading, setLoading] = useState(true);
	useEffect(() => {
		if (!allowed) return;
		const controller = new AbortController();
		setLoading(true);
		void apiFetch<{
			data: {
				productionStages?: ProductionStagesReport;
				summary: ReturnType<typeof summarizeOperationalWork>;
				departmentIds: string[];
				categoryIds: string[];
			};
		}>(`/api/v1/data/operational-summary?${query}`, {
			signal: controller.signal,
		})
			.then((result) => {
				if (controller.signal.aborted) return;
				setReport({ ...result.data, query, revision });
				setError("");
			})
			.catch((failure) => {
				if (!controller.signal.aborted) {
					setReport(undefined);
					setError(failure.message || "تعذر تحميل التقرير الكامل");
				}
			})
			.finally(() => {
				if (!controller.signal.aborted) setLoading(false);
			});
		return () => controller.abort();
	}, [query, revision, allowed]);
	if (!allowed || deferDisplay) return null;
	const stations = stationsOf(settings);
	const scope = stationScope(stations, user, stationGroupsOf(settings));
	const taskStations = RbacService.hasPermission(user, "system.settings")
		? stations
		: stations.filter((station) => scope.has(station.id));
	const currentReport = report?.query === query ? report : undefined;
	const summary = currentReport?.summary || summarizeOperationalWork([]);
	const productionStages =
		canCards && !loading && currentReport?.revision === revision
			? currentReport.productionStages
			: undefined;

	const labels = new Map([
		...taskCategoriesOf(settings).map(
			(category) => [`task:${category.id}`, `مهمة: ${category.name}`] as const,
		),
		...stepTypesOf(settings).map(
			(type) => [`step:${type.id}`, `خطوة: ${type.name}`] as const,
		),
		["task:", "مهمة بلا تصنيف"],
	]);
	const label = (value: string) => labels.get(value) || "تصنيف سابق";
	const store = (next: Preset[]) => {
		try {
			localStorage.setItem(storageKey, JSON.stringify(next));
			setPresets(next);
			setError("");
		} catch {
			setError("تعذر حفظ التقرير على هذا الجهاز");
		}
	};
	return [
		canTasks && (
			<OperationalTaskReport
				{...selection}
				key="tasks"
				stations={taskStations}
				preferredStation={user.stationId}
				timeZone={stationTimeZone(settings.defaultTimezone) || "UTC"}
				revision={revision}
			/>
		),
		<section
			key="mixed"
			aria-label="تقارير إنجاز العمل"
			className="space-y-4 rounded-xl border border-slate-200 bg-white p-4"
		>
			{loading && (
				<p role="status" className="text-xs text-slate-600">
					جارٍ احتساب جميع الأعمال المتاحة…
				</p>
			)}
			<h2 className="text-sm font-bold text-slate-900">
				إنجاز المهام وخطوات التكليفات
			</h2>
			<p className="text-xs text-slate-600">
				ضمن الأعمال المتاحة لك فقط. تُنسب الأعمال المكتملة إلى تاريخ إكمالها،
				والباقية إلى تاريخ إنشائها. المتوسط من بدء التنفيذ الفعلي إلى الإكمال،
				ويستبعد السجلات ذات الأوقات الناقصة.
			</p>
			<div className="flex flex-wrap gap-2">
				<select
					aria-label="فترة تقرير العمل"
					className={select}
					value={filters.days}
					onChange={(event) =>
						setFilters({ ...filters, days: event.target.value })
					}
				>
					<option value="7">آخر 7 أيام</option>
					<option value="30">آخر 30 يوماً</option>
					<option value="90">آخر 90 يوماً</option>
					<option value="">كل الفترات</option>
				</select>
				<select
					aria-label="تصنيف تقرير العمل"
					className={select}
					value={filters.category}
					onChange={(event) =>
						setFilters({ ...filters, category: event.target.value })
					}
				>
					<option value="">كل التصنيفات</option>
					{(report?.categoryIds || []).map((category) => (
						<option key={category} value={category}>
							{label(category)}
						</option>
					))}
				</select>
				<select
					aria-label="قسم تقرير العمل"
					className={select}
					value={filters.department}
					onChange={(event) =>
						setFilters({ ...filters, department: event.target.value })
					}
				>
					<option value="">كل الأقسام</option>
					{departments
						.filter((department) =>
							report?.departmentIds.includes(department.id),
						)
						.map((department) => (
							<option key={department.id} value={department.id}>
								{department.name}
							</option>
						))}
				</select>
				<button
					type="button"
					className={select}
					disabled={loading || !currentReport}
					onClick={() =>
						downloadCsv("operational-report", [
							["المؤشر", "القيمة"],
							["إجمالي", summary.total],
							["مكتمل", summary.completed],
							["متوسط التنفيذ بالدقائق", summary.meanMinutes ?? ""],
							["عدد سجلات المتوسط", summary.timedCount],
							["الالتزام بالمواعيد %", summary.onTimeRate ?? ""],
							["عدد سجلات المواعيد", summary.deadlineCount],
							[],
							["التصنيف", "عدد"],
							...summary.categories.map((row) => [label(row.name), row.count]),
							[],
							["سبب التعطل", "عدد"],
							...summary.blockedReasons.map((row) => [row.name, row.count]),
						])
					}
				>
					تصدير CSV
				</button>
			</div>
			<dl className="grid gap-3 sm:grid-cols-4">
				{[
					["الأعمال", summary.total],
					["المكتملة", summary.completed],
					[
						`متوسط التنفيذ (${summary.timedCount} سجل)`,
						summary.meanMinutes === null
							? "—"
							: `${Math.round(summary.meanMinutes)} دقيقة`,
					],
					[
						`ضمن الموعد (${summary.deadlineCount} سجل)`,
						summary.onTimeRate === null
							? "—"
							: `${Math.round(summary.onTimeRate)}%`,
					],
				].map(([title, value]) => (
					<div key={String(title)} className="rounded-lg bg-slate-50 p-3">
						<dt className="text-xs text-slate-600">{title}</dt>
						<dd className="mt-1 text-xl font-bold text-slate-900">
							{loading || !currentReport ? "—" : value}
						</dd>
					</div>
				))}
			</dl>
			{currentReport && (
				<div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
					<ReportBarChart
						title="الأعمال حسب حالة الإنجاز"
						rows={[
							{ id: "completed", label: "مكتملة", value: summary.completed },
							{
								id: "other",
								label: "غير مكتملة",
								value: summary.total - summary.completed,
							},
						]}
					/>
					<ReportBarChart
						title="عدد الأعمال حسب التصنيف"
						rows={summary.categories.map((row) => ({
							id: row.name,
							label: label(row.name),
							value: row.count,
						}))}
					/>
					<ReportBarChart
						title="عدد الأعمال حسب سبب التعطل"
						rows={summary.blockedReasons.map((row) => ({
							id: row.name,
							label: row.name,
							value: row.count,
						}))}
					/>
				</div>
			)}
			{productionStages && (
				<section
					aria-label="مراحل خطوات التكليفات حسب المسار"
					className="space-y-3 border-t border-slate-100 pt-3"
				>
					<div>
						<h3 className="text-sm font-bold text-slate-900">
							مراحل خطوات التكليفات حسب المسار
						</h3>
						<p className="text-xs text-slate-600">
							تُحتسب كل خطوة مرة واحدة بحسب حالتها الحالية ومسار تكليفها، لا بحسب
							عدد المخرجات أو المهام. تشمل الخطوات المرتبطة بمحطة متاحة لك فقط،
							ضمن فلاتر التقرير. لا تُنسب الخطوات بلا محطة معروفة إلى محطة
							الموظف.
						</p>
					</div>
					{productionStages.tracks.length > 0 ? (
						<div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
							{productionStages.tracks.map(({ track, total, stages }) => (
								<ReportBarChart
									key={track}
									title={WORKFLOW_TRACK_LABEL[track]}
									unit={`${count.format(total)} خطوة`}
									rows={stages.map(({ stage, count }) => ({
										id: stage,
										label:
											stage === "UNKNOWN"
												? "حالة غير معروفة"
												: stepStatusName(stage),
										value: count,
									}))}
								/>
							))}
						</div>
					) : (
						<p className="text-xs text-slate-700">
							لا توجد خطوات بمحطة معروفة ضمن النطاق والفلاتر الحالية.
						</p>
					)}
				</section>
			)}
			<div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
				<input
					aria-label="اسم التقرير المحفوظ"
					value={name}
					maxLength={80}
					onChange={(event) => setName(event.target.value)}
					className={select}
					placeholder="اسم التقرير"
				/>
				<button
					type="button"
					className={select}
					disabled={!name.trim() || presets.length >= 20}
					onClick={() => {
						store([
							...presets.filter((preset) => preset.name !== name.trim()),
							{ ...filters, name: name.trim() },
						]);
						setName("");
					}}
				>
					حفظ إعدادات التقرير
				</button>
				{presets.map((preset, index) => (
					<span key={`${preset.name}:${index}`} className="inline-flex gap-1">
						<button
							type="button"
							className={select}
							onClick={() =>
								setFilters({
									days: preset.days,
									category: preset.category,
									department: preset.department,
								})
							}
						>
							{preset.name}
						</button>
						<button
							type="button"
							aria-label={`حذف التقرير ${preset.name}`}
							className={select}
							onClick={() => store(presets.filter((_, i) => i !== index))}
						>
							×
						</button>
					</span>
				))}
			</div>
			{error && (
				<p role="alert" className="text-xs text-rose-700">
					{error}
				</p>
			)}
		</section>,
	];
}
