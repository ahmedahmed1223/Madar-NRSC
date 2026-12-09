import {
	TASK_HISTORY_NOTE,
	TASK_HISTORY_TITLE,
	taskHistoricalCompletionRows,
} from "../../shared/taskHistoricalCompletion";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { downloadCsv } from "../../services/csvExport";
import { exportDocument } from "../../services/documents/exportDoc";
import { ApiError } from "../../services/http";
import {
	formatTaskReportDate,
	formatTaskReportDuration,
	sameTaskExportScope,
	taskExceptionLabels,
	taskExportDocument,
	taskExportRows,
} from "../../services/operationalTaskExport";
import {
	loadOperationalTaskReport,
	type TaskReportData,
	type TaskReportFilter,
} from "../../services/operationalTaskReport";
import {
	blockageThresholds,
	taskReportWarning,
} from "../../services/taskReportWarning";
import { navigateTo } from "../../services/uiEvents";
import { addDaysIso } from "../../shared/dates";
import { TASK_STATUS_LABELS } from "../../shared/labels";
import { isOperationalTaskDateRange } from "../../shared/operationalTaskMetrics";
import { type Station, stationPlacementLabel } from "../../shared/stations";
import { stationWall } from "../../shared/stationTime";
import { OperationalTaskQueueAges } from "./OperationalTaskQueueAges";

type Result = { request: TaskReportFilter; revision: number } & (
	| { data: TaskReportData }
	| { error: string }
);

const field =
	"mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600";
const button =
	"min-h-11 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-60";
const count = new Intl.NumberFormat("ar");

