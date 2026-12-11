import { useId, useState } from "react";
import { saveStationTaskThresholds, type TaskReportData } from "../../services/operationalTaskReport";
import { stationTaskWarningLabels as states } from "../../shared/taskReportThresholds";
import { DEFAULT_TASK_WORKLOAD_SAMPLE_THRESHOLDS } from "../../shared/taskWorkloadForecast";
import { taskWorkloadForecastNote, taskWorkloadForecastRows } from "../../shared/taskWorkloadForecast";

type Warnings = NonNullable<TaskReportData["stationWarnings"]>;
const number = new Intl.NumberFormat("ar");
const field = "mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600";


export function StationTaskWarnings({ warning, station, onSaved }: {
	warning: Warnings;
	station: string;
	onSaved: () => void;
}) {
	const heading = useId();
	const hint = useId();
	const [minutes, setMinutes] = useState(warning.thresholds.overdueMinutes?.toString() ?? "");
	const [tasks, setTasks] = useState(warning.thresholds.maxOpenTasks?.toString() ?? "");
	const [incomingMinimum, setIncomingMinimum] = useState(warning.thresholds.forecastIncomingMin?.toString() ?? "");
	const [completedMinimum, setCompletedMinimum] = useState(warning.thresholds.forecastCompletedMin?.toString() ?? "");
	const [activeDaysMinimum, setActiveDaysMinimum] = useState(warning.thresholds.forecastActiveDaysMin?.toString() ?? "");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const changed = minutes !== (warning.thresholds.overdueMinutes?.toString() ?? "") ||
		tasks !== (warning.thresholds.maxOpenTasks?.toString() ?? "") ||
		incomingMinimum !== (warning.thresholds.forecastIncomingMin?.toString() ?? "") ||
		completedMinimum !== (warning.thresholds.forecastCompletedMin?.toString() ?? "") ||
		activeDaysMinimum !== (warning.thresholds.forecastActiveDaysMin?.toString() ?? "");
	const { deadline, capacity, forecast } = warning;
	const overdueMinutes = warning.thresholds.overdueMinutes;
	const maxOpenTasks = warning.thresholds.maxOpenTasks;
	const deadlineState = warning.thresholdsValid ? deadline.status : "insufficient";
	const capacityState = warning.thresholdsValid ? capacity.status : "insufficient";

	return (
		<section aria-labelledby={heading} className="space-y-3 border-y border-slate-200 py-3">
			<h3 id={heading} className="text-sm font-bold text-slate-900">حدود متابعة المحطة</h3>
			<dl className="divide-y divide-slate-200 text-sm">
				<div className="grid gap-1 py-2 sm:grid-cols-[minmax(9rem,1fr)_2fr]">
					<dt className="font-semibold text-slate-900">تجاوز الموعد</dt>
					<dd className="min-w-0 text-slate-700">
						<strong className={deadlineState === "breached" ? "text-amber-900" : "text-slate-900"}>{states[deadlineState]}</strong>
						{overdueMinutes !== undefined && <p>الحد المضبوط <bdi>{number.format(overdueMinutes)}</bdi> دقيقة.</p>}
						{deadline.verifiedBreaches > 0 && <p>مهام ثبت تجاوزها <bdi>{number.format(deadline.verifiedBreaches)}</bdi>.</p>}
						{deadline.unknownCutoffs > 0 && <p>مهام بلا وقت موعد موثّق <bdi>{number.format(deadline.unknownCutoffs)}</bdi>.</p>}
					</dd>
				</div>
				<div className="grid gap-1 py-2 sm:grid-cols-[minmax(9rem,1fr)_2fr]">
					<dt className="font-semibold text-slate-900">عدد المهام المفتوحة</dt>
					<dd className="min-w-0 text-slate-700">
						<strong className={capacityState === "breached" ? "text-amber-900" : "text-slate-900"}>{states[capacityState]}</strong>
						{maxOpenTasks !== undefined && <p>الحد المضبوط <bdi>{number.format(maxOpenTasks)}</bdi> مهمة.</p>}
						{capacity.openTasks !== null && <p>المهام المفتوحة في المحطة <bdi>{number.format(capacity.openTasks)}</bdi>.</p>}
					</dd>
				</div>
				<div className="grid gap-1 py-2 sm:grid-cols-[minmax(9rem,1fr)_2fr]">
					<dt className="font-semibold text-slate-900">توقّع العبء القادم</dt>
					<dd className="min-w-0 text-slate-700">
						<strong className="text-slate-900">{states[forecast.status]}</strong>
						<div className="mt-1 space-y-1">
							{taskWorkloadForecastRows(forecast).map(([label, value]) =>
								<p key={label}><span className="font-medium">{label}:</span> {typeof value === "number" ? number.format(value) : value}</p>
							)}
						</div>
						<p className="mt-1 text-xs text-slate-600">{taskWorkloadForecastNote}</p>
					</dd>
				</div>
			</dl>
			{warning.canEdit && (
				<form aria-label="إعداد حدود متابعة المحطة" aria-describedby={hint} onSubmit={async (event) => {
					event.preventDefault();
					if (saving || !changed) return;
					setSaving(true);
					setError("");
					try {
						await saveStationTaskThresholds(station, warning.version, {
							overdueMinutes: minutes ? Number(minutes) : undefined,
							maxOpenTasks: tasks ? Number(tasks) : undefined,
							forecastIncomingMin: incomingMinimum ? Number(incomingMinimum) : undefined,
							forecastCompletedMin: completedMinimum ? Number(completedMinimum) : undefined,
							forecastActiveDaysMin: activeDaysMinimum ? Number(activeDaysMinimum) : undefined,
						});
						onSaved();
					} catch (failure) {
						setError(failure instanceof Error ? failure.message : "تعذّر حفظ حدود المتابعة.");
					} finally { setSaving(false); }
				}}>
					<p id={hint} className="mb-2 text-xs text-slate-600">الحدان الفارغان يوقفان التنبيه. الحدود الفارغة للعينة تستخدم افتراضيًا محافظًا: {number.format(DEFAULT_TASK_WORKLOAD_SAMPLE_THRESHOLDS.incomingTasks)} واردة، {number.format(DEFAULT_TASK_WORKLOAD_SAMPLE_THRESHOLDS.completedTasks)} إتمامات، و{number.format(DEFAULT_TASK_WORKLOAD_SAMPLE_THRESHOLDS.activeDays)} أيام نشاط. يمكن لمدير النطاق تخصيصها لهذه المحطة فقط.</p>
					<fieldset disabled={saving} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
						<label className="min-w-0 text-sm font-semibold text-slate-700">
							حد تجاوز الموعد بالدقائق
							<input type="number" min="1" step="1" inputMode="numeric" value={minutes}
								onChange={(event) => { setMinutes(event.target.value); setError(""); }} className={field} />
						</label>
						<label className="min-w-0 text-sm font-semibold text-slate-700">
							حد عدد المهام المفتوحة
							<input type="number" min="1" step="1" inputMode="numeric" value={tasks}
								onChange={(event) => { setTasks(event.target.value); setError(""); }} className={field} />
						</label>
						<label className="min-w-0 text-sm font-semibold text-slate-700">
							أقل عدد مهام واردة للعينة
							<input type="number" min="10" max="5000" step="1" inputMode="numeric" placeholder={number.format(DEFAULT_TASK_WORKLOAD_SAMPLE_THRESHOLDS.incomingTasks)} value={incomingMinimum}
								onChange={(event) => { setIncomingMinimum(event.target.value); setError(""); }} className={field} />
						</label>
						<label className="min-w-0 text-sm font-semibold text-slate-700">
							أقل عدد إتمامات للعينة
							<input type="number" min="10" max="5000" step="1" inputMode="numeric" placeholder={number.format(DEFAULT_TASK_WORKLOAD_SAMPLE_THRESHOLDS.completedTasks)} value={completedMinimum}
								onChange={(event) => { setCompletedMinimum(event.target.value); setError(""); }} className={field} />
						</label>
						<label className="min-w-0 text-sm font-semibold text-slate-700">
							أقل أيام نشاط لكل مقياس
							<input type="number" min="3" max="28" step="1" inputMode="numeric" placeholder={number.format(DEFAULT_TASK_WORKLOAD_SAMPLE_THRESHOLDS.activeDays)} value={activeDaysMinimum}
								onChange={(event) => { setActiveDaysMinimum(event.target.value); setError(""); }} className={field} />
						</label>
						<button type="submit" disabled={!changed || saving} className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60">
							{saving ? "جارٍ حفظ الحدود…" : "حفظ حدود المحطة"}
						</button>
					</fieldset>
					{error && <p role="alert" className="mt-2 text-sm text-rose-700">{error}</p>}
				</form>
			)}
		</section>
	);
}
