import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { dataStore } from '../../services/dataStore';
import { ApiError, apiFetch } from '../../services/http';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { currentWorkspaceAssistantScope, observeWorkspaceAssistantInvalidation } from '../../services/workspaceAssistant';

const endpoint = '/api/v1/workspace-assistant/archive-source';
const withheld = 'لم يعد المصدر المحدّد متاحًا للاقتراح. حدّث قائمة المرفقات.';
const response = z.object({
  success: z.literal(true),
  scope: z.object({ userId: z.string(), dbId: z.string() }),
  data: z.object({
    kind: z.literal('protected-archive-source'),
    classification: z.literal('local-only'),
    source: z.object({
      target: z.enum(['news', 'episodes']), targetId: z.string(), attachmentId: z.string(),
      checkedAt: z.iso.datetime(),
    }),
    suggestions: z.tuple([z.string().min(1).max(200)]),
  }),
});
const time = new Intl.DateTimeFormat('ar', { dateStyle: 'short', timeStyle: 'short' });

export function ArchiveAssistantSource({ target, targetId, attachmentId, actionClass }: {
  target: 'news' | 'episodes'; targetId: string; attachmentId: string; actionClass: string;
}) {
  const [available, setAvailable] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [answer, setAnswer] = useState<z.infer<typeof response>['data']>();
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    const discovery = new AbortController();
    void apiFetch<{ available?: boolean }>(endpoint, { signal: discovery.signal, cache: 'no-store' })
      .then(result => { if (!discovery.signal.aborted) setAvailable(result?.available === true); })
      .catch(() => {});
    const stop = observeWorkspaceAssistantInvalidation(listener => dataStore.subscribe(listener), () => {
      active.current?.abort();
      active.current = null;
      setPending(false);
      setAnswer(undefined);
    });
    return () => {
      discovery.abort();
      active.current?.abort();
      active.current = null;
      stop();
    };
  }, []);

  async function select() {
    if (active.current) return;
    setAnswer(undefined);
    setError('');
    const scope = currentWorkspaceAssistantScope();
    if (!scope) { setError(withheld); return; }
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    try {
      const result = response.parse(await apiFetch(endpoint, {
        method: 'POST', json: { target, targetId, attachmentId }, signal: controller.signal, cache: 'no-store',
        headers: {
          'X-NRCS-Assistant-Actor': scope.userId,
          'X-NRCS-Assistant-Database': scope.dbId,
        },
      }));
      if (controller.signal.aborted) return;
      const current = currentWorkspaceAssistantScope();
      const source = result.data.source;
      if (current?.userId !== scope.userId || current.dbId !== scope.dbId ||
          result.scope.userId !== scope.userId || result.scope.dbId !== scope.dbId ||
          source.target !== target || source.targetId !== targetId || source.attachmentId !== attachmentId) {
        setError(withheld);
        return;
      }
      setAnswer(result.data);
    } catch (failure) {
      if (controller.signal.aborted) return;
      setError(failure instanceof ApiError && failure.status === 429
        ? 'بلغت حدّ التحقق من المصادر. حاول بعد دقيقة.' : withheld);
    } finally {
      if (active.current === controller) {
        active.current = null;
        setPending(false);
      }
    }
  }

  if (!available || !RbacService.canUseModule(apiService.getCurrentUser(), target === 'episodes' ? 'programmeAi' : 'editorialAi')) return null;
  return <div className="space-y-2 border-t border-slate-200 pt-3">
    <button type="button" className={actionClass + ' disabled:opacity-60'} disabled={pending} onClick={() => void select()}>
      اختيار المرفق مصدرًا محميًا
    </button>
    {pending && <p role="status" className="text-sm text-slate-700">جارٍ التحقق من إذن قراءة المصدر…</p>}
    {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
    {answer && <div role="status" className="space-y-1 text-sm text-slate-800">
      <p className="font-semibold">اقتراح محلي عن مرجع مَشهد</p>
      <p>{answer.suggestions[0]}</p>
      <p className="text-xs text-slate-600">وقت التحقق <time dateTime={answer.source.checkedAt}>{time.format(new Date(answer.source.checkedAt))}</time></p>
    </div>}
  </div>;
}
