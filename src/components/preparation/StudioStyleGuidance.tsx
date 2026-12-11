import { useEffect, useState } from 'react';
import { BookOpen } from 'lucide-react';
import { apiFetch } from '../../services/http';
import type { CopilotWorkspace } from '../../shared/aiReview';

type Instruction = { key: string; title: string; version: number; body: string };

export function StudioStyleGuidance({ workspace }: { workspace: CopilotWorkspace }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Instruction[]>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    setData(undefined);
    setError('');
    const domain = workspace === 'newsroom' ? 'news' : 'programmes';
    void apiFetch<{ data: { instructions: Instruction[] } }>('/api/v1/ai-studio/governance/guidance?domain=' + domain, {
      signal: abort.signal, cache: 'no-store',
    }).then(reply => {
      if (!abort.signal.aborted) setData(reply.data.instructions);
    }).catch(() => {
      if (!abort.signal.aborted) setError('تعذّر فتح دليل الأسلوب لهذا النطاق.');
    });
    return () => abort.abort();
  }, [open, workspace, retry]);

  return <details className="min-w-0 border-b border-slate-200 px-4" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="my-1 flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-lg py-2 text-sm font-semibold text-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600">
      <span className="inline-flex items-center gap-2"><BookOpen size={16} aria-hidden="true" />دليل الأسلوب المعتمد</span>
    </summary>
    {open && <div className="space-y-2 pb-3 text-sm">
      {error && <p role="alert" className="text-rose-800">{error} <button type="button" className="min-h-11 font-semibold underline"
        onClick={() => setRetry(value => value + 1)}>إعادة القراءة</button></p>}
      {!error && !data && <p role="status" className="text-slate-600">جارٍ فتح التعليمات المعتمدة…</p>}
      {data?.length === 0 && <p className="text-slate-600">لا توجد تعليمات معتمدة لهذا النطاق بعد.</p>}
      {!!data?.length && <ul className="divide-y divide-slate-200">
        {data.map(instruction => <li key={instruction.key} className="py-2">
          <p className="font-semibold text-slate-900">{instruction.title} <span className="text-xs font-normal text-slate-600">الإصدار {instruction.version}</span></p>
          <p className="mt-1 whitespace-pre-line break-words text-slate-700">{instruction.body}</p>
        </li>)}
      </ul>}
    </div>}
  </details>;
}
