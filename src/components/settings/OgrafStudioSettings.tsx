import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, CircleAlert, RefreshCw, Save } from 'lucide-react';
import { z } from 'zod';
import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { ApiError, apiFetch } from '../../services/http';
import { trustedStudioAddress } from '../../shared/ografStudioUrl';
import { SettingsDiscardButton } from './SettingsDiscardButton';
import { GraphicsControlDevices } from '../media/GraphicsControlDevices';

const endpoint = '/api/v1/graphics-studio/settings';
const snapshot = z.object({
  revision: z.number().int().nonnegative(),
  enabled: z.boolean(), certificationEnabled: z.boolean(), studioUrl: z.string(),
  requireIndependentReview: z.boolean().default(true),
  allowedOrigins: z.array(z.string()), workerStatus: z.enum(['unconfigured', 'offline', 'ready']),
});
type Settings = z.infer<typeof snapshot>;
type Draft = Pick<Settings, 'enabled' | 'studioUrl' | 'certificationEnabled' | 'requireIndependentReview'>;
const draftOf = ({ enabled, studioUrl, certificationEnabled, requireIndependentReview }: Settings): Draft =>
  ({ enabled, studioUrl, certificationEnabled, requireIndependentReview });
const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-3 text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50';
const workers = {
  unconfigured: ['لم تُجهَّز خدمة الفحص', 'اطلب من مسؤول الخادم ربط عامل الفحص المعزول بمدار ثم حدّث الحالة.'],
  offline: ['خدمة الفحص غير متصلة', 'تحقّق من تشغيل العامل واتصاله بمدار ثم حدّث الحالة.'],
  ready: ['خدمة الفحص جاهزة', 'يطلب المصمّم فحص المراجعة المحفوظة من داخل الاستوديو.'],
};

export function OgrafWorkerState({ status }: { status: Settings['workerStatus'] }) {
  const [label, hint] = workers[status];
  const ready = status === 'ready';
  const Icon = ready ? CheckCircle2 : CircleAlert;
  return <div role="status" className="min-w-0 space-y-1">
    <p className={'flex items-center gap-2 font-bold ' + (ready ? 'text-emerald-800' : 'text-amber-800')}>
      <Icon className="size-4 shrink-0" aria-hidden="true" />{label}
    </p>
    <p className="text-xs leading-5 text-slate-700">{hint}</p>
  </div>;
}

