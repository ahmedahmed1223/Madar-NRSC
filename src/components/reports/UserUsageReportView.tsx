import { useEffect, useRef, useState } from "react";
import { GregorianDateField } from "../common/GregorianDateReadback";
import {
	FileText,
	Copy,
	Table2,
	Download,
	Printer,
	RefreshCw,
	Save,
	ArrowRight,
	SlidersHorizontal,
	Settings2,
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
	USAGE_STATION_TITLE,
	USAGE_UNITS,
	USAGE_SECTION_LABELS,
	canReadUsageReport,
	validUsageRange,
	type UsageSource,
	type UsageWork,
	type UsageFilters,
	type UsageReportConfig,
} from "../../shared/userUsageReport";
import { userUsageDocument } from "../../services/documents/userUsageDocument";
import { usageStationSummary } from "../../shared/usageStationSummary";
import { UserUsageFilters } from "./UserUsageFilters";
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
async function readSnapshot(
	filters: UsageFilters,
	signal: AbortSignal,
	output = false,
): Promise<Snapshot> {
	const q = new URLSearchParams();
	for (const [key, value] of Object.entries(filters)) {
		if (value !== undefined) q.set(key, String(value));
	}
	if (output) q.set("output","1");
	if (!filters.from) q.set("history","1");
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
	if (output && !source.canExport) throw new Error("permission");
	return { source, work:source.work || {available:false} };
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
			<dl className="grid grid-cols-1 gap-3 py-2 text-sm sm:grid-cols-2 xl:grid-cols-4">
				{block.rows.map(([k, v], i) => (
					<div key={i} className="min-w-0">
						<dt className="text-xs text-slate-600">{k}</dt>
						<dd className="break-words font-semibold">{v}</dd>
					</div>
				))}
			</dl>
		);
	if (block.t === "metrics")
		return (
			<dl className="grid grid-cols-2 gap-x-3 gap-y-4 lg:grid-cols-4">
				{block.items.map((m, i) => (
					<div key={i} className="min-w-0">
						<dt className="text-sm font-semibold">{m.label}</dt>
						<dd className="text-xl font-bold tabular-nums text-blue-700">
							{m.value}
							{m.note && <span className="block text-xs font-normal text-slate-600">{m.note}</span>}
						</dd>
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
	const [showFilters, setShowFilters] = useState(false);
	const [showSetup, setShowSetup] = useState(false);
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
		employees: UsageSource["employees"];
	}>();
	const [exporting, setExporting] = useState(false);
	const [exportError, setExportError] = useState("");
	const exportScope = useRef<AbortController | null>(null);
	const valid =
		!!entry &&
		allowed &&
		isOnline &&
		validUsageRange(filters.from || filters.to, filters.to) &&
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
					employees: s.source.employees,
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
	async function exportReport(format: ExportFormat | "copy" | "excel") {
		if (!snapshot?.source.canExport || !config.sections.length || exporting || !entry) return;
		exportScope.current?.abort();
		const controller = new AbortController();
		exportScope.current = controller;
		setExporting(true);
		setExportError("");
		const still = () =>
			!controller.signal.aborted &&
			dataStore.workspaceEntryScope(actor.id) === entry &&
			canOpenUserUsageReport(apiService.getCurrentUser()) &&
			RbacService.hasPermission(apiService.getCurrentUser(), "reports.export");
		const dataSignature = (s: Snapshot) =>
			JSON.stringify([
				s.source.filters,
				s.source.zone,
				s.source.stations,
				s.source.departments,
				s.source.users,
				s.source.loginComplete,
				s.source.activityComplete,
				s.source.activityDateCount,
				s.source.notes,
				s.source.canExport,
				s.work,
			]);
		try {
			const fresh = await readSnapshot(filters, controller.signal, true);
			if (!still()) return;
			// Reconcile before every export; the printed report must match what the user reviewed.
			if (dataSignature(fresh) !== dataSignature(snapshot)) {
				setLoaded({ key, snapshot: fresh });
				setExportError(
					"تغيّرت بيانات التقرير. راجع المعاينة المحدثة ثم صدّر مرة أخرى.",
				);
				return;
			}
			const document = userUsageDocument(snapshot.source, snapshot.work, config);
			const authorize = async (signal: AbortSignal) => {
				if (!still() || signal.aborted) return false;
				try {
					const current = await readSnapshot(filters, signal, true);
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
			if (format === "copy") {
				if (!await authorize(controller.signal)) return;
				await navigator.clipboard.writeText(usageStationSummary(snapshot.source,snapshot.work,config)
					.map(line => "• " + line).join("\n"));
				if (still()) setNotice("نُسخ ملخص النشاط كنقاط.");
			} else if (format === "excel") {
				const { downloadUsageWorkbook } = await import("../../services/documents/userUsageSheet");
				await downloadUsageWorkbook(document,()=>authorize(controller.signal));
			} else await exportDocument(document, format, authorize, controller.signal);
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
	const period = filters.to === today
		? (!filters.from ? "all" : String([1,7,30,90].find(days=>filters.from===addDaysIso(today,1-days)) ?? "custom"))
		: "custom";
	const scope = [
		...(filters.stationIds ?? []).map(id=>liveOptions?.stations.find(s=>s.id===id)?.name),
		liveOptions?.departments.find(d=>d.id===filters.departmentId)?.name,
		liveOptions?.employees.find(p=>p.id===filters.employeeId)?.name,
		filters.unit && USAGE_UNITS[filters.unit],
	].filter(Boolean).join(" · ");
	return (
		<div data-midone-workspace="user-usage-report" className="min-w-0 space-y-3">
			<header className="flex items-center justify-between gap-2">
				<h1 className="text-lg font-bold text-slate-900">منشئ تقرير استخدام مدار</h1>
				<button type="button" className={button} onClick={onBack} aria-label="العودة إلى التقارير" title="العودة إلى التقارير">
					<ArrowRight size={17} aria-hidden/><span className="hidden sm:inline">العودة إلى التقارير</span>
				</button>
			</header>
			<section aria-label="نطاق التقرير" className="space-y-2">
				<div className="flex items-center gap-2">
					<select aria-label="فترة التقرير" className={field+" max-w-xs flex-1"} value={period} onChange={e=>{
						const value=e.target.value;
						if(value==="custom")setShowFilters(true);
						else if(value==="all")setFilters(v=>({...v,from:"",to:today}));
						else setDays(Number(value));
					}}>
						<option value="1">اليوم</option>
						{[7,30,90].map(d=><option key={d} value={d}>آخر {d} يومًا</option>)}
						<option value="all">منذ أول سجل متاح</option>
						<option value="custom">فترة مخصصة</option>
					</select>
					<button type="button" className={button} aria-expanded={showFilters} aria-controls="usage-scope" onClick={()=>setShowFilters(v=>!v)}>
						<SlidersHorizontal size={16} aria-hidden/>الفلاتر
					</button>
					<button type="button" className={button} aria-label="تحديث التقرير" title="تحديث التقرير" disabled={!valid} onClick={()=>setAttempt(a=>a+1)}>
						<RefreshCw size={16} aria-hidden/><span className="hidden sm:inline">تحديث التقرير</span>
					</button>
				</div>
				<p className="break-words text-xs text-slate-600">
					<bdi dir="ltr">{filters.from?filters.from.split("-").reverse().join("/")+" – ":""}{filters.to.split("-").reverse().join("/")}</bdi>
					{" · "}{scope||"جميع الحسابات المتاحة"}
				</p>
				<div id="usage-scope" hidden={!showFilters}>
				<div className={panel+" space-y-3"}>
				<div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 xl:grid-cols-3">
					<label className="grid gap-1 text-sm font-semibold">
						من تاريخ
						<GregorianDateField readbackId="usage-from-date"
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
					</label>
					<label className="grid gap-1 text-sm font-semibold">
						إلى تاريخ
						<GregorianDateField readbackId="usage-to-date"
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
					</label>
					<UserUsageFilters filters={filters} setFilters={setFilters} options={liveOptions} className={field} />
				</div>
				<div className="flex flex-wrap items-center gap-2">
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
					{filters.from ? "الفترة المخصصة حتى 366 يومًا" : "منذ أول سجل متاح"} بحسب توقيت النظام ({zone}).
					اختر كل نقطة مطلوبة على حدة. توزّع الحسابات وفق انتسابها الحالي وتصفّى العمليات حسب الوحدة.
				</p>
				</div>
				</div>
				{!validUsageRange(filters.from || filters.to, filters.to) || filters.to > today ? (
					<p role="alert" className="text-sm text-amber-800">
						اختر فترة صحيحة لا تتجاوز 366 يومًا ولا تبدأ في المستقبل.
					</p>
				) : null}
			</section>
			<section aria-label="تخصيص التقرير" className="space-y-2">
				<div className="flex flex-wrap items-center gap-2">
					<button type="button" className={button} aria-expanded={showSetup} aria-controls="usage-settings" onClick={()=>setShowSetup(v=>!v)}>
						<Settings2 size={16} aria-hidden/>تخصيص التقرير
					</button>
					<button type="button" className={button} onClick={() => {
						setConfig({ ...DEFAULT_USAGE_CONFIG, title: USAGE_STATION_TITLE,
							sections:["stationSummary","departments","modules","work","method"] });
						setPresetId("");
						setPresetName("");
					}}>{USAGE_STATION_TITLE}</button>
				</div>
				<div id="usage-settings" hidden={!showSetup}>
				<div className={panel+" space-y-3"}>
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
					className={panel + " space-y-2"}
				>
					<div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
						<div className="flex min-w-0 items-center gap-2">
							<img src="/icon-192.png" alt="" className="size-10 shrink-0 rounded-lg" />
							<div className="min-w-0">
								<h2 className="break-words text-lg font-bold text-slate-900">{doc.title}</h2>
								<p className="text-xs text-slate-600">
								{snapshot?.source.canExport ? "تتطابق مخرجات التقرير مع المعاينة" : "للعرض فقط ضمن النطاق المسموح"}
								</p>
							</div>
						</div>
						{snapshot?.source.canExport && <div className="flex flex-wrap gap-2">
							<button type="button" className={button} disabled={exporting}
								onClick={() => void exportReport("copy")}>
								<Copy size={15} />نسخ الملخص كنقاط
							</button>
							<button type="button" className={button} disabled={exporting}
								onClick={() => void exportReport("excel")}>
								<Table2 size={15} />Excel
							</button>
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
						</div>}
					</div>
					{doc.blocks.map((block, i) => i === 0 && block.t === "meta" ? (
						<details key={i} className="min-w-0 text-sm text-slate-700">
							<summary className="min-h-11 cursor-pointer py-2 font-semibold">تفاصيل النطاق ووقت القراءة</summary>
							<PreviewBlock block={block} />
						</details>
					) : <PreviewBlock key={i} block={block} />)}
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
