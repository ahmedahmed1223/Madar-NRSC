import { useId } from "react";
import { formatTaskReportDuration } from "../../services/operationalTaskExport";
import type { TaskReportData } from "../../services/operationalTaskReport";
import { TASK_STATUS_LABELS } from "../../shared/labels";

const stages = ["TODO", "IN_REVIEW", "BLOCKED"] as const;
const count = new Intl.NumberFormat("ar");

export function OperationalTaskQueueAges({
	ages,
}: {
	ages: NonNullable<TaskReportData["queueAges"]>;
}) {
	const heading = useId();
	const note = useId();
	const rows = stages.filter((stage) => ages.byStage[stage].total > 0);

	return (
		<section aria-labelledby={heading} className="space-y-2">
			<h3 id={heading} className="text-sm font-bold text-slate-900">
				العمر في الحالة الحالية
			</h3>
			<p id={note} className="max-w-prose text-xs text-slate-600">
				من آخر دخول موثّق للحالة حتى تحديث التقرير. لا يقيس وقت العمل الفعلي ولا
				يعتمد على الموعد النهائي أو الفترة المختارة.
			</p>
			{rows.length === 0 ? (
				<p className="text-sm text-slate-700">
					لا توجد مهام متاحة في حالات «مطلوبة» أو «قيد المراجعة» أو «متوقفة».
				</p>
			) : (
				<>
					<table
						aria-labelledby={heading}
						aria-describedby={note}
						className="w-full table-fixed border-y border-slate-200 text-start text-xs sm:text-sm"
					>
						<thead className="bg-slate-50 text-slate-700">
							<tr>
								<th
									scope="col"
									className="w-[31%] px-1 py-2 text-start sm:px-2"
								>
									الحالة
								</th>
								<th scope="col" className="px-1 py-2 text-start sm:px-2">
									الوسيط
								</th>
								<th scope="col" className="px-1 py-2 text-start sm:px-2">
									المئين ٩٥
								</th>
								<th scope="col" className="px-1 py-2 text-start sm:px-2">
									مدة غير معروفة
								</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-slate-200 text-slate-700">
							{rows.map((stage) => {
								const row = ages.byStage[stage];
								return (
									<tr key={stage}>
										<th
											scope="row"
											className="px-1 py-2 text-start font-semibold text-slate-900 sm:px-2"
										>
											{TASK_STATUS_LABELS[stage]}
											<span className="block font-normal text-slate-600">
												موثّقة: {count.format(row.known)} من{" "}
												{count.format(row.total)}
											</span>
										</th>
										<td className="break-words px-1 py-2 tabular-nums sm:px-2">
											{formatTaskReportDuration(row.p50Seconds)}
										</td>
										<td className="break-words px-1 py-2 tabular-nums sm:px-2">
											{formatTaskReportDuration(row.p95Seconds)}
										</td>
										<td className="px-1 py-2 tabular-nums sm:px-2">
											{count.format(row.unknown)}
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
					<p className="max-w-prose text-xs text-slate-600">
						الوسيط والمئين ٩٥ يحسبان المدد الموثّقة فقط. لم تتجاوز ٩٥٪ على الأقل
						من مدد العينة قيمة المئين ٩٥.
					</p>
				</>
			)}
		</section>
	);
}