export function OgrafStudioSettings({ canChangeReviewPolicy = false }: { canChangeReviewPolicy?: boolean } = {}) {
  const [saved, setSaved] = useState<Settings>();
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState<'loading' | 'saving' | null>('loading');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [conflict, setConflict] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const editorChanged = !!saved && !!draft && (saved.enabled !== draft.enabled ||
    saved.certificationEnabled !== draft.certificationEnabled || saved.studioUrl !== draft.studioUrl);
  const policyChanged = canChangeReviewPolicy && saved?.requireIndependentReview !== draft?.requireIndependentReview;
  const dirty = editorChanged || policyChanged;
  const url = saved && draft && trustedStudioAddress(draft.studioUrl, saved.allowedOrigins, window.location.origin);
  const noOrigin = !saved?.allowedOrigins.length;
  const invalid = !noOrigin && !url;
  const blocked = editorChanged && (noOrigin || invalid || (draft?.certificationEnabled && saved.workerStatus !== 'ready'));
  const saving = busy === 'saving';
  const discard = () => {
    if (saved) setDraft(draftOf(saved));
    setError('');
    setMessage('');
    setConflict(false);
  };
  useSettingsFormGuard(dirty, saving, discard);
  useUnsavedChangesGuard(dirty);

  async function request(save: boolean, replace = false) {
    if (pending.current || (save && (!saved || !draft || !dirty || blocked || conflict))) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(save ? 'saving' : 'loading');
    setError('');
    setMessage('');
    try {
      const result = snapshot.parse(await apiFetch(endpoint, {
        signal: controller.signal, cache: 'no-store',
        ...(save ? { method: 'PUT', json: {
          revision: saved.revision,
          ...(editorChanged && { enabled: draft.enabled, certificationEnabled: draft.certificationEnabled, studioUrl: url ?? '' }),
          ...(policyChanged && { requireIndependentReview: draft.requireIndependentReview }),
        } } : {}),
      }));
      if (controller.signal.aborted) return;
      if (!save && !replace && dirty && saved && result.revision !== saved.revision) {
        setConflict(true);
        setError('تغيّرت الإعدادات لدى مستخدم آخر. احتفظ بقيمك ثم أعد تحميل الإعدادات قبل الحفظ.');
        return;
      }
      setSaved(result);
      if (save || replace || !dirty) setDraft(draftOf(result));
      setConflict(false);
      if (save) setMessage('حُفظت إعدادات OGraf. أعد فتح الاستوديو لتطبيقها.');
      else if (saved) setMessage(replace ? 'حُمّلت أحدث إعدادات الاستوديو.' : 'حُدّثت حالة خدمة الفحص.');
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 409) {
        setConflict(true);
        setError('تعذّر الحفظ بسبب تغيّر الإعدادات أو حالة خدمة الفحص. حدّث الحالة وراجع القيم.');
      } else if (failure instanceof ApiError && failure.status === 400) {
        setError('راجع عنوان المحرّر والنطاق الموثوق، ثم أعد المحاولة.');
      } else if (failure instanceof ApiError && failure.status === 403) {
        setError(policyChanged ? 'تغيير سياسة الاعتماد متاح لمدير النظام فقط.' : 'تحتاج إلى صلاحية إدارة إعدادات النظام.');
      } else {
        setError(save ? 'لم يؤكد الخادم حفظ الإعدادات. ما زالت تعديلاتك هنا.' : 'تعذّر تحديث إعدادات الاستوديو. تحقّق من الاتصال وأعد المحاولة.');
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(null);
      }
    }
  }

  useEffect(() => {
    void request(false);
    return () => { pending.current?.abort(); pending.current = null; };
  }, []);

  const change = (values: Partial<Draft>) => {
    setDraft(current => ({ ...current, ...values }));
    setMessage('');
  };
  return <section aria-labelledby="ograf-settings-title" className="min-w-0 space-y-4 text-sm text-slate-900">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="ograf-settings-title" className="text-base font-bold">استوديو OGraf</h2>
      <button type="button" disabled={!!busy} className={button + ' border border-slate-300 text-blue-800 hover:bg-slate-50'}
        onClick={() => void request(false)}>
        <RefreshCw size={16} aria-hidden="true" />
        {busy === 'loading' ? 'جارٍ تحديث الحالة…' : saved ? 'تحديث الحالة' : 'إعادة المحاولة'}
      </button>
    </div>
    {saved && draft && <>
      {canChangeReviewPolicy && <div className="border-b border-slate-200 pb-3">
        <label className="flex min-h-11 items-center gap-2 font-bold">
          <input type="checkbox" checked={draft.requireIndependentReview} disabled={!!busy || conflict}
            aria-describedby="ograf-review-help" onChange={e => change({ requireIndependentReview: e.target.checked })} />
          اشتراط مراجع آخر لاعتماد القالب
        </label>
        <p id="ograf-review-help" className="text-xs leading-5 text-slate-700">
          {draft.requireIndependentReview
            ? 'يتولى شخص آخر لديه صلاحية الاعتماد مراجعة القالب بعد نجاح الفحص وإضافته إلى مكتبة القسم.'
            : 'يمكن لمدير النظام الذي يملك صلاحية الاعتماد مراجعة قالب صمّمه بنفسه وإضافته إلى مكتبة قسمه بعد نجاح الفحص. يبقى المراجع الآخر مطلوبًا لبقية المصمّمين.'}
        </p>
      </div>}
      <fieldset disabled={!!busy || conflict || noOrigin} className="min-w-0 space-y-3">
        <label className="flex min-h-11 items-center gap-2 font-bold">
          <input type="checkbox" checked={draft.enabled}
            onChange={e => change(e.target.checked ? { enabled: true } : { enabled: false, certificationEnabled: false })} />
          إتاحة المحرّر الخارجي للمصمّمين
        </label>
        <div className="space-y-1.5">
          <label htmlFor="ograf-editor-url" className="block font-bold">عنوان محرّر OGraf</label>
          <input type="url" dir="ltr" autoComplete="off" spellCheck={false} id="ograf-editor-url" maxLength={2048}
            className="min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900"
            value={draft.studioUrl} list="ograf-origins" placeholder="https://studio.example.org/"
            aria-describedby="ograf-origin-help" aria-invalid={invalid} onChange={e => change({ studioUrl: e.target.value })} />
          <datalist id="ograf-origins">{saved.allowedOrigins.map(origin => <option key={origin} value={origin + '/'} />)}</datalist>
          <p id="ograf-origin-help" className="break-words text-xs leading-5 text-slate-700">
            {saved.allowedOrigins.length ? <>النطاقات الموثوقة على الخادم <bdi dir="ltr">{saved.allowedOrigins.join(' · ')}</bdi></>
              : 'لم يحدّد الخادم نطاقًا موثوقًا للمحرّر. اطلب من مسؤول الخادم إضافته ثم حدّث الحالة.'}
          </p>
          {invalid && <p role="alert" className="text-xs text-rose-700">أدخل عنوان HTTPS من النطاقات الموثوقة، دون بيانات دخول أو معاملات إضافية.</p>}
        </div>
        <div className="space-y-2 border-t border-slate-200 pt-4">
          <OgrafWorkerState status={saved.workerStatus} />
          <label className="flex min-h-11 items-center gap-2 font-bold">
            <input type="checkbox" checked={draft.certificationEnabled}
              disabled={!draft.enabled || (!draft.certificationEnabled && saved.workerStatus !== 'ready')}
              onChange={e => change({ certificationEnabled: e.target.checked })} />
            السماح بإرسال القوالب للفحص المعزول
          </label>
          {editorChanged && draft.certificationEnabled && saved.workerStatus !== 'ready' &&
            <p className="text-xs text-amber-800">لحفظ إعدادات المحرّر، أوقف طلبات الفحص أو حدّث الحالة بعد عودة الاتصال.</p>}
        </div>
      </fieldset>
      <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3">
        <button type="button" disabled={!!busy || !dirty || blocked || conflict}
          className={button + ' bg-blue-700 text-white hover:bg-blue-800'} onClick={() => void request(true)}>
          <Save size={16} aria-hidden="true" />{saving ? 'جارٍ الحفظ…' : 'حفظ إعدادات الاستوديو'}
        </button>
        <SettingsDiscardButton disabled={!!busy || !dirty}
          label={conflict ? 'تحميل آخر نسخة بدل تعديلاتي' : undefined}
          onDiscard={conflict ? () => void request(false, true) : discard} />
        {dirty && <span className="text-xs text-slate-600">تغييرات غير محفوظة</span>}
      </div>
    </>}
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    {message && <p role="status" className="text-sm text-emerald-800">{message}</p>}
    <GraphicsControlDevices />
  </section>;
}
