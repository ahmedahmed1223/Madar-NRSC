import { useState, type FormEvent } from 'react';
import { Copy, Link2, Save } from 'lucide-react';
import { FormSaveBar } from '../common/FormSaveBar';
import { Modal } from '../common/Modal';
import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';
import { ApiError, apiFetch } from '../../services/http';
import { notify } from '../../services/notify';

const endpoint = '/api/v1/admin/ai/google/settings';
const empty = { projectId: '', clientId: '', model: '', enabled: false, clientSecret: '' };
type Draft = typeof empty;
type Settings = Omit<Draft, 'clientSecret'> & {
  revision: string | null; redirectUri: string | null; hasSecret: boolean; canSave: boolean;
};
type SettingsReview = Omit<Draft, 'clientSecret'> & {
  expectedRevision: string | null; replaceSecret: boolean;
  review: { expiresAt: number; nonce: string; proof: string };
};
const field = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900';
const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-semibold disabled:opacity-60';
const toDraft = ({ projectId, clientId, model, enabled }: Settings): Draft => ({ projectId, clientId, model, enabled, clientSecret: '' });

export function GoogleAiSettings() {
  const [saved, setSaved] = useState<Settings>();
  const [draft, setDraft] = useState(empty);
  const [busy, setBusy] = useState<'load' | 'review' | 'apply'>();
  const [review, setReview] = useState<SettingsReview>();
  const [failure, setFailure] = useState('');
  const dirty = !!saved && JSON.stringify(draft) !== JSON.stringify(toDraft(saved));
  useSettingsFormGuard(dirty, busy !== undefined, () => {
    if (saved) apply(saved);
    setReview(undefined);
    setFailure('');
  });

  function apply(settings: Settings) {
    setSaved(settings);
    setDraft(toDraft(settings));
  }

  async function load() {
    setBusy('load');
    setFailure('');
    try { apply(await apiFetch<Settings>(endpoint)); }
    catch { setFailure('تعذّر تحميل إعدادات Google.'); }
    finally { setBusy(undefined); }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!saved || busy || !dirty) return;
    setBusy('review');
    setFailure('');
    try {
      const next = await apiFetch<{ success: true; data: SettingsReview }>(endpoint + '/review', { method: 'POST', json: {
        projectId: draft.projectId, clientId: draft.clientId, model: draft.model, enabled: draft.enabled,
        expectedRevision: saved.revision, replaceSecret: !!draft.clientSecret,
      } });
      setReview(next.data);
    } catch (error) { setFailure(error instanceof ApiError ? error.message : 'تعذّرت مراجعة إعدادات Google.'); }
    finally { setBusy(undefined); }
  }

  async function confirmSave() {
    if (!saved || !review || busy) return;
    setBusy('apply');
    setFailure('');
    try {
      const { clientSecret } = draft;
      apply(await apiFetch<Settings>(endpoint, { method: 'PUT', json: {
        projectId: review.projectId, clientId: review.clientId, model: review.model, enabled: review.enabled,
        expectedRevision: review.expectedRevision, replaceSecret: review.replaceSecret, review: review.review,
        ...(clientSecret ? { clientSecret } : {}),
      } }));
      setReview(undefined);
      notify({ type: 'success', message: 'حُفظت إعدادات Gemini عبر Google.' });
    } catch (error) {
      setReview(undefined);
      setFailure(error instanceof ApiError ? error.message : 'تعذّر حفظ الإعدادات. راجع الحالة وافتح مراجعة جديدة.');
    }
    finally { setBusy(undefined); }
  }

  const needsSecret = !saved?.hasSecret || draft.clientId.trim() !== saved.clientId;
  const needsReconnect = !!saved?.hasSecret && (needsSecret || !!draft.clientSecret || draft.projectId.trim() !== saved.projectId);
  return <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 sm:p-5" aria-labelledby="ai-account-settings">
    <h2 id="ai-account-settings" className="flex items-center gap-2 font-bold text-slate-900">
      <Link2 size={18} aria-hidden="true" />الربط بحسابات الذكاء الاصطناعي
    </h2>
    <details onToggle={event => { if (event.currentTarget.open && !saved && !busy) void load(); }}>
      <summary className="flex min-h-11 cursor-pointer items-center font-semibold text-slate-900">إعداد Gemini عبر Google</summary>
      <div className="space-y-3 pt-2">
        <p className="text-sm text-slate-700">يسمح هذا الربط للمستخدم المخوّل بتشغيل Gemini من حساب Google ضمن مشروع المؤسسة.</p>
        {busy === 'load' && <p role="status" className="text-sm">جارٍ تحميل الإعدادات…</p>}
        {failure && <p role="alert" className="text-sm text-rose-800">{failure}</p>}
        {failure && (!saved || !dirty) && <button type="button" className={button} onClick={() => void load()}>إعادة التحميل</button>}
        {saved && <form onSubmit={save} className="space-y-4">
          {!saved.canSave && <p role="status" className="text-sm text-amber-900">يتطلب الحفظ تفعيل تشفير أسرار الخادم وضبط عنوان مدار العام بصيغة HTTPS.</p>}
          {saved.redirectUri && <div className="rounded-lg bg-slate-50 p-3 text-sm text-slate-800">
            <p className="font-semibold">عنوان العودة في Google Cloud</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="min-w-0 break-all" dir="ltr">{saved.redirectUri}</code>
              <button type="button" className={button} aria-label="نسخ عنوان العودة" onClick={() => {
                void navigator.clipboard.writeText(saved.redirectUri!).then(() =>
                  notify({ type: 'success', message: 'نُسخ عنوان العودة.' })).catch(() =>
                  notify({ type: 'error', message: 'تعذّر النسخ التلقائي. حدد العنوان وانسخه.' }));
              }}><Copy size={16} aria-hidden="true" />نسخ</button>
            </div>
          </div>}
          <fieldset disabled={!saved.canSave || !!busy} className="grid min-w-0 gap-3 sm:grid-cols-2">
            <label className="grid min-w-0 gap-1 text-sm font-semibold">معرّف مشروع Google Cloud
              <input className={field} dir="ltr" value={draft.projectId} required maxLength={30}
                onChange={event => setDraft({ ...draft, projectId: event.target.value })} />
            </label>
            <label className="grid min-w-0 gap-1 text-sm font-semibold">معرّف عميل OAuth
              <input className={field} dir="ltr" value={draft.clientId} required maxLength={240}
                onChange={event => setDraft({ ...draft, clientId: event.target.value })} />
            </label>
            <label className="grid min-w-0 gap-1 text-sm font-semibold">سر عميل OAuth
              <input type="password" className={field} dir="ltr" value={draft.clientSecret} autoComplete="new-password"
                required={needsSecret} maxLength={512} placeholder={needsSecret ? '' : 'اتركه فارغًا للاحتفاظ بالسر المحفوظ'}
                onChange={event => setDraft({ ...draft, clientSecret: event.target.value })} />
            </label>
            <label className="grid min-w-0 gap-1 text-sm font-semibold">معرّف نموذج Gemini
              <input className={field} dir="ltr" value={draft.model} required maxLength={127}
                onChange={event => setDraft({ ...draft, model: event.target.value })} />
            </label>
            <label className="flex min-h-11 items-center gap-2 text-sm font-semibold sm:col-span-2">
              <input type="checkbox" checked={draft.enabled} onChange={event => setDraft({ ...draft, enabled: event.target.checked })} />
              إتاحة ربط حساب Google
            </label>
          </fieldset>
          {needsReconnect &&
            <p className="text-sm text-amber-900">بعد تغيير المشروع أو بيانات العميل، سيحتاج المستخدمون إلى إعادة ربط حساباتهم.</p>}
          <FormSaveBar docked={false} saving={busy === 'review' || busy === 'apply'} status={dirty ? 'تعديلات بانتظار المراجعة' : undefined}>
            <button type="submit" className={button + ' bg-blue-700 text-white'} disabled={!dirty || !!busy || !saved.canSave}>
              <Save size={16} aria-hidden="true" />مراجعة الحفظ
            </button>
            <button type="button" className={button} disabled={!dirty || !!busy} onClick={() => { apply(saved); setFailure(''); }}>إلغاء التغييرات</button>
            <button type="button" className={button} disabled={!!busy || dirty} onClick={() => void load()}>تحديث الحالة</button>
          </FormSaveBar>
        </form>}
        <a className="inline-flex min-h-11 items-center text-sm font-semibold text-blue-800 underline" href="https://developers.google.com/identity/protocols/oauth2/web-server" target="_blank" rel="noreferrer">دليل إعداد OAuth في Google</a>
      </div>
    </details>
    <Modal isOpen={!!review} onClose={() => { if (busy !== 'apply') setReview(undefined); }} title="مراجعة إعداد Gemini عبر Google" maxWidth="md">
      {review && <div className="space-y-4">
        <p className="text-sm leading-relaxed text-slate-700">راجع التغيير قبل حفظه. تغيير المشروع أو بيانات OAuth قد يتطلب إعادة ربط حسابات المستخدمين.</p>
        <dl className="divide-y divide-slate-200 border-y border-slate-200 text-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2"><dt>مشروع Google Cloud</dt><dd className="break-all font-mono" dir="ltr">{review.projectId}</dd></div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2"><dt>عميل OAuth</dt><dd className="break-all font-mono" dir="ltr">{review.clientId}</dd></div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2"><dt>نموذج Gemini</dt><dd className="font-mono" dir="ltr">{review.model}</dd></div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2"><dt>إتاحة ربط الحسابات</dt><dd>{review.enabled ? 'مفعّلة' : 'متوقفة'}</dd></div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2"><dt>سر OAuth</dt><dd>{review.replaceSecret ? 'سيُستبدل بالسر الجديد' : 'سيُحتفظ بالسر الحالي'}</dd></div>
        </dl>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={button} disabled={busy === 'apply'} onClick={() => setReview(undefined)}>إلغاء</button>
          <button type="button" className={button + ' bg-blue-700 text-white'} disabled={busy === 'apply'} onClick={() => void confirmSave()}>
            <Save size={16} aria-hidden="true" />{busy === 'apply' ? 'جارٍ الحفظ…' : 'تأكيد وحفظ'}
          </button>
        </div>
      </div>}
    </Modal>
    <div className="space-y-1 border-t border-slate-200 pt-3 text-sm text-slate-700">
      <p><strong>ChatGPT</strong> يتطلب تفعيل ربط الموقع واعتماد مشاركة استخدام الخطة من OpenAI.</p>
      <a className="inline-flex min-h-11 items-center font-semibold text-blue-800 underline" href="https://developers.openai.com/siwc/request-client-id" target="_blank" rel="noreferrer">التحقق من أهلية المؤسسة</a>
    </div>
  </section>;
}
