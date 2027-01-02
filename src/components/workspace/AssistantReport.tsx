import type { WorkspaceAnswer } from '../../services/workspaceAssistant';
import type { ManagementMetric } from '../../shared/managementReports';
import { ENTITY_ID_PATTERN } from '../../shared/collections';

const sources = new Map([
  ['/work-log', 'فتح سجل العمل'], ['/work-log-reports', 'فتح متابعة سجل العمل'],
  ['/reports/management', 'فتح التقارير'], ['/reports/availability', 'فتح توفر الموظفين'],
  ['/work-projects', 'فتح المشاريع'], ['/requests', 'فتح طلبات الأقسام'], ['/programs', 'فتح البرامج'],
  ['/episodes', 'فتح الحلقات'], ['/bulletins', 'فتح النشرات'], ['/media', 'فتح المكتبة'],
  ['/my-roster', 'فتح جدول دوامي'],
]);

export function AssistantReport({ answer, onNavigate }: {
  answer: Extract<WorkspaceAnswer, {kind: 'assistant-report'}>; onNavigate: (path: string) => void;
}) {
  const { source, totals, state } = answer;
  const metrics: ManagementMetric[] = totals ? [
    { id: 'counted', label: 'إنجازات محتسبة', value: totals.counted },
    { id: 'pending', label: 'بانتظار الاعتماد', value: totals.pending },
    { id: 'returned', label: 'معادة للتصحيح', value: totals.returned },
  ] : answer.metrics ?? [];
  const days = answer.days ?? [];
  const scale = Math.max(1, ...days.map(day => day.counted));
  return <section dir="rtl" className="min-w-0 max-w-full space-y-2 break-words text-sm [overflow-wrap:anywhere]" aria-label={source.title}>
    <h3 className="font-semibold">{source.title} · <bdi>{source.scope}</bdi></h3>
    <p className="text-xs"><bdi dir="ltr">{source.from}</bdi>
      {source.to !== source.from && <> حتى <bdi dir="ltr">{source.to}</bdi></>} · <bdi dir="ltr">{source.zone}</bdi></p>
    {state === 'partial' ? <p>لم تكتمل قراءة السجلات. راجع المصدر قبل اعتماد الأعداد.</p> :
      state === 'empty' ? <p>لا توجد سجلات مطابقة ضمن النطاق والفترة.</p> :
      <table className="w-full table-fixed text-start"><caption className="sr-only">المؤشرات ضمن الفترة</caption>
        <tbody>{metrics.map(({id, label, value, unit}) => <tr className="border-b border-current/15" key={id}>
          <th scope="row" className="w-3/5 py-1 text-start font-normal">{label}</th>
          <td className="py-1 text-end font-semibold tabular-nums">{value ?? 'غير متاح'}{value != null && unit && ' ' + unit}</td>
        </tr>)}</tbody>
      </table>}
    <p className="text-xs">{source.note}</p>
    {state === 'complete' && days.length > 1 && <figure className="space-y-2">
      <figcaption className="font-semibold">{totals ? 'الإنجازات المحتسبة في أيام التسجيل' : 'السجلات المطابقة حسب اليوم'}</figcaption>
      <ul className="max-h-52 space-y-1 overflow-y-auto tabular-nums" aria-label={totals ? 'الإنجازات حسب اليوم' : 'السجلات حسب اليوم'}>
        {days.map(({date, counted}) => <li key={date} className="flex items-center gap-2">
          <time dir="ltr" dateTime={date}>{date}</time>
          <meter aria-hidden="true" className="min-w-0 flex-1" min={0} max={scale} value={counted}/>
          <strong>{counted}</strong>
        </li>)}
      </ul>
    </figure>}
    {state === 'complete' && !!answer.records?.length && ['/work-log', '/work-log-reports'].includes(source.path) &&
      <details><summary className="cursor-pointer">أحدث السجلات اليدوية المحتسبة</summary>
        <ul>{answer.records.map(({id, date, template}) => typeof id === 'string' && ENTITY_ID_PATTERN.test(id) &&
          id !== '.' && id !== '..' && <li key={id}><button type="button" className="min-h-11 text-start underline"
            onClick={() => onNavigate(source.path + '/' + encodeURIComponent(id))}>
            <bdi dir="ltr">{date}</bdi> · <bdi>{template}</bdi>
          </button></li>)}</ul>
      </details>}
    {sources.has(source.path) && <a className="inline-flex min-h-11 items-center font-semibold underline" href={source.path}
      onClick={event => {
        if (event.button || event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return;
        event.preventDefault();
        onNavigate(source.path);
      }}>{sources.get(source.path)}</a>}
  </section>;
}