export function OperationalTaskReport({
	stations,
	preferredStation,
	timeZone,
	revision,
}: {
	stations: Station[];
	preferredStation?: string | null;
	timeZone: string;
	revision: number;
}) {
	const heading = useId();
	const hint = useId();
	const today = stationWall(Date.now(), timeZone).date;
	const [draft, setDraft] = useState<TaskReportFilter>(() => ({
		station:
			stations.find((station) => station.id === preferredStation)?.id ??
			(stations.length === 1 ? stations[0].id : ""),
		from: addDaysIso(today, -6),
		to: today,
	}));
	const [request, setRequest] = useState<TaskReportFilter>();
	const [result, setResult] = useState<Result>();
	const [validation, setValidation] = useState("");
	const [threshold, setThreshold] = useState("");
	const [exportStatus, setExportStatus] = useState<{
		request: TaskReportFilter;
		revision: number;
		checking?: boolean;
		note?: string;
	}>();
	const exportController = useRef<AbortController | null>(null);
	const activePrintScope = useRef<AbortSignal | null>(null);
	const station = stations.find((item) => item.id === draft.station);
	const current = request && station?.id === request.station && request;
	const latest =
		current && result?.request === current && result.revision === revision
			? result
			: undefined;
	const pending = Boolean(current && !latest);
	const data = latest && "data" in latest ? latest.data : undefined;
	const error = latest && "error" in latest ? latest.error : "";

	useEffect(() => {
		if (!current) return;
		const controller = new AbortController();
		void loadOperationalTaskReport(current, controller.signal)
			.then((data) => {
				if (!controller.signal.aborted)
					setResult({ request: current, revision, data });
			})
			.catch((failure) => {
				if (controller.signal.aborted) return;
				const error =
					failure instanceof ApiError && [403, 404].includes(failure.status)
						? "هذا التقرير غير متاح للمحطة المحددة بحسابك."
						: "تعذّر تحميل تقرير المهام. تحقّق من الاتصال ثم أعد المحاولة.";
				setResult({ request: current, revision, error });
			});
		return () => controller.abort();
	}, [current, revision]);

	const access =
		current &&
		exportStatus?.request === current &&
		exportStatus.revision === revision
			? exportStatus
			: undefined;
	useLayoutEffect(() => {
		const scope = new AbortController();
		activePrintScope.current = scope.signal;
		return () => {
			scope.abort();
			exportController.current?.abort();
			exportController.current = null;
		};
	}, [current, latest]);

	async function exportReport(format: "csv" | "print") {
		const printScope = activePrintScope.current;
		if (
			!current ||
			!data ||
			!station ||
			!printScope ||
			exportController.current
		)
			return;
		const controller = new AbortController();
		exportController.current = controller;
		setExportStatus({ request: current, revision, checking: true });

		const authorize = async (signal: AbortSignal) => {
			if (printScope.aborted || signal.aborted) return false;
			try {
				// Recheck current authority without silently substituting a different snapshot.
				const fresh = await loadOperationalTaskReport(current, signal);
				if (printScope.aborted || signal.aborted) return false;
				if (!sameTaskExportScope(data, fresh)) {
					setResult({ request: current, revision, data: fresh });
					setExportStatus({
						request: current,
						revision,
						note: "تغيّر التقرير أثناء التحقق. راجع الأرقام المحدّثة ثم أعد التصدير.",
					});
					return false;
				}
				return true;
			} catch (failure) {
				if (printScope.aborted || signal.aborted) return false;
				if (
					failure instanceof ApiError &&
					[401, 403, 404].includes(failure.status)
				) {
					setResult({
						request: current,
						revision,
						error: "لم يعد التقرير متاحًا بهذا الحساب. لم يُصدّر شيء.",
					});
					setExportStatus(undefined);
				} else {
					setExportStatus({
						request: current,
						revision,
						note: "تعذّر التحقق من التقرير قبل التصدير. أعد المحاولة.",
					});
				}
				return false;
			}
		};

		try {
			if (!(await authorize(controller.signal)) || printScope.aborted) return;
			const doc = taskExportDocument(data, station.name);
			if (format === "csv")
				downloadCsv(doc.fileName, taskExportRows(data, station.name));
			else await exportDocument(doc, "pdf", authorize);
			if (!controller.signal.aborted) setExportStatus(undefined);
		} catch {
			if (!controller.signal.aborted)
				setExportStatus({
					request: current,
					revision,
					note: "تعذّر إخراج التقرير. أعد المحاولة.",
				});
		} finally {
			if (exportController.current === controller)
				exportController.current = null;
		}
	}

	function change(fieldName: keyof TaskReportFilter, value: string) {
		setDraft((prev) => ({ ...prev, [fieldName]: value }));
		setValidation("");
		setRequest(undefined);
	}

	return (
		<section
			aria-labelledby={heading}
			className="no-print mb-4 space-y-3 rounded-xl border border-slate-200 bg-white p-4"
		>
			<h2 id={heading} className="text-sm font-bold text-slate-900">
				تشغيل المهام حسب المحطة
			</h2>
			<p id={hint} className="text-xs text-slate-600">
				المهام المنسوبة صراحةً إلى المحطة والمتاحة لحسابك. الاستثناءات تعكس
				الحالة الآن؛ الفترة تخصّ مدد المهام المكتملة فقط.
			</p>
			{stations.length === 0 ? (
				<p className="text-sm text-slate-600">
					لا توجد محطات متاحة لهذا التقرير.
				</p>
			) : (
				<form
					className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(10rem,1.2fr)_minmax(9rem,1fr)_minmax(9rem,1fr)_auto] xl:items-end"
					aria-describedby={hint}
					onSubmit={(event) => {
						event.preventDefault();
						if (!station || !isOperationalTaskDateRange(draft.from, draft.to)) {
							setRequest(undefined);
							setValidation(
								"اختر محطة وحدد تاريخ بداية ونهاية بفترة لا تتجاوز ٣٦٦ يومًا.",
							);
							return;
						}
						setValidation("");
						setRequest({ ...draft });
					}}
				>
					<label className="min-w-0 text-sm font-semibold text-slate-700">
						محطة تقرير المهام
						<select
							className={field}
							value={station?.id ?? ""}
							onChange={(event) => change("station", event.target.value)}
							required
						>
							<option value="">اختر محطة</option>
							{stations.map((item) => (
								<option key={item.id} value={item.id}>
									{stationPlacementLabel(item.id, stations)}
								</option>
							))}
						</select>
					</label>
					<label className="min-w-0 text-sm font-semibold text-slate-700">
						من تاريخ
						<input
							type="date"
							required
							value={draft.from}
							max={draft.to || today}
							className={field}
							onChange={(event) => change("from", event.target.value)}
						/>
					</label>
					<label className="min-w-0 text-sm font-semibold text-slate-700">
						إلى تاريخ
						<input
							type="date"
							required
							value={draft.to}
							min={draft.from}
							className={field}
							onChange={(event) => change("to", event.target.value)}
						/>
					</label>
					<button type="submit" className={button} disabled={pending}>
						{error ? "إعادة تحميل التقرير" : "عرض تقرير المهام"}
					</button>
				</form>
			)}
			{pending && (
				<p role="status" className="text-sm text-slate-600">
					جارٍ تحميل تقرير المهام للمحطة المحددة…
				</p>
			)}
			{(validation || error) && (
				<p role="alert" className="text-sm text-rose-700">
					{validation || error}
				</p>
			)}
			{data && station && (
				<>
					<div
						className="flex flex-wrap items-center gap-2"
						role="group"
						aria-label="تصدير تقرير المهام الحالي"
					>
						<button
							type="button"
							disabled={access?.checking}
							onClick={() => void exportReport("csv")}
							className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60"
						>
							تصدير تقرير المهام CSV
						</button>
						<button
							type="button"
							disabled={access?.checking}
							onClick={() => void exportReport("print")}
							className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60"
						>
							معاينة طباعة تقرير المهام
						</button>
						{access?.checking && (
							<p role="status" className="text-sm text-slate-600">
								جارٍ التحقق من التقرير قبل التصدير…
							</p>
						)}
						{access?.note && (
							<p role="status" className="text-sm text-slate-700">
								{access.note}
							</p>
						)}
					</div>
					<TaskReportResults
						data={data}
						stationName={station.name}
						threshold={threshold}
						onThreshold={setThreshold}
					/>
				</>
			)}
		</section>
	);
}

