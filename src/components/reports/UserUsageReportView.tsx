import { useEffect, useRef, useState } from "react";
import { GregorianDateReadback } from "../common/GregorianDateReadback";
import {
	FileText,
	Download,
	Printer,
	RefreshCw,
	Save,
	Users,
} from "lucide-react";
import { apiService } from "../../services/api";
import { apiFetch } from "../../services/http";
import { dataStore } from "../../services/dataStore";
import { RbacService } from "../../services/rbacService";
import { useOnlineStatus } from "../../hooks/useOnlineStatus";
import { useLiveData } from "../../hooks/useLiveData";
import { addDaysIso, stationTimeZone } from "../../shared/dates";
import { stationWall } from "../../shared/stationTime";
import {
	ALL_USAGE,
	DEFAULT_USAGE_CONFIG,
	USAGE_REPORT_ENDPOINT,
	USAGE_SECTIONS,
	USAGE_SECTION_LABELS,
	canReadUsageReport,
	validUsageRange,
	type UsageSource,
	type UsageWork,
	type UsageFilters,
	type UsageReportConfig,
	type UsageWorkRow,
} from "../../shared/userUsageReport";
import { userUsageDocument } from "../../services/documents/userUsageDocument";
import {
	exportDocument,
	type ExportFormat,
} from "../../services/documents/exportDoc";
import type { DocBlock } from "../../services/documents/model";
import type { User } from "../../types";

const panel = "min-w-0 rounded-xl border border-slate-200 bg-white p-3 sm:p-4";
const button =
	"inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-blue-600";
const field =
	"min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900";
export const canOpenUserUsageReport = (user: User) =>
	RbacService.canOpenScreen(user, "reports") &&
	canReadUsageReport(user, (p) => RbacService.hasPermission(user, p));
