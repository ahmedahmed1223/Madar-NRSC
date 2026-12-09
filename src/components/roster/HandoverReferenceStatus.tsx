import { Paperclip } from 'lucide-react';
import { handoverOpenStatusLabel, type HandoverWorkSummary } from '../../shared/shiftHandovers';

export function HandoverReferenceStatus({ work }: { work: HandoverWorkSummary }) {
  return <dl className="mt-2 grid gap-2 rounded-lg bg-slate-50 p-3 text-sm sm:grid-cols-2">
    <div>
      <dt className="font-bold">ما تمّ</dt>
      <dd>{work.completedWork?.length
        ? <ul className="list-disc ps-5">{work.completedWork.map((title, i) => <li key={i}>{title}</li>)}</ul>
        : 'لا خطوات مكتملة مسجّلة'}</dd>
    </div>
    <div>
      <dt className="font-bold">ما تبقّى</dt>
      <dd>{work.openWorkDetails?.length
        ? <ul className="space-y-1.5">{work.openWorkDetails.map(({ title, status }, i) =>
          <li key={i} className="flex flex-wrap items-baseline gap-x-2 break-words">
            <span className="min-w-0">{title}</span>
            <span className={status === 'BLOCKED' ? 'text-xs font-bold text-rose-800'
              : status === 'IN_REVIEW' ? 'text-xs font-bold text-amber-800' : 'text-xs text-slate-600'}>
              {handoverOpenStatusLabel[status]}
            </span>
          </li>)}</ul>
        : work.openWork.length
          ? <ul className="list-disc ps-5">{work.openWork.map((title, i) => <li key={i}>{title}</li>)}</ul>
          : 'لا خطوات مفتوحة'}</dd>
    </div>
    <div className="sm:col-span-2">
      <dt className="font-bold">مرفقات التسليم</dt>
      <dd>{work.attachments?.length ? <ul className="grid gap-1">
        {work.attachments.map(file => <li key={file.id}>
          <a href={file.url} target="_blank" rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-2 font-semibold text-blue-700 underline">
            <Paperclip size={16} className="shrink-0" aria-hidden="true" />{file.name}
          </a>
        </li>)}
      </ul> : 'لا مرفقات تسليم'}</dd>
    </div>
    {work.latestUpdate && <div><dt className="font-bold">آخر إفادة</dt><dd>{work.latestUpdate}</dd></div>}
    {work.nearestDueAt && <div><dt className="font-bold">أقرب موعد</dt><dd>{new Date(work.nearestDueAt).toLocaleString('ar')}</dd></div>}
    {work.decision && <div><dt className="font-bold">يحتاج قرارًا</dt><dd>{work.decision}</dd></div>}
  </dl>;
}
