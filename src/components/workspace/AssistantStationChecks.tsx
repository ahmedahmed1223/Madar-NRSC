import { useState } from 'react';
import type { WorkspaceAnswer } from '../../services/workspaceAssistant';

const button = 'min-h-10 rounded-lg border border-slate-300 bg-white px-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60';

export function StationQuestions({ ask, busy }: { ask: (question: string) => void; busy: boolean }) {
  const [topic, setTopic] = useState('');
  return <div className="flex min-w-0 flex-wrap gap-1.5" role="group" aria-label="استعلامات المحطة">
    {['عجز توقيت نشرات اليوم', 'المهام المتأخرة في المحطة', 'جاهزية النظام'].map(command =>
      <button key={command} type="button" className={button} disabled={busy} onClick={() => ask(command)}>{command}</button>)}
    <div className="flex w-full min-w-0 flex-wrap gap-1.5">
      <input className="min-h-10 min-w-0 max-w-full flex-auto rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900"
        aria-label="موضوع البحث في الأرشيف والحلقات" placeholder="موضوع البحث في الأرشيف والحلقات" maxLength={100}
        value={topic} onChange={event => setTopic(event.target.value)} />
      {['اسأل الأرشيف', 'ضيوف سابقون'].map(command => <button key={command} type="button" className={button}
        disabled={busy || topic.trim().length < 2} onClick={() => ask(command + ' ' + topic.trim())}>{command}</button>)}
    </div>
  </div>;
}

const labels: Record<string, string> = {
  'my-tasks-today': 'مهامي', 'bulletin-readiness': 'فحص النشرة', 'management-task-wait': 'مؤشرات الانتظار',
  'episode-plan': 'خطة الحلقة', 'handover-summary': 'تسليم الوردية', 'archive-quotes': 'أرشيف الأخبار المنشورة',
  'previous-guests': 'الحلقات السابقة ودليل الضيوف', 'bulletin-shortfalls': 'توقيت نشرات اليوم',
  'system-readiness': 'اتصال قاعدة البيانات', 'station-overdue': 'المهام المتأخرة المتاحة في المحطة',
};

export function StationFacts({ answer, onNavigate }: { answer: WorkspaceAnswer; onNavigate: (path: string) => void }) {
  const label = labels[answer.kind];
  if (!label) return null;
  const source = (path: string, title: string) => <button type="button" onClick={() => onNavigate(path)}
    className="min-h-9 break-words text-start font-semibold text-blue-800 underline">{title}</button>;
  return <div className="space-y-1 text-sm">
    <span className="inline-flex rounded-full bg-blue-50 px-2 py-1 text-xs font-bold text-blue-900">أداة القراءة · {label}</span>
    {answer.kind === 'system-readiness' && <p>{answer.ready ? 'الاتصال بقاعدة بيانات مدار يعمل.' : 'تعذّر التحقق من اتصال قاعدة البيانات.'}</p>}
    {answer.kind === 'archive-quotes' && (answer.quotes.length < answer.minimum
      ? <p>الأدلة غير كافية. يلزم {answer.minimum} مواد منشورة مختلفة على الأقل. جرّب كلمات بحث أوسع.</p>
      : <ol>{answer.quotes.map(ref => <li key={ref.source}>
        <blockquote className="break-words">«{ref.quote}» <bdi>[{ref.number}]</bdi></blockquote>
        {source('/news/' + encodeURIComponent(ref.source), '[' + ref.number + '] ' + ref.title)}
      </li>)}</ol>)}
    {'partial' in answer && answer.partial && <p className="text-xs">البحث جزئي. راجع السجلات المتاحة للتفاصيل.</p>}
    {(answer.kind === 'previous-guests' || answer.kind === 'bulletin-shortfalls' || answer.kind === 'station-overdue') &&
      (!answer.facts.length ? <p>لم تظهر نتائج مطابقة ضمن السجلات المتاحة لك.</p> : <ul>
        {answer.facts.map(item => <li key={item.path}>{source(item.path, item.title)} · {item.detail}</li>)}
      </ul>)}
  </div>;
}