type Snapshot = { source: UsageSource; work: UsageWork };
type Load = { key: string; snapshot?: Snapshot; error?: string };
const validCount = (v: unknown): v is number =>
	typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const keys = [
	"total",
	"counted",
	"recorded",
	"approved",
	"pending",
	"returned",
] as const;
async function readSnapshot(
	filters: UsageFilters,
	signal: AbortSignal,
): Promise<Snapshot> {
	const q = new URLSearchParams({ ...filters });
	const { data: source } = await apiFetch<{ data: UsageSource }>(
		USAGE_REPORT_ENDPOINT + "?" + q,
		{ signal, cache: "no-store" },
	);
	if (
		!source?.currentScope ||
		!Array.isArray(source.users) ||
		!Array.isArray(source.stations) ||
		!Array.isArray(source.departments)
	)
		throw new Error("invalid source");
	const ids = new Set(source.users.map((u) => u.id));
	let work: UsageWork = { available: false };
	// This preview is the same document used for Word, PDF and print. Other sections
	// remain exportable even when supervised work-log totals must be omitted.
	const actor = apiService.getCurrentUser();
	if (!RbacService.hasPermission(actor, "workLog.view") || !RbacService.hasPermission(actor, "workLog.export"))
		return { source, work };
	try {
		// The authoritative work-log report already provides scoped, deduplicated counts.
		// No titles, attachments, custom field contents, or private details are retained.
		const response = await apiFetch<{
			canReport?: boolean;
			canExport?: boolean;
			report?: { employees: UsageWorkRow[] };
		}>(
			"/api/v1/work-log?" +
				new URLSearchParams({
					from: filters.from,
					to: filters.to,
					includeRows: "0",
				}),
			{ signal, cache: "no-store" },
		);
		if (response.canReport && response.canExport === true && Array.isArray(response.report?.employees)) {
			const rows = response.report.employees.filter((row) => ids.has(row.id));
			if (rows.every((row) => keys.every((k) => validCount(row[k]))))
				work = {
					available: true,
					rows: rows.map(
						({
							id,
							total,
							counted,
							recorded,
							approved,
							pending,
							returned,
						}) => ({
							id,
							total,
							counted,
							recorded,
							approved,
							pending,
							returned,
						}),
					),
				};
		}
	} catch {
		/* Keep this source unavailable, not a fabricated zero. */
	}
	return { source, work };
}
function parseConfig(raw: unknown): UsageReportConfig {
	if (!raw || typeof raw !== "object") return DEFAULT_USAGE_CONFIG;
	const c = raw as Partial<UsageReportConfig>;
	const sections = Array.isArray(c.sections)
		? USAGE_SECTIONS.filter((x) => c.sections?.includes(x))
		: [];
	return {
		title:
			typeof c.title === "string"
				? c.title.slice(0, 100)
				: DEFAULT_USAGE_CONFIG.title,
		sections: sections.length ? sections : [...USAGE_SECTIONS],
		top: [5, 10, 20, 50].includes(Number(c.top)) ? Number(c.top) : 10,
		includeAdministrators: c.includeAdministrators === true,
	};
}
type Preset = { id: string; name: string; config: UsageReportConfig };
function loadPresets(key: string | null): Preset[] {
	if (!key) return [];
	try {
		const rows: unknown = JSON.parse(localStorage.getItem(key) || "[]");
		return Array.isArray(rows)
			? rows
					.slice(0, 12)
					.filter(
						(v) => v && typeof v.id === "string" && typeof v.name === "string",
					)
					.map((v) => ({
						id: String(v.id).slice(0, 80),
						name: String(v.name).slice(0, 100),
						config: parseConfig(v.config),
					}))
			: [];
	} catch {
		return [];
	}
}
function PreviewBlock({ block }: { block: DocBlock }) {
	if (block.t === "heading")
		return (
			<h3 className="border-b border-slate-200 pb-2 pt-3 text-base font-bold text-slate-900">
				{block.text}
			</h3>
		);
	if (block.t === "paragraph")
		return (
			<p
				className={
					"text-sm leading-relaxed " +
					(block.muted ? "text-slate-600" : "text-slate-900")
				}
			>
				{block.text}
			</p>
		);
	if (block.t === "meta")
		return (
			<dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
				{block.rows.map(([k, v], i) => (
					<div key={i} className="rounded-lg border border-slate-200 p-2">
						<dt className="text-xs text-slate-600">{k}</dt>
						<dd className="break-words text-sm font-semibold">{v}</dd>
					</div>
				))}
			</dl>
		);
	if (block.t === "metrics")
		return (
			<dl className="grid grid-cols-2 gap-2 lg:grid-cols-4">
				{block.items.map((m, i) => (
					<div
						key={i}
						className="min-w-0 rounded-lg border border-slate-200 p-3"
					>
						<dd className="text-2xl font-bold tabular-nums text-blue-700">
							{m.value}
						</dd>
						<dt className="text-sm font-semibold">{m.label}</dt>
						{m.note && <p className="mt-1 text-xs text-slate-600">{m.note}</p>}
					</div>
				))}
			</dl>
		);
	if (block.t === "table")
		return (
			<div
				className="max-w-full overflow-x-auto rounded-lg border border-slate-200"
				role="region"
				aria-label={block.head.join("، ")}
			>
				<table className="w-full min-w-[28rem] text-sm">
					<thead className="bg-slate-50">
						{
							<tr>
								{block.head.map((h, i) => (
									<th scope="col" key={i} className="p-2 text-start">
										{h}
									</th>
								))}
							</tr>
						}
					</thead>
					<tbody className="divide-y divide-slate-200">
						{block.rows.map((r, i) => (
							<tr key={i}>
								{r.cells.map((c, j) => (
									<td key={j} className="p-2 align-top break-words">
										{c}
									</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
				{!block.rows.length && (
					<p className="p-3 text-sm text-slate-600">
						لا توجد سجلات مطابقة في الفترة.
					</p>
				)}
			</div>
		);
	if (block.t === "list")
		return (
			<ul className="list-disc space-y-1 ps-5 text-sm">
				{block.items.map((s, i) => (
					<li key={i}>{s}</li>
				))}
			</ul>
		);
	return null;
}
export function UserUsageReportView({ onBack }: { onBack: () => void }) {
	const actor = apiService.getCurrentUser();
	const allowed = canOpenUserUsageReport(actor);
	const entry = dataStore.workspaceEntryScope(actor.id);
	const db = dataStore.workspaceDatabase(actor.id);
	const storageKey = db
		? "madar:usage-report:presets:" + JSON.stringify([actor.id, db])
		: null;
	const revision = useLiveData(["users", "roles", "settings"]);
	const { isOnline } = useOnlineStatus();
	const zone =
		stationTimeZone(apiService.getSettings().defaultTimezone) || "UTC";
	const today = stationWall(Date.now(), zone).date;
	const [filters, setFilters] = useState<UsageFilters>({
		from: addDaysIso(today, -29),
		to: today,
		stationId: ALL_USAGE,
		departmentId: ALL_USAGE,
	});
	const [config, setConfig] = useState<UsageReportConfig>(DEFAULT_USAGE_CONFIG);
	const [presets, setPresets] = useState<Preset[]>(() =>
		loadPresets(storageKey),
	);
	const [presetName, setPresetName] = useState("");
	const [presetId, setPresetId] = useState("");
	const [notice, setNotice] = useState("");
	const [attempt, setAttempt] = useState(0);
	const [loaded, setLoaded] = useState<Load>();
	const [options, setOptions] = useState<{
		key: string;
		stations: UsageSource["stations"];
		departments: UsageSource["departments"];
	}>();
	const [exporting, setExporting] = useState(false);
	const [exportError, setExportError] = useState("");
	const exportScope = useRef<AbortController | null>(null);
	const valid =
		!!entry &&
		allowed &&
		isOnline &&
		validUsageRange(filters.from, filters.to) &&
		filters.to <= today;
	const optionKey = JSON.stringify([entry, revision]);
	const key = JSON.stringify([optionKey, filters, attempt, isOnline]);
	const snapshot = valid && loaded?.key === key ? loaded.snapshot : undefined;
	const error = loaded?.key === key ? loaded.error : undefined;
	// A new account/database or permission revision cannot retain another account's options or reports.
	useEffect(() => {
		setPresets(loadPresets(storageKey));
		setPresetId("");
		setPresetName("");
		setConfig(DEFAULT_USAGE_CONFIG);
	}, [storageKey]);
	useEffect(() => {
		if (!valid) return;
		const controller = new AbortController();
		const still = () =>
			!controller.signal.aborted &&
			dataStore.workspaceEntryScope(actor.id) === entry;
		void readSnapshot(filters, controller.signal)
			.then((s) => {
				if (!still()) return;
				setLoaded({ key, snapshot: s });
				setOptions({
					key: optionKey,
					stations: s.source.stations,
					departments: s.source.departments,
				});
			})
			.catch(() => {
				if (still())
					setLoaded({
						key,
						error:
							"تعذّر قراءة التقرير ضمن هذا النطاق. راجع الفترة والصلاحيات وأعد التحديث.",
					});
			});
		return () => controller.abort();
	}, [key, valid, actor.id, entry, optionKey]); // key includes filters and revision
	const exportKey = JSON.stringify([key, config]);
	useEffect(() => {
		exportScope.current?.abort();
		exportScope.current = null;
		setExporting(false);
		setExportError("");
		return () => {
			exportScope.current?.abort();
		};
	}, [exportKey]);
	const liveOptions = options?.key === optionKey ? options : undefined;
	const setDays = (d: number) =>
		setFilters((v) => ({ ...v, from: addDaysIso(today, 1 - d), to: today }));
	function savePreset() {
		if (!storageKey || !presetName.trim()) return;
		const id =
			presets.find((p) => p.name === presetName.trim())?.id ??
			crypto.randomUUID();
		const next = [
			{
				id,
				name: presetName.trim().slice(0, 100),
				config: parseConfig(config),
			},
			...presets.filter((p) => p.id !== id),
		].slice(0, 12);
		try {
			localStorage.setItem(storageKey, JSON.stringify(next));
			setPresets(next);
			setPresetId(id);
			setNotice(
				"تم حفظ إعدادات القالب على هذا الجهاز دون حفظ بيانات الموظفين.",
			);
		} catch {
			setNotice("تعذّر حفظ القالب على الجهاز.");
		}
	}
	function removePreset() {
		if (!storageKey || !presetId) return;
		const next = presets.filter((p) => p.id !== presetId);
		try {
			localStorage.setItem(storageKey, JSON.stringify(next));
			setPresets(next);
			setPresetId("");
			setNotice("حُذف القالب المحلي.");
		} catch {
			setNotice("تعذّر حذف القالب.");
		}
	}
	async function exportReport(format: ExportFormat) {
		if (!snapshot || !config.sections.length || exporting || !entry) return;
		exportScope.current?.abort();
		const controller = new AbortController();
		exportScope.current = controller;
		setExporting(true);
		setExportError("");
		const still = () =>
			!controller.signal.aborted &&
			dataStore.workspaceEntryScope(actor.id) === entry &&
			canOpenUserUsageReport(apiService.getCurrentUser());
		const dataSignature = (s: Snapshot) =>
			JSON.stringify([
				s.source.filters,
				s.source.zone,
				s.source.stations,
				s.source.departments,
				s.source.users,
				s.source.loginComplete,
				s.source.activityComplete,
				s.work,
			]);
		try {
			const fresh = await readSnapshot(filters, controller.signal);
			if (!still()) return;
			// Reconcile before every export; the printed report must match what the user reviewed.
			if (dataSignature(fresh) !== dataSignature(snapshot)) {
				setLoaded({ key, snapshot: fresh });
				setExportError(
					"تغيّرت بيانات التقرير. راجع المعاينة المحدثة ثم صدّر مرة أخرى.",
				);
				return;
			}
			const document = userUsageDocument(fresh.source, fresh.work, config);
			const authorize = async (signal: AbortSignal) => {
				if (!still() || signal.aborted) return false;
				try {
					const current = await readSnapshot(filters, signal);
					const ok =
						still() &&
						!signal.aborted &&
						dataSignature(current) === dataSignature(fresh);
					if (!ok && still())
						setExportError(
							"تغيّرت البيانات أو الصلاحيات؛ حدّث التقرير قبل التصدير.",
						);
					return ok;
				} catch {
					return false;
				}
			};
			await exportDocument(document, format, authorize, controller.signal);
		} catch {
			if (still()) setExportError("تعذّر تجهيز الملف أو التحقق من الصلاحية.");
		} finally {
			if (exportScope.current === controller) setExporting(false);
		}
	}
	const doc = snapshot
		? userUsageDocument(snapshot.source, snapshot.work, config)
		: undefined;
	if (!allowed)
		return (
			<p role="status" className={panel}>
				تقرير نشاط الحسابات متاح للمسؤولين المخوّلين فقط.
			</p>
		);
	return (
		<div
			data-midone-workspace="user-usage-report"
			className="min-w-0 space-y-4"
		>
			<header className="workspace-heading flex flex-wrap justify-between gap-2">
				<div>
					<h1 className="text-xl font-bold text-slate-900">
						منشئ تقرير استخدام مدار
					</h1>
					<p className="text-sm text-slate-600">
						اختيار النطاق والمؤشرات، ومعاينة مستند إداري بهوية مدار.
					</p>
				</div>
				<button className={button} onClick={onBack}>
					العودة إلى التقارير
				</button>
			</header>
			<section aria-label="نطاق التقرير" className={panel + " space-y-3"}>
				<h2 className="flex items-center gap-2 font-bold">
					<Users size={17} className="text-blue-700" />
					نطاق التقرير
				</h2>
				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
					<label className="grid gap-1 text-sm font-semibold">
						من تاريخ
						<input
							className={field}
							type="date"
							lang="en-GB"
							aria-label="من تاريخ"
							aria-describedby="usage-from-date"
							value={filters.from}
							max={filters.to}
							onChange={(e) =>
								setFilters((v) => ({ ...v, from: e.target.value }))
							}
						/>
						<GregorianDateReadback id="usage-from-date" value={filters.from} />
					</label>
					<label className="grid gap-1 text-sm font-semibold">
						إلى تاريخ
						<input
							className={field}
							type="date"
							lang="en-GB"
							aria-label="إلى تاريخ"
							aria-describedby="usage-to-date"
							value={filters.to}
							min={filters.from}
							max={today}
							onChange={(e) =>
								setFilters((v) => ({ ...v, to: e.target.value }))
							}
						/>
						<GregorianDateReadback id="usage-to-date" value={filters.to} />
					</label>
					<label className="grid gap-1 text-sm font-semibold">
						المحطة
						<select
							className={field}
							value={filters.stationId}
							onChange={(e) =>
								setFilters((v) => ({ ...v, stationId: e.target.value }))
							}
						>
							<option value={ALL_USAGE}>كل المحطات المتاحة</option>
							{liveOptions?.stations.map((o) => (
								<option key={o.id} value={o.id}>
									{o.name}
								</option>
							))}
						</select>
					</label>
					<label className="grid gap-1 text-sm font-semibold">
						القسم
						<select
							className={field}
							value={filters.departmentId}
							onChange={(e) =>
								setFilters((v) => ({ ...v, departmentId: e.target.value }))
							}
						>
							<option value={ALL_USAGE}>كل الأقسام المتاحة</option>
							{liveOptions?.departments.map((o) => (
								<option key={o.id} value={o.id}>
									{o.name}
								</option>
							))}
						</select>
					</label>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					{[7, 30, 90].map((d) => (
						<button key={d} className={button} onClick={() => setDays(d)}>
							آخر {d} يومًا
						</button>
					))}
					<button
						className={button}
						disabled={!valid}
						onClick={() => setAttempt((a) => a + 1)}
					>
						<RefreshCw size={15} />
						تحديث التقرير
					</button>
					<button
						className={button}
						onClick={() =>
							setFilters({
								from: addDaysIso(today, -29),
								to: today,
								stationId: ALL_USAGE,
								departmentId: ALL_USAGE,
							})
						}
					>
						مسح الفلاتر
					</button>
				</div>
				<p className="text-xs text-slate-600">
					الفترة حتى 366 يومًا بحسب توقيت النظام ({zone}). التوزيع حسب انتساب
					الحسابات الحالي، لا تاريخ انتقالها.
				</p>
				{!validUsageRange(filters.from, filters.to) || filters.to > today ? (
					<p role="alert" className="text-sm text-amber-800">
						اختر فترة صحيحة لا تتجاوز 366 يومًا ولا تبدأ في المستقبل.
					</p>
				) : null}
			</section>
			<section aria-label="تخصيص التقرير" className={panel + " space-y-3"}>
				<h2 className="font-bold text-slate-900">تخصيص التقرير</h2>
				<div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
					<label className="grid gap-1 text-sm font-semibold">
						عنوان التقرير
						<input
							className={field}
							maxLength={100}
							value={config.title}
							onChange={(e) =>
								setConfig((c) => ({ ...c, title: e.target.value }))
							}
						/>
					</label>
					<label className="grid gap-1 text-sm font-semibold">
						عدد النتائج في الترتيب
						<select
							className={field}
							value={config.top}
							onChange={(e) =>
								setConfig((c) => ({ ...c, top: Number(e.target.value) }))
							}
						>
							{[5, 10, 20, 50].map((n) => (
								<option key={n} value={n}>
									{n}
								</option>
							))}
						</select>
					</label>
				</div>
				<fieldset className="min-w-0">
					<legend className="mb-2 text-sm font-semibold">أقسام المستند</legend>
					<div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
						{USAGE_SECTIONS.map((s) => (
							<label
								className="flex min-h-11 items-center gap-2 rounded-lg border border-slate-200 px-3 text-sm"
								key={s}
							>
								<input
									type="checkbox"
									checked={config.sections.includes(s)}
									onChange={(e) =>
										setConfig((c) => ({
											...c,
											sections: e.target.checked
												? USAGE_SECTIONS.filter(
														(x) => c.sections.includes(x) || x === s,
													)
												: c.sections.filter((x) => x !== s),
										}))
									}
								/>
								{USAGE_SECTION_LABELS[s]}
							</label>
						))}
					</div>
				</fieldset>
				<label className="flex min-h-11 items-center gap-2 text-sm">
					<input
						type="checkbox"
						checked={config.includeAdministrators}
						onChange={(e) =>
							setConfig((c) => ({
								...c,
								includeAdministrators: e.target.checked,
							}))
						}
					/>
					تضمين حسابات الإدارة في قوائم الترتيب
				</label>
				<div className="grid gap-3 border-t border-slate-200 pt-3 sm:grid-cols-2">
					<label className="grid gap-1 text-sm font-semibold">
						القوالب المحفوظة
						<select
							className={field}
							value={presetId}
							onChange={(e) => {
								const p = presets.find((x) => x.id === e.target.value);
								setPresetId(e.target.value);
								if (p) {
									setConfig(parseConfig(p.config));
									setPresetName(p.name);
								}
							}}
						>
							<option value="">اختر قالبًا</option>
							{presets.map((p) => (
								<option key={p.id} value={p.id}>
									{p.name}
								</option>
							))}
						</select>
					</label>
					<label className="grid gap-1 text-sm font-semibold">
						اسم القالب
						<input
							className={field}
							value={presetName}
							maxLength={100}
							onChange={(e) => setPresetName(e.target.value)}
						/>
					</label>
					<div className="flex flex-wrap gap-2">
						<button
							className={button}
							disabled={
								!storageKey || !presetName.trim() || !config.sections.length
							}
							onClick={savePreset}
						>
							<Save size={15} />
							حفظ القالب محليًا
						</button>
						<button
							className={button}
							disabled={!presetId}
							onClick={removePreset}
						>
							حذف القالب
						</button>
						<button
							className={button}
							onClick={() => {
								setConfig(DEFAULT_USAGE_CONFIG);
								setPresetId("");
							}}
						>
							الإعدادات الافتراضية
						</button>
					</div>
				</div>
				{notice && (
					<p role="status" className="text-xs text-slate-600">
						{notice}
					</p>
				)}
			</section>
			{!isOnline && (
				<p role="status" className={panel}>
					يلزم اتصال بالخادم؛ لا نعرض بيانات نشاط قديمة بوصفها تقريرًا حيًا.
				</p>
			)}
			{valid && !snapshot && !error && (
				<p role="status" className={panel}>
					جارٍ تحميل إحصاءات التقرير…
				</p>
			)}
			{error && (
				<p role="alert" className={panel}>
					{error}
				</p>
			)}
			{exportError && (
				<p role="alert" className={panel + " text-amber-800"}>
					{exportError}
				</p>
			)}
			{doc && config.sections.length > 0 && (
				<section
					data-testid="user-usage-report-loaded"
					aria-label="معاينة التقرير"
					className={panel + " space-y-4"}
				>
					<div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
						<div className="flex items-center gap-2">
							<img src="/icon-192.png" alt="" className="size-10 rounded-lg" />
							<div>
								<h2 className="font-bold">معاينة التقرير</h2>
								<p className="text-xs text-slate-600">
									مستند إداري جاهز للطباعة
								</p>
							</div>
						</div>
						<div className="flex flex-wrap gap-2">
							<button
								className={button}
								disabled={exporting}
								onClick={() => void exportReport("word")}
							>
								<Download size={15} />
								Word
							</button>
							<button
								className={button}
								disabled={exporting}
								onClick={() => void exportReport("pdf")}
							>
								<FileText size={15} />
								PDF
							</button>
							<button
								className={button}
								disabled={exporting}
								onClick={() => void exportReport("print")}
							>
								<Printer size={15} />
								معاينة الطباعة
							</button>
						</div>
					</div>
					<h2 className="text-xl font-bold text-slate-900">{doc.title}</h2>
					{doc.subtitle && (
						<p className="text-sm text-slate-600">{doc.subtitle}</p>
					)}
					{doc.blocks.map((block, i) => (
						<PreviewBlock key={i} block={block} />
					))}
				</section>
			)}
			{!config.sections.length && (
				<p role="status" className={panel}>
					اختر قسمًا واحدًا على الأقل لمعاينة التقرير وتصديره.
				</p>
			)}
		</div>
	);
}
