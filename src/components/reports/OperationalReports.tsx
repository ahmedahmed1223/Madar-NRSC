import { apiFetch } from "../../services/http";
import { useState, useEffect } from "react";
import { useLiveData } from "../../hooks/useLiveData";
import { apiService } from "../../services/api";
import { downloadCsv } from "../../services/csvExport";
import { RbacService } from "../../services/rbacService";
import { departmentsOf } from "../../shared/departments";
import { taskCategoriesOf } from "../../shared/taskCustomization";
import { stepTypesOf } from "../../shared/productionCards";
import { summarizeOperationalWork } from "../../shared/operationalReports";

type Filters = { days: string; category: string; department: string };
type Preset = Filters & { name: string };
const initial: Filters = { days: "30", category: "", department: "" };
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
function Bars({
	title,
	rows,
	label = (value) => value,
}: {
	title: string;
	rows: { name: string; count: number }[];
	label?: (value: string) => string;
}) {
	const max = Math.max(1, ...rows.map((row) => row.count));
	return (
		<div>
			<h3 className="text-xs font-bold text-slate-700">{title}</h3>
			{!rows.length && (
				<p className="mt-2 text-xs text-slate-500">
					لا توجد بيانات ضمن الفترة.
				</p>
			)}
			<ul className="mt-2 space-y-2">
				{rows.map((row) => (
					<li key={row.name} className="text-xs">
						<div className="flex justify-between gap-2">
							<span>{label(row.name)}</span>
							<b>{row.count}</b>
						</div>
						<div aria-hidden="true" className="mt-1 h-2 rounded bg-slate-100">
							<div
								className="h-2 rounded bg-blue-600"
								style={{ width: `${(100 * row.count) / max}%` }}
							/>
						</div>
					</li>
				))}
			</ul>
		</div>
	);
}
export function OperationalReports() {
	const revision = useLiveData(
		["tasks", "productionCards", "settings", "users"],
		30_000,
	);
	const user = apiService.getCurrentUser();
	const settings = apiService.getSettings();
	const departments = departmentsOf(settings);
	const canTasks = RbacService.canOpenScreen(user, "tasks");
	const canCards = RbacService.canOpenScreen(user, "cards");
	const storageKey = `madar:operational-report-presets:${user.id}`;
	const [filters, setFilters] = useState<Filters>(initial);
	const [presets, setPresets] = useState<Preset[]>(() =>
		readPresets(storageKey),
	);
	const [name, setName] = useState("");
	const [error, setError] = useState("");
	const [report, setReport] = useState<{
		summary: ReturnType<typeof summarizeOperationalWork>;
		departmentIds: string[];
		categoryIds: string[];
	}>();
	const [loading, setLoading] = useState(true);
	useEffect(() => {
		const controller = new AbortController();
		setLoading(true);
		const params = new URLSearchParams(filters);
		void apiFetch<{
			data: {
				summary: ReturnType<typeof summarizeOperationalWork>;
				departmentIds: string[];
				categoryIds: string[];
			};
		}>(`/api/v1/data/operational-summary?${params}`, {
			signal: controller.signal,
		})
			.then((result) => {
				setReport(result.data);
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
	}, [filters.days, filters.category, filters.department, revision]);
	if (!canTasks && !canCards) return null;
	const summary = report?.summary || summarizeOperationalWork([]);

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
	return (
		<section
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
					disabled={loading || !report}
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
							{loading || !report ? "—" : value}
						</dd>
					</div>
				))}
			</dl>
			<div className="grid gap-5 sm:grid-cols-2">
				<Bars title="توزيع التصنيفات" rows={summary.categories} label={label} />
				<Bars title="أسباب التعطل الحالية" rows={summary.blockedReasons} />
			</div>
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
		</section>
	);
}