function TaskReportResults({
	data: { queueAges, report, scope },
	stationName,
	threshold,
	onThreshold,
}: {
	data: TaskReportData;
	stationName: string;
	threshold: string;
	onThreshold: (value: string) => void;
}) {
	const timing = report.completedTiming;
	const warning = taskReportWarning(report, threshold);
	const overLimit = new Set(warning?.overdueIds);
	const format = (value: string) =>
		formatTaskReportDate(value, report.timeZone);
	return (
		<div className="space-y-4 border-t border-slate-200 pt-3">
			<div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
				<span>
					المحطة: <strong className="text-slate-900">{stationName}</strong>
				</span>
				<span>
					التوقيت: <bdi>{report.timeZone}</bdi>
					{scope.timeZoneSource === "utc-fallback" && " (توقيت احتياطي)"}
				</span>
				<span>
					آخر تحديث: <time dateTime={report.asOf}>{format(report.asOf)}</time>
				</span>
			</div>
			{!report.sourceComplete && (
				<p
					role="status"
					className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900"
				>
					البيانات جزئية. الأعداد تخصّ السجلات التي تم تحميلها فقط.
				</p>
			)}
			<div>
				<h3 className="text-sm font-bold text-slate-900">
					المهام المفتوحة الآن
				</h3>
				<dl className="mt-2 flex flex-wrap gap-x-5 gap-y-2 text-sm">
					{Object.entries(report.openByStage).map(([status, value]) => (
						<div key={status} className="flex items-baseline gap-2">
							<dt className="text-slate-700">{TASK_STATUS_LABELS[status]}</dt>
							<dd className="font-bold text-slate-900">
								{count.format(value)}
							</dd>
						</div>
					))}
				</dl>
			</div>
			{report.historicalCompletion && (
				<section className="space-y-1 text-sm" aria-label={TASK_HISTORY_TITLE}>
					<h3 className="font-bold text-slate-900">{TASK_HISTORY_TITLE}</h3>
					<p className="max-w-prose text-xs text-slate-600">
						{TASK_HISTORY_NOTE}
					</p>
					<dl className="space-y-1">
						{taskHistoricalCompletionRows(report.historicalCompletion).map(
							([label, value]) => (
								<div key={label} className="flex flex-wrap gap-x-2">
									<dt className="text-slate-700">{label}:</dt>
									<dd
										className="font-semibold tabular-nums"
										dir={typeof value === "number" ? "ltr" : undefined}
									>
										{typeof value === "number" ? count.format(value) : value}
									</dd>
								</div>
							),
						)}
					</dl>
				</section>
			)}
			{queueAges?.asOf === report.asOf && (
				<OperationalTaskQueueAges ages={queueAges} />
			)}
			<div>
				<h3 className="text-sm font-bold text-slate-900">
					الاستثناءات الآن ({count.format(report.exceptions.total)})
				</h3>
				{report.exceptions.total > report.exceptions.rows.length && (
					<p className="mt-1 text-xs text-slate-600">
						تُعرض أول {count.format(report.exceptions.rows.length)} مهمة فقط.
					</p>
				)}

				<p className="mt-1 text-xs text-slate-600">
					«متوقفة»: حالة المهمة متوقفة. «متأخرة»: تجاوزت موعدها. «تنتظر
					المراجعة»: حالتها قيد المراجعة.
				</p>
				<label className="mt-3 block max-w-xs text-sm font-semibold text-slate-700">
					حدّ متابعة التعطّل
					<select
						value={threshold}
						onChange={(event) => onThreshold(event.target.value)}
						className={field}
					>
						<option value="">بدون تمييز</option>
						{Object.entries(blockageThresholds).map(([id, text]) => (
							<option key={id} value={id}>
								{text} فأكثر
							</option>
						))}
					</select>
				</label>
				{warning && (
					<div role="status" className="mt-2 space-y-1 text-xs text-slate-700">
						<p className="font-semibold">
							{warning.assessment === "reached" &&
								`بلغت الحدّ ${count.format(warning.overdueIds.length)} من أصل ${count.format(warning.knownBlocked)} مهام متوقفة ذات مدة موثّقة.`}
							{warning.assessment === "below-threshold" &&
								`لم تبلغ الحدّ أيّ من المهام المتوقفة ذات المدة الموثّقة (${count.format(warning.knownBlocked)}).`}
							{warning.assessment === "no-blocked" &&
								"لا توجد مهام متوقفة ضمن نطاق التقرير."}
							{warning.assessment === "insufficient" &&
								"بيانات غير كافية لتقييم حدّ التعطّل."}
						</p>
						{warning.unknownBlocked > 0 && (
							<p>
								وقت بدء التعطّل غير موثّق لـ{" "}
								{count.format(warning.unknownBlocked)} من المهام المعروضة؛ لم
								تُحتسب.
							</p>
						)}
						{warning.coverageLimited && (
							<p>القائمة محدودة أو جزئية؛ لا يمثّل الرقم جميع مهام المحطة.</p>
						)}
					</div>
				)}
				<p className="mt-1 text-xs text-slate-600">
					قياس عند تحديث التقرير، وليس توقعًا. لا يرسل إشعارات ولا يقيّم الأشخاص.
				</p>
				{report.exceptions.rows.length === 0 ? (
					<p className="mt-1 text-sm text-slate-600">
						{report.sourceComplete
							? "لا توجد استثناءات ضمن المهام المتاحة."
							: "لا توجد استثناءات في البيانات المتاحة حاليًا."}
					</p>
				) : (
					<ul className="mt-2 divide-y divide-slate-200 border-y border-slate-200">
						{report.exceptions.rows.map((row) => (
							<li key={row.taskId} className="space-y-1 py-2">
								<a
									href={row.path}
									onClick={(event) => {
										if (
											event.metaKey ||
											event.ctrlKey ||
											event.altKey ||
											event.shiftKey
										)
											return;
										event.preventDefault();
										navigateTo.emit(row.path);
									}}
									className="inline-flex min-h-11 max-w-full items-center [overflow-wrap:anywhere] text-sm font-semibold text-blue-700 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
								>
									{row.title}
								</a>
								<div className="flex flex-wrap items-center gap-1.5 text-xs">
									<span className="text-slate-700">
										الحالة: <strong>{TASK_STATUS_LABELS[row.stage]}</strong>
									</span>
									{row.flags.map((flag) => (
										<span
											key={flag}
											className="rounded-md bg-slate-100 px-2 py-1 font-semibold text-slate-800"
										>
											{taskExceptionLabels[flag]}
										</span>
									))}
									{overLimit.has(row.taskId) && (
										<span className="rounded-md bg-amber-50 px-2 py-1 font-semibold text-amber-900">
											بلغ حدّ التعطّل
										</span>
									)}
									{row.stageEnteredAt && (
										<span className="text-slate-600">
											في الحالة منذ{" "}
											<time dateTime={row.stageEnteredAt}>
												{format(row.stageEnteredAt)}
											</time>
										</span>
									)}
									{row.dueDate && (
										<span className="text-slate-600">
											الموعد:{" "}
											<time dateTime={row.dueDate}>
												{row.dueDate.length === 10 ? (
													<bdi>{row.dueDate}</bdi>
												) : (
													format(row.dueDate)
												)}
											</time>
										</span>
									)}
								</div>
								{row.blockedReason && (
									<p className="break-words text-xs text-slate-600">
										سبب التعطّل: {row.blockedReason}
									</p>
								)}
							</li>
						))}
					</ul>
				)}
			</div>
			<div>
				<h3 className="text-sm font-bold text-slate-900">
					مدد المهام المكتملة
				</h3>
				<p className="mt-1 text-xs text-slate-600">
					من <bdi>{timing.from}</bdi> إلى <bdi>{timing.to}</bdi>؛ العينة:{" "}
					{count.format(timing.sampleSize)} مهمة بتوقيت موثق.
				</p>
				{timing.sampleSize === 0 ? (
					<p className="mt-2 text-sm text-slate-700">
						لا توجد مدة موثقة تُحتسب لهذه الفترة.
					</p>
				) : (
					<>
						<table className="mt-2 w-full border-y border-slate-200 text-start text-xs sm:text-sm">
							<thead>
								<tr className="text-slate-600">
									<th scope="col" className="p-2 text-start">
										المدة
									</th>
									<th scope="col" className="p-2 text-start">
										الوسيط
									</th>
									<th scope="col" className="p-2 text-start">
										المئين ٩٥
									</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-slate-200">
								{(
									[
										["من بدء العمل إلى الإكمال", timing.elapsedSeconds],
										["وقت العمل الفعلي", timing.activeSeconds],
										["وقت خارج التنفيذ", timing.waitingSeconds],
									] as const
								).map(([label, values]) => (
									<tr key={label}>
										<th
											scope="row"
											className="p-2 text-start font-semibold text-slate-900"
										>
											{label}
										</th>
										<td className="p-2 text-slate-700">
											{formatTaskReportDuration(values.p50)}
										</td>
										<td className="p-2 text-slate-700">
											{formatTaskReportDuration(values.p95)}
										</td>
									</tr>
								))}
							</tbody>
						</table>
						<p className="mt-2 text-xs text-slate-600">
							المئين ٩٥ هو الحدّ الذي لم تتجاوزه ٩٥٪ على الأقل من مدد العينة. وقت
							خارج التنفيذ لا يشمل ما قبل بدء العمل.
						</p>
					</>
				)}
			</div>
		</div>
	);
}
