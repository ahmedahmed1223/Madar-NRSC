import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';
import { ApiError, apiFetch, withRequestDeadline } from '../../services/http';

const endpoint = '/api/v1/admin/ai/workspace-assistant';
const response = z.object({
  success: z.literal(true),
  data: z.object({
    enabled: z.boolean(), deploymentEnabled: z.boolean(), available: z.boolean(), version: z.string().regex(/^[a-f0-9]{64}$/),
  }).refine(value => value.available === (value.enabled && value.deploymentEnabled)),
});
type Snapshot = z.infer<typeof response>['data'];

/** A lost PUT response must not cause a second write. Re-read the version before claiming success. */
export async function workspaceAssistantSetting(signal: AbortSignal, previous?: Snapshot): Promise<Snapshot> {
  const read = async () => response.parse(await apiFetch(endpoint, { cache: 'no-store', signal })).data;
  if (!previous) return read();
  if (!previous.deploymentEnabled) throw new Error('Disabled by deployment');
  const enabled = !previous.enabled;
  const saved = response.parse(await apiFetch(endpoint, {
    method: 'PUT', signal, json: { enabled, expectedVersion: previous.version },
  })).data;
  const current = await read();
  if (saved.enabled !== enabled || current.enabled !== enabled || saved.version !== current.version ||
      !current.deploymentEnabled) throw new ApiError(409, 'Setting changed');
  return current;
}

export function WorkspaceAssistantSettings() {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [busy, setBusy] = useState<'read' | 'save' | null>('read');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const pending = useRef<AbortController | null>(null);
  useSettingsFormGuard(false, busy === 'save');

  const sync = useCallback(async (previous?: Snapshot) => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(previous ? 'save' : 'read');
    setError('');
    setNotice('');
    try {
      const current = await withRequestDeadline(15000, signal => workspaceAssistantSetting(signal, previous), controller.signal);
      if (controller.signal.aborted) return;
      setSnapshot(current);
      if (previous) {
        setNotice(current.available ? 'تم تفعيل المساعد.' : 'تم إيقاف المساعد.');
        window.dispatchEvent(new Event('madar:workspace-assistant-changed'));
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      setSnapshot(undefined);
      setError(cause instanceof ApiError && cause.status === 409
        ? 'تغيّر الإعداد على الخادم. أعد قراءة الحالة قبل التعديل.'
        : previous ? 'تعذّر تأكيد الحفظ. أعد قراءة الحالة.' : 'تعذّر تحميل إعداد المساعد.');
    } finally {
      if (pending.current === controller) { pending.current = null; setBusy(null); }
    }
  }, []);

  useEffect(() => {
    void sync();
    return () => { pending.current?.abort(); pending.current = null; };
  }, [sync]);

  return <section aria-labelledby="workspace-assistant-settings-title" className="grid min-w-0 gap-2 rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-900 sm:p-6">
    <h2 id="workspace-assistant-settings-title" className="text-base font-bold">مساعد مساحة العمل</h2>
    <p id="workspace-assistant-hint" className="leading-6 text-slate-700">
      يشرح أدوات مدار ويجيب محليًا عن أسئلة العمل ضمن صلاحيات كل موظف. تبقى إعدادات المحادثة مستقلة.
    </p>
    {snapshot && <>
      <label className="flex min-h-11 flex-wrap items-center gap-2 font-semibold">
        <input type="checkbox" role="switch" aria-label="إتاحة مساعد مساحة العمل" aria-describedby="workspace-assistant-hint workspace-assistant-state"
          className="size-5 accent-blue-700 focus-visible:outline-offset-2" checked={snapshot.available}
          disabled={!!busy || !snapshot.deploymentEnabled} onChange={() => void sync(snapshot)} />
        إتاحة مساعد مساحة العمل
      </label>
      <p id="workspace-assistant-state" className="text-sm text-slate-700">
        {!snapshot.deploymentEnabled
          ? 'المساعد معطّل من إعدادات الخادم. يحتاج تفعيله إلى مسؤول الخادم.'
          : 'يُحفظ التغيير تلقائيًا ويشمل المؤسسة كلها.'}
      </p>
    </>}
    {error && <p role="alert" className="font-semibold text-rose-800">{error}</p>}
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" disabled={!!busy} onClick={() => void sync()}
        className="min-h-11 rounded-lg border border-slate-300 px-3 font-semibold hover:bg-slate-50 disabled:opacity-60">تحديث الحالة</button>
      <span role="status">{busy === 'save' ? 'جارٍ تأكيد الحفظ…' : busy === 'read' ? 'جارٍ قراءة الحالة…' : notice}</span>
    </div>
  </section>;
}
