import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { RefreshCw } from 'lucide-react';
import { z } from 'zod';
import { ApiError, apiFetch } from '../../services/http';
import { Modal } from '../common/Modal';

const endpoint = '/api/v1/admin/ai/providers';
const title = 'مزوّدو الذكاء الاصطناعي';
const providerNames = {
  openai: 'OpenAI', gemini: 'Gemini', openrouter: 'OpenRouter', anthropic: 'Anthropic',
  deepseek: 'DeepSeek', ollama: 'Ollama', custom: 'مزوّد مخصّص',
};
const providerId = z.enum(['openai', 'gemini', 'openrouter', 'anthropic', 'deepseek', 'ollama', 'custom']);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const profile = z.object({
  id: z.uuidv4(), provider: providerId, revision: z.int().positive(),
  state: z.enum(['active', 'revoked']), updatedAt: z.iso.datetime(),
});
const catalog = z.object({
  version: digest, defaultProvider: providerId.nullable(), managedCredentialsEnabled: z.boolean(),
  storageEncryption: z.enum(['configured', 'not-configured']),
  providers: z.array(z.object({
    id: providerId, state: z.enum(['configured-unverified', 'not-configured', 'adapter-unavailable', 'vault-selected']),
  })),
  profiles: z.array(profile),
});
const operation = z.enum(['create', 'rotate', 'revoke']);
const mutation = z.object({ action: operation, version: digest, profile });
const receipt = z.object({
  action: operation, version: digest, provider: providerId.optional(), profile: profile.optional(),
  fingerprint: digest, review: z.object({ expiresAt: z.int().positive(), proof: digest }),
});

type Catalog = z.infer<typeof catalog>;
type Profile = z.infer<typeof profile>;
type Intent = {action: 'create'; provider: Profile['provider']} | {action: 'rotate' | 'revoke'; target: Profile};
type Review = z.infer<typeof receipt> & { intent: Intent };
const changeCopy = {
  create: { title: 'مراجعة إضافة مرجع', note: 'يحفظ التأكيد المفتاح في خزنة مدار.', confirm: 'حفظ المرجع', done: 'حُفظ مرجع الاتصال.' },
  rotate: { title: 'مراجعة استبدال المفتاح', note: 'يستبدل التأكيد المفتاح المحفوظ لهذا المرجع.', confirm: 'تأكيد الاستبدال', done: 'استُبدل مفتاح مرجع الاتصال.' },
  revoke: { title: 'مراجعة إبطال المرجع', note: 'يزيل التأكيد السر المحفوظ لهذا المرجع من الخزنة.', confirm: 'تأكيد الإبطال', done: 'أُبطل مرجع الاتصال.' },
};
const field = 'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600';
type Action = 'load' | 'preview' | 'apply';

const providerStatus = {
  'configured-unverified': 'مُعدّ على الخادم · الاتصال غير متحقق',
  'not-configured': 'غير مُعدّ على الخادم',
  'vault-selected': 'مرجع الخزنة محدّد على الخادم',
  'adapter-unavailable': 'الربط غير متاح',
};
const reviewErrors: Readonly<Record<string, string>> = {
  AI_PROVIDER_VERSION_CHANGED: 'تغيّر سجل المراجع. راجع النسخة الحالية وافتح معاينة جديدة.',
  AI_PROVIDER_PROFILE_UNAVAILABLE: 'لم يعد هذا المرجع متاحًا لهذا الإجراء. تحقّق من حالته في القائمة.',
  AI_PROVIDER_REVIEW_INVALID: 'تعذّر التحقق من المراجعة لهذه الجلسة. افتح معاينة جديدة.',
  AI_PROVIDER_REVIEW_EXPIRED: 'انتهت مهلة المراجعة. افتح معاينة جديدة.',
  AI_PROVIDER_ENCRYPTION_REQUIRED: 'تتطلب إدارة المراجع تفعيل تشفير الخزنة على الخادم.',
  AI_PROVIDER_CAPACITY: 'بلغ سجل مراجع الاتصال سعته.',
  AI_PROVIDER_CATALOG_INVALID: 'تعذّر قبول بيانات المراجعة. افتح معاينة جديدة وتحقّق من المفتاح قبل الإرسال.',
};
const loadError = 'تعذّر قراءة سجل المزوّدين. أعد المحاولة.';
const noAccess = 'لم تعد صلاحية إدارة مراجع المزوّدين متاحة.';
const secondary = 'flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-bold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60';
const number = new Intl.NumberFormat('ar', { numberingSystem: 'arab', useGrouping: false });
const timestamp = new Intl.DateTimeFormat('ar', { dateStyle: 'short', timeStyle: 'short' });

