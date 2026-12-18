import { useState } from 'react';
import { getAiWorkspaceAgentProfile, type AiWorkspaceAgentId } from '../../shared/aiWorkspaceAgents';
import type { AgentRunView } from '../../shared/aiWorkspaceAgentRuns';

const attemptLabels = { submitted: 'للمراجعة', approved: 'معتمد في الخطة', returned: 'أُعيد للمحاولة' };
const localTime = (time: number) => new Date(time).toLocaleString('ar');

interface Props {
  run: AgentRunView;
  preview?: (selected: AiWorkspaceAgentId[]) => void;
  previewCard?: (selected: AiWorkspaceAgentId[]) => void;
}

export function AiWorkspaceAgentRunTimeline({ run, preview, previewCard }: Props) {
  const [selected, setSelected] = useState<AiWorkspaceAgentId[]>([]);
  const canChoose = run.phase === 'done' && !run.paused && !!(preview || previewCard);
  return <section aria-label="سجل المراحل والمحاولات" className="grid min-w-0 gap-2 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <h4 className="font-bold">سجل المراحل والمحاولات</h4>
      <span className="text-xs text-slate-600">آخر تغيير {localTime(run.updatedAt)}</span>
    </div>
    {run.agents.length > 1 && <div className="flex flex-wrap items-center gap-1.5 text-xs" aria-hidden="true" data-testid="run-progress">
      {run.agents.map((agent, index) => {
        const done = index < run.index || run.phase === 'done';
        const current = !done && index === run.index && run.phase !== 'cancelled' && run.phase !== 'plan';
        return <span key={agent} title={getAiWorkspaceAgentProfile(agent)?.label}
          className={'inline-grid size-7 place-items-center rounded-full border font-bold ' +
            (done ? 'border-emerald-600 bg-emerald-600 text-white' : current ? 'border-blue-600 bg-blue-50 text-blue-800 ring-2 ring-blue-300' : 'border-slate-300 text-slate-600')}>
          {done ? '✓' : index + 1}</span>;
      })}
      <span className="text-slate-700">{run.phase === 'done' ? 'اكتملت المراحل' : run.phase === 'cancelled' ? 'أُلغي التشغيل' : 'المرحلة ' + Math.min(run.index + 1, run.agents.length) + ' من ' + run.agents.length}</span>
    </div>}
    {canChoose && <p>اختر المخرجات المعتمدة لمعاينتها بترتيب الخطة. يبقى الإدراج في المسودة خطوة منفصلة.</p>}
    <ol className="grid min-w-0 gap-2">
      {run.agents.map((agent, index) => {
        const label = getAiWorkspaceAgentProfile(agent)?.label;
        const current = index === run.index && run.phase !== 'cancelled' && run.phase !== 'plan';
        const generations = (run.generations ?? []).filter(item => item.agent === agent);
        const attempts = run.attempts.filter(item => item.agent === agent);
        const events = [
          ...generations.map((item, i) => ({ at: item.startedAt, key: item.id, content: (
            <p className="break-words text-xs leading-6">
              توليد {i + 1} · {localTime(item.startedAt)} · <bdi>{item.model}</bdi> · {item.state === 'complete' ? 'اكتمل التوليد' : item.state === 'interrupted' ? 'توقف التوليد' : 'طلب قيد التحقق'}
              {item.tokens !== undefined && ' · ' + item.tokens + ' رمزًا'}
            </p>
          ) })),
          ...attempts.map((item, i) => ({ at: item.submittedAt, key: 'attempt-' + i, content: (
            <>
              <p className="text-xs leading-6">المخرج {i + 1} · {item.generationId ? 'توليد ذكي' : 'إدخال يدوي'} · تسليم {localTime(item.submittedAt)}</p>
              <p className="text-xs font-bold leading-6">{attemptLabels[item.status]}{item.reviewedAt !== undefined && ' · ' + localTime(item.reviewedAt)}</p>
              <p dir="auto" className="whitespace-pre-wrap break-words">{item.text}</p>
              {canChoose && item.status === 'approved' && <label className="flex min-h-11 items-center gap-2">
                <input type="checkbox" checked={selected.includes(agent)} onChange={event =>
                  setSelected(event.target.checked ? [...selected, agent] : selected.filter(id => id !== agent))} />
                اختيار مخرج {label}
              </label>}
            </>
          ) })),
        ].sort((a, b) => a.at - b.at);
        return <li key={agent} aria-current={current ? 'step' : undefined}
          className={'min-w-0 rounded-lg border p-2 ' + (current ? 'border-blue-400 bg-blue-50' : 'border-slate-200')}>
          <strong>{index + 1}. {label}</strong>
          {index < run.index ? ' · معتمدة' : current ? ' · الحالية' : run.phase === 'cancelled' ? ' · لم تُعتمد' : ' · بانتظار البدء'}
          {events.map(event => <div key={event.key} className="mt-2 border-t border-slate-200 pt-2">{event.content}</div>)}
        </li>;
      })}
    </ol>
    {canChoose && preview && <button type="button" className="min-h-11 rounded-lg bg-blue-700 px-3 py-2 font-bold text-white disabled:opacity-50"
      disabled={!selected.length} onClick={() => preview?.(selected)}>معاينة المحدد في المسودة ({selected.length})</button>}
    {canChoose && previewCard && <button type="button" className="min-h-11 rounded-lg border border-slate-300 px-3 font-bold disabled:opacity-50"
      disabled={!selected.length} onClick={() => previewCard(selected)}>معاينة مسودة تكليف ({selected.length})</button>}
    {run.phase === 'done' && !canChoose && <p className="text-xs leading-6">لم يُدرج شيء. افتح محررًا يدعم مراجعة المسودات وتحقق من صلاحية التحرير لاختيار المخرجات.</p>}
  </section>;
}
