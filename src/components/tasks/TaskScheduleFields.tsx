import { GregorianDateField } from '../common/GregorianDateReadback';
import { useState } from "react";
import { dataStore } from "../../services/dataStore";
import type { EditorialTask } from "../../types";
import { isTaskClosed } from "../../shared/taskWorkflow";
import { TASK_RECURRENCE_LABELS, type TaskRecurrence as Recurrence } from "../../shared/taskScheduling";
export function TaskScheduleFields({
	recurrence,
	onRecurrenceChange,
	dependsOnTaskIds,
	onDependenciesChange,
	tasks,
	editingId,
	generated = false,
	disabled = false,
}: {
	recurrence?: Recurrence;
	onRecurrenceChange: (value: Recurrence | undefined) => void;
	dependsOnTaskIds: string[];
	onDependenciesChange: (value: string[]) => void;
	tasks: EditorialTask[];
	editingId?: string;
	generated?: boolean;
	disabled?: boolean;
}) {
	const [loadingMore, setLoadingMore] = useState(false);
	const [loadError, setLoadError] = useState("");
	const loadMore = async () => {
		setLoadingMore(true);
		setLoadError("");
		try {
			await dataStore.loadMoreCollection("tasks");
		} catch (error) {
			setLoadError(
				error instanceof Error
					? error.message
					: "تعذر تحميل المهام السابقة. أعد المحاولة.",
			);
		} finally {
			setLoadingMore(false);
		}
	};
	const candidates = tasks.filter(
		(task) =>
			task.id !== editingId &&
			!isTaskClosed(task.status),
	);
	const unavailable = dependsOnTaskIds.filter(
		(id) => !candidates.some((task) => task.id === id),
	);
	const input =
		"block min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm disabled:opacity-60";
	return (
		<fieldset
			disabled={disabled}
			className="space-y-3 rounded-xl border border-slate-200 p-3"
		>
			<legend className="px-1 text-xs font-bold text-slate-700">
				التكرار والمهام السابقة
			</legend>
			{generated ? <p className="text-xs text-slate-600">هذا موعد من مهمة دورية. عدّل تكرارها من المهمة الأصلية.</p> : <>
			<label className="block space-y-1 text-xs font-bold text-slate-700">
				تكرار المهمة
				<select
					aria-label="تكرار المهمة"
					className={input}
					value={recurrence?.frequency || ""}
					onChange={(event) =>
						onRecurrenceChange(
							event.target.value
								? {
										...recurrence,
										frequency: event.target.value as Recurrence["frequency"],
									}
								: undefined,
						)
					}
				>
					<option value="">بدون تكرار</option>
					{Object.entries(TASK_RECURRENCE_LABELS).map(([frequency, label]) => (
						<option key={frequency} value={frequency}>{label}</option>
					))}
				</select>
			</label>
			{recurrence && <p className="text-xs text-slate-600">
				يحدد موعد التسليم الأول توقيت التكرار. ينشئ مدار مهمة مستقلة لكل موعد قادم.
			</p>}
			{recurrence && (
				<label className="block space-y-1 text-xs font-bold text-slate-700">
					نهاية التكرار (اختياري)
					<GregorianDateField
						aria-label="نهاية التكرار"
						type="date"
						className={input}
						value={recurrence.until?.slice(0, 10) || ""}
						onChange={(event) =>
							onRecurrenceChange({
								...recurrence,
								until: event.target.value || undefined,
							})
						}
					/>
				</label>
			)}
			</>}
			<label className="block space-y-1 text-xs font-bold text-slate-700">
				المهام التي يجب إكمالها أولاً
				<select
					multiple
					aria-label="المهام السابقة"
					className={input + " min-h-28"}
					value={dependsOnTaskIds}
					onChange={(event) =>
						onDependenciesChange(
							Array.from(
								event.target.selectedOptions,
								(option) => option.value,
							),
						)
					}
				>
					{unavailable.map((id, index) => (
						<option key={id} value={id}>
							ارتباط سابق غير متاح ({index + 1})
						</option>
					))}
					{candidates.map((task) => (
						<option key={task.id} value={task.id}>
							{task.title}
						</option>
					))}
				</select>
			</label>
			{dataStore.collectionHasMore("tasks") && (
				<button
					type="button"
					disabled={disabled || loadingMore}
					className="min-h-11 rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-50"
					onClick={() => void loadMore()}
				>
					{loadingMore ? "جارٍ تحميل المهام…" : "تحميل مهام سابقة للاختيار"}
				</button>
			)}
			{loadError && (
				<p role="alert" className="text-xs text-rose-700">
					{loadError}
				</p>
			)}
			<p className="text-xs text-slate-500">
				يمكن اختيار أكثر من مهمة. أزل الاختيارات لإلغاء الارتباطات السابقة.
			</p>
		</fieldset>
	);
}
