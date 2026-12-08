import { ChevronDown, History } from 'lucide-react';
import type { EditorialTask } from '../../types';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { taskEditFieldLabel } from '../../shared/taskEdits';
import { resolveTaskOutput, taskEventLabel, taskTimeline } from '../../shared/taskTimeline';

export function TaskActivityTimeline({ task, userNames, pending }: {
  task: EditorialTask;
  userNames: ReadonlyMap<string, string>;
  pending: boolean;
}) {
  const events = taskTimeline(task);
  const format = new Intl.DateTimeFormat(appLocale(), { ...zoneOptions(), dateStyle: 'short', timeStyle: 'medium' });
  return (
    <details className="group rounded-xl border border-slate-200">
      <summary aria-label="الخط الزمني للمهمة" className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 [&::-webkit-details-marker]:hidden">
        <History size={16} className="shrink-0 text-slate-600" aria-hidden="true" />
        <span>الخط الزمني للمهمة</span>
        <span className="text-xs tabular-nums text-slate-600">{events.length}</span>
        <ChevronDown size={16} className="ms-auto shrink-0 group-open:rotate-180" aria-hidden="true" />
      </summary>
      <div className="border-t border-slate-200 px-3 py-2">
        {events.length === 0 ? (
          <p className="py-2 text-sm text-slate-600">لا توجد أحداث موثّقة لهذه المهمة بعد.</p>
        ) : (
          <>
            <p className="pt-1 text-xs text-slate-600">الأحدث أولًا. قد لا يتوفر سجل كامل للمهام القديمة.</p>
            <ol aria-label="أحداث المهمة" className="my-2 border-s border-slate-200">
              {events.map((entry) => (
                <li key={entry.key} className="relative space-y-1 py-2.5 ps-4 text-sm [overflow-wrap:anywhere] before:absolute before:start-0 before:top-4 before:size-2 before:-translate-x-1/2 before:rounded-full before:bg-blue-600 rtl:before:translate-x-1/2">
                  <p className="font-semibold text-slate-900">{taskEventLabel(entry)}</p>
                  <p className="flex flex-wrap gap-x-2 gap-y-1 text-xs text-slate-600">
                    <bdi>{entry.byName || userNames.get(entry.byId) || 'المنفّذ غير موثّق'}</bdi>
                    {Number.isFinite(entry.time)
                      ? <time dateTime={entry.at} className="tabular-nums"><bdi>{format.format(entry.time)}</bdi></time>
                      : <span>التوقيت غير موثّق</span>}
                  </p>
                  {entry.assignedToName && <p className="text-xs text-slate-700">المكلّف: <bdi>{entry.assignedToName}</bdi></p>}
                  {'fields' in entry && entry.fields.length > 0 && <p className="text-xs text-slate-700">{entry.fields.map(taskEditFieldLabel).join('، ')}</p>}
                  {entry.reason && <p className="whitespace-pre-line text-slate-800"><strong>السبب:</strong> {entry.reason}</p>}
                  {!!entry.outputs?.length && !pending && <div className="flex flex-wrap gap-x-4">
                    {entry.outputs.map((ref) => {
                      const item = resolveTaskOutput(task.deliverables, ref);
                      return item ? <a key={ref.id} href={item.url} target="_blank" rel="noreferrer"
                        className="inline-flex min-h-11 items-center rounded text-xs font-semibold text-blue-700 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-blue-600">{item.name}</a>
                        : <span key={ref.id} className="py-2 text-xs text-slate-600">مخرج لم يعد متاحًا</span>;
                    })}
                  </div>}
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
    </details>
  );
}
