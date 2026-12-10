import { useEffect, useState } from 'react';
import { Link2, Unplug } from 'lucide-react';
import { ApiError, apiFetch } from '../../services/http';
import { writeBrowserHistory } from '../../services/browserHistory';
import type { CopilotWorkspace } from '../../shared/aiReview';

const path = '/api/v1/ai/google/account';
type Status = { available: boolean; connected: boolean; reconnect: boolean; hasLink: boolean };
const button = 'inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60';

export function StudioGoogleAccount({ workspace, onDisconnected }: {
  workspace: CopilotWorkspace; onDisconnected: () => void;
}) {
  const [status, setStatus] = useState<Status>();
  const [busy, setBusy] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [message, setMessage] = useState(() => {
    const result = new URLSearchParams(location.search).get('googleAi');
    return result === 'linked' ? 'رُبط حساب Google. اختر Gemini عبر Google لاستخدامه.'
      : result === 'failed' ? 'تعذّر ربط Google. تحقق من إذن حسابك ثم أعد المحاولة.' : '';
  });
  useEffect(() => {
    const controller = new AbortController();
    void apiFetch<Status>(path, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setStatus(value);
    }).catch(() => {
      if (!controller.signal.aborted) setMessage('تعذّر قراءة حالة ربط Google.');
    });
    return () => controller.abort();
  }, [workspace]);
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has('googleAi')) {
      url.searchParams.delete('googleAi');
      writeBrowserHistory('replace', history.state, url.pathname + url.search + url.hash);
    }
  }, []);

  async function manage(method: 'POST' | 'DELETE') {
    setBusy(true);
    setMessage('');
    try {
      if (method === 'POST') {
        const { url } = await apiFetch<{ url: string }>(path, { method, json: { workspace } });
        location.assign(url);
      } else {
        await apiFetch(path, { method });
        setStatus(current => current && { ...current, connected: false, reconnect: false, hasLink: false });
        setConfirmDisconnect(false);
        setMessage('فُصل حساب Google في مدار.');
        onDisconnected();
      }
    } catch (error) {
      setMessage(error instanceof ApiError ? error.message : 'تعذّر تحديث ربط Google.');
    } finally { setBusy(false); }
  }

  if (!status?.available && !status?.hasLink && !message) return null;
  return <div className="space-y-2 border-b border-slate-200 px-4 py-2 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      {status?.available && <button type="button" className={button} disabled={busy}
        onClick={() => void manage('POST')}><Link2 size={16} aria-hidden="true" />
        {status.connected ? 'تغيير حساب Google' : status.reconnect ? 'إعادة ربط Google' : 'ربط حساب Google'}
      </button>}
      {status?.hasLink && !confirmDisconnect && <button type="button" className={button} disabled={busy}
        onClick={() => setConfirmDisconnect(true)}><Unplug size={16} aria-hidden="true" />فصل الحساب</button>}
    </div>
    {confirmDisconnect && <div className="flex flex-wrap items-center gap-2">
      <p>يوقف الفصل استخدام هذا الحساب في مدار.</p>
      <button type="button" className={button} disabled={busy} onClick={() => void manage('DELETE')}>تأكيد الفصل</button>
      <button type="button" className={button} disabled={busy} onClick={() => setConfirmDisconnect(false)}>إلغاء</button>
    </div>}
    {message && <p role="status" className="text-slate-700">{message}</p>}
  </div>;
}