function matchesProfile(actual: Profile, expected: Profile) {
  return actual.id === expected.id && actual.provider === expected.provider && actual.revision === expected.revision;
}

function response<T>(data: z.ZodType<T>) {
  return z.object({ success: z.literal(true), data });
}

async function readCatalog(signal: AbortSignal) {
  return response(catalog).parse(await apiFetch(endpoint, { signal })).data;
}

export function AiProviderCatalog() {
  const heading = useId();
  const providerField = useId();
  const credentialField = useId();
  const providerSelect = useRef<HTMLSelectElement>(null);
  const credentialInput = useRef<HTMLInputElement>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const inflight = useRef<AbortController | null>(null);
  const [current, setCurrent] = useState<Catalog>();
  const [pending, setPending] = useState<Action | null>('load');
  const [preview, setPreview] = useState<Review>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const begin = useCallback((action: Action) => {
    if (inflight.current) return;
    const control = new AbortController();
    inflight.current = control;
    setPending(action);
    setError('');
    setNotice('');
    return control;
  }, []);

  const finish = useCallback((control: AbortController) => {
    if (inflight.current !== control) return;
    inflight.current = null;
    setPending(null);
  }, []);

  const load = useCallback(async () => {
    const control = begin('load');
    if (!control) return;
    try {
      const next = await readCatalog(control.signal);
      if (!control.signal.aborted) setCurrent(next);
    } catch (failure) {
      if (control.signal.aborted) return;
      setCurrent(undefined);
      setError(failure instanceof ApiError && failure.status === 403 ? noAccess : loadError);
    } finally { finish(control); }
  }, [begin, finish]);

  useEffect(() => {
    void load();
    return () => {
      inflight.current?.abort();
      inflight.current = null;
    };
  }, [load]);

  async function recover(failure: unknown, action: 'preview' | 'apply', signal: AbortSignal) {
    if (signal.aborted) return;
    const api = failure instanceof ApiError ? failure : null;
    if (api?.status === 401 || api?.status === 403) {
      setCurrent(undefined);
      setError(noAccess);
      return;
    }
    const known = api?.code && Object.hasOwn(reviewErrors, api.code) ? reviewErrors[api.code] : '';
    const message = known || (action === 'apply'
      ? 'تعذّر التأكد من نتيجة الحفظ. تحقّق من سجل المراجع قبل إعادة المحاولة.'
      : 'تعذّر فتح المراجعة. أعد المحاولة.');
    setError(message);
    if (action === 'apply' || api?.status === 409 || api?.status === 404) {
      setCurrent(undefined);
      try {
        const next = await readCatalog(signal);
        if (!signal.aborted) setCurrent(next);
      } catch {
        if (!signal.aborted) setError(message + ' تعذّر تحديث القائمة.');
      }
    }
  }

  function targetInput(intent: Intent, expectedVersion: string) {
    if (intent.action === 'create') return { action: intent.action, provider: intent.provider, expectedVersion };
    const target = { profileId: intent.target.id, expectedVersion };
    return intent.action === 'rotate' ? { ...target, action: intent.action } : target;
  }

  async function prepare(intent: Intent) {
    if (!current || current.storageEncryption !== 'configured' || preview ||
        (intent.action !== 'create' && intent.target.state !== 'active')) return;
    const control = begin('preview');
    if (!control) return;
    try {
      const route = intent.action === 'revoke' ? '/preview-revocation' : '/preview-credential';
      const next = response(receipt).parse(await apiFetch(endpoint + route, {
        method: 'POST', json: targetInput(intent, current.version), signal: control.signal,
      })).data;
      if (control.signal.aborted) return;
      const targetMatches = intent.action === 'create'
        ? next.provider === intent.provider && !next.profile
        : next.profile?.state === 'active' && matchesProfile(next.profile, intent.target);
      if (next.version !== current.version || next.action !== intent.action || !targetMatches) {
        throw new Error('Provider preview changed its target');
      }
      setPreview({ ...next, intent });
    } catch (failure) {
      await recover(failure, 'preview', control.signal);
    } finally { finish(control); }
  }

  async function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preview || !current) return;
    const { intent } = preview;
    const credential = credentialInput.current;
    if (intent.action !== 'revoke' && !credential?.value) return;
    const control = begin('apply');
    if (!control) return;
    try {
      const json = {
        ...targetInput(intent, preview.version), fingerprint: preview.fingerprint, review: preview.review,
        ...(intent.action !== 'revoke' && { secret: credential?.value }),
      };
      if (credential) credential.value = '';
      const route = intent.action === 'revoke' ? '/apply-revocation' : '/apply-credential';
      const result = response(mutation).parse(await apiFetch(endpoint + route, {
        method: 'POST', json, signal: control.signal,
      })).data;
      if (control.signal.aborted) return;
      const targetMatches = intent.action === 'create'
        ? result.profile.provider === intent.provider && result.profile.revision === 1 &&
          !current.profiles.some(item => item.id === result.profile.id)
        : matchesProfile(result.profile, { ...intent.target, revision: intent.target.revision + 1 });
      const expectedState = intent.action === 'revoke' ? 'revoked' : 'active';
      if (result.version === current.version || result.action !== intent.action || result.profile.state !== expectedState || !targetMatches) {
        throw new Error('Provider mutation returned an unexpected target');
      }
      setCurrent({
        ...current, version: result.version,
        profiles: intent.action === 'create' ? [...current.profiles, result.profile] :
          current.profiles.map(item => item.id === result.profile.id ? result.profile : item),
      });
      setNotice(changeCopy[intent.action].done);
    } catch (failure) {
      setPreview(undefined);
      await recover(failure, 'apply', control.signal);
    } finally {
      if (!control.signal.aborted) {
        setPreview(undefined);
        requestAnimationFrame(() => refreshButton.current?.focus({ preventScroll: true }));
      }
      finish(control);
    }
  }

  const unavailable = pending !== null || !!preview;
  const copy = preview && changeCopy[preview.action];

  return <section aria-labelledby={heading} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id={heading} className="text-base font-bold text-slate-900">{title}</h2>
      <button ref={refreshButton} type="button" className={secondary} disabled={pending !== null} onClick={() => void load()}>
        <RefreshCw className="size-4" aria-hidden="true" />
        تحديث القائمة
      </button>
    </div>
    {error && <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm font-medium text-rose-800">{error}</p>}
    <p role="status" className="text-sm text-slate-700 empty:hidden">
      {pending === 'load' ? 'جارٍ قراءة سجل المزوّدين…' :
        pending === 'preview' ? 'جارٍ إعداد المراجعة…' : pending === 'apply' ? 'جارٍ تنفيذ الإجراء…' : notice}
    </p>
    {current && <>
      <ul aria-label="إعداد المزوّدين" className="divide-y divide-slate-200">
        {current.providers.map(item => <li key={item.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2 text-sm">
          <span className="font-semibold text-slate-900"><bdi>{providerNames[item.id]}</bdi>
            {item.id === current.defaultProvider && <span className="ms-2 text-xs text-slate-600">الافتراضي</span>}
          </span>
          <span className="text-slate-700">{providerStatus[item.state]}</span>
        </li>)}
      </ul>
      <div className="space-y-2 border-t border-slate-200 pt-3">
        <h3 className="text-sm font-bold text-slate-900">مراجع الاتصال المحفوظة</h3>
        {!current.managedCredentialsEnabled && <p className="text-sm text-slate-700">يستخدم التشغيل إعدادات المزوّد على الخادم.</p>}
        {current.storageEncryption !== 'configured' ? <p className="text-sm text-slate-700">تتطلب إدارة المراجع تفعيل تشفير الخزنة.</p> :
          <form className="flex flex-wrap items-end gap-x-3 gap-y-2 py-2" onSubmit={event => {
            event.preventDefault();
            const provider = providerId.safeParse(providerSelect.current?.value);
            if (!unavailable && provider.success && current.providers.some(item => item.id === provider.data && item.state !== 'adapter-unavailable')) {
              void prepare({ action: 'create', provider: provider.data });
            }
          }}>
            <label htmlFor={providerField} className="flex min-w-0 flex-col gap-1 text-sm font-semibold text-slate-800">
              مزوّد المرجع الجديد
              <select ref={providerSelect} id={providerField} className={field} defaultValue="" required disabled={unavailable}>
                <option value="" disabled>اختر المزوّد</option>
                {current.providers.filter(item => item.state !== 'adapter-unavailable').map(item =>
                  <option key={item.id} value={item.id}>{providerNames[item.id]}</option>)}
              </select>
            </label>
            <button type="submit" className={secondary + ' aria-disabled:opacity-60'} aria-disabled={unavailable}>مراجعة إضافة مرجع</button>
          </form>}
        {current.profiles.length === 0 ? <p className="text-sm text-slate-700">لا توجد مراجع اتصال محفوظة.</p> :
          <ul aria-label="مراجع الاتصال المحفوظة" className="divide-y divide-slate-200">
            {current.profiles.map(item => <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div className="min-w-0">
                <p className="flex flex-wrap items-baseline gap-x-2 text-sm font-semibold text-slate-900">
                  <bdi>{providerNames[item.provider]}</bdi>
                  <span className="text-xs font-medium text-slate-700">{item.state === 'active' ? 'نشط' : 'مُبطل'}</span>
                </p>
                <p id={heading + item.id} className="text-xs text-slate-700">
                  <bdi className="break-all font-mono">{item.id}</bdi>
                </p>
                <p className="text-xs text-slate-700">
                  <span>الإصدار {number.format(item.revision)}</span>
                  <span className="ms-2">حُدّث <time dateTime={item.updatedAt}>{timestamp.format(new Date(item.updatedAt))}</time></span>
                </p>
              </div>
              {item.state === 'active' && current.storageEncryption === 'configured' &&
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={secondary + ' aria-disabled:opacity-60'} aria-describedby={heading + item.id}
                    aria-disabled={unavailable} onClick={() => { if (!unavailable) void prepare({ action: 'rotate', target: item }); }}>
                    مراجعة الاستبدال
                  </button>
                  <button type="button" className={secondary + ' aria-disabled:opacity-60'} aria-describedby={heading + item.id}
                    aria-disabled={unavailable} onClick={() => { if (!unavailable) void prepare({ action: 'revoke', target: item }); }}>
                    مراجعة الإبطال
                  </button>
                </div>}
            </li>)}
          </ul>}
      </div>
    </>}
    <Modal isOpen={!!preview} onClose={() => setPreview(undefined)}
      title={copy?.title ?? ''} maxWidth="md" initialFocusRef={cancelButton}>
      {preview && copy && <form onSubmit={event => void apply(event)}>
        <p className="text-sm leading-relaxed text-slate-700">{copy.note}</p>
        <dl className="mt-3 divide-y divide-slate-200 border-y border-slate-200 text-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
            <dt className="text-slate-700">المزوّد</dt>
            <dd className="font-semibold text-slate-900"><bdi>{providerNames[preview.intent.action === 'create' ? preview.intent.provider : preview.intent.target.provider]}</bdi></dd>
          </div>
          {preview.profile && <>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
              <dt className="text-slate-700">المرجع</dt><dd className="min-w-0 break-all font-mono text-xs text-slate-900"><bdi>{preview.profile.id}</bdi></dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 py-2">
              <dt className="text-slate-700">الإصدار</dt><dd className="font-semibold text-slate-900">{number.format(preview.profile.revision)}</dd>
            </div>
          </>}
        </dl>
        {preview.action !== 'revoke' && <label htmlFor={credentialField} className="mt-3 flex flex-col gap-1 text-sm font-semibold text-slate-900">
          مفتاح الاتصال الجديد
          <input ref={credentialInput} id={credentialField} type="password" required minLength={8} maxLength={512}
            pattern="[!-~]{8,512}" title="من 8 إلى 512 محرفًا لاتينيًا قابلًا للطباعة من دون مسافات"
            dir="ltr" autoComplete="off" spellCheck={false} className={field} disabled={pending === 'apply'} />
        </label>}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button ref={cancelButton} type="button" className={secondary} disabled={pending === 'apply'} onClick={() => setPreview(undefined)}>إلغاء</button>
          <button type="submit" disabled={pending === 'apply'}
            className={'min-h-11 rounded-lg px-3 text-sm font-bold text-white focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60 ' +
              (preview.action === 'revoke' ? 'bg-red-700 hover:bg-red-800' : 'bg-blue-600 hover:bg-blue-700')}>
            {pending === 'apply' ? 'جارٍ التنفيذ…' : copy.confirm}
          </button>
        </div>
      </form>}
    </Modal>
  </section>;
}
