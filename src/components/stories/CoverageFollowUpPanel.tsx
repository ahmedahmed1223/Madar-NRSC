import { Bell, BellOff } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { dataStore } from '../../services/dataStore';
import { ApiError, apiFetch } from '../../services/http';
import { COVERAGE_FOLLOW_UP_DAYS, type CoverageFollowUp, type CoverageFollowUpChange } from '../../shared/coverageFollowUp';
import { appLocale, zoneOptions } from '../../shared/dateFormat';

const relevant = new Set(['news', 'stories', 'wires', 'sources', 'notifications', 'settings', 'users', 'roles']);
const subscribe = (listener: () => void) => dataStore.subscribe(listener);
const durations = { 1: 'يوم واحد', 3: 'ثلاثة أيام', 7: 'سبعة أيام' } as const;
const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-3 font-semibold focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50';
const secondary = button + ' border border-slate-300 bg-white hover:bg-slate-50';
const link = 'inline-flex min-h-11 items-center font-semibold text-blue-700 hover:underline wrap-anywhere';
type Props = { storyId: string; userId: string; zone?: string };

export function CoverageFollowUpPanel(props: Props) {
  const entry = useSyncExternalStore(subscribe, () => dataStore.workspaceEntryScope(props.userId), () => null);
  return entry ? <FollowUp key={JSON.stringify([entry, props.storyId])} {...props} entry={entry} />
    : <p className="text-xs text-slate-600">اتصل بمدار لإدارة متابعة التغطية.</p>;
}

function FollowUp({ storyId, userId, zone, entry }: Props & { entry: string }) {
  const [value, setValue] = useState<CoverageFollowUp | null>(null);
  const [days, setDays] = useState<(typeof COVERAGE_FOLLOW_UP_DAYS)[number]>(3);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ text: string; status?: CoverageFollowUp['status'] }>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const mutation = useRef<AbortController | null>(null);
  const visibilityVersion = useRef(0);
  const path = '/api/v1/stories/' + encodeURIComponent(storyId) + '/follow-up';
  const currentScope = () => dataStore.workspaceEntryScope(userId) === entry;
  const validReply = (reply: CoverageFollowUp) => currentScope() && reply.storyId === storyId &&
    reply.scope.userId === userId && reply.scope.dbId === dataStore.workspaceDatabase(userId);

  useEffect(() => {
    const dispose = dataStore.subscribe(event => {
      if (event.type === 'data-changed' && event.collections.some(collection => relevant.has(collection))) {
        visibilityVersion.current += 1;
        setValue(null);
        setRefresh(tick => tick + 1);
      }
    });
    return () => { dispose(); mutation.current?.abort(); };
  }, []);

  useEffect(() => {
    if (saving) return;
    const controller = new AbortController();
    const accessVersion = visibilityVersion.current;
    apiFetch<{ data: CoverageFollowUp }>(path, { signal: controller.signal }).then(({ data }) => {
      if (!controller.signal.aborted && visibilityVersion.current === accessVersion && validReply(data)) {
        setValue(data);
        setError('');
      }
    }).catch(failure => {
      if (!controller.signal.aborted && visibilityVersion.current === accessVersion && currentScope()) {
        setValue(null);
        setError(failure instanceof ApiError ? failure.message : 'تعذّر تحديث حالة المتابعة.');
      }
    });
    return () => controller.abort();
  }, [entry, path, refresh, saving]);

  const active = value?.status === 'active';
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setRefresh(tick => tick + 1), 60_000);
    return () => window.clearInterval(timer);
  }, [active]);

  async function change(input: CoverageFollowUpChange) {
    if (!value || mutation.current || !currentScope()) return;
    const controller = new AbortController();
    mutation.current = controller;
    const accessVersion = visibilityVersion.current;
    setSaving(true);
    setError('');
    setNotice(undefined);
    try {
      const { data } = await apiFetch<{ data: CoverageFollowUp }>(path, {
        method: 'POST', signal: controller.signal, json: { ...input, scope: value.scope, revision: value.revision },
      });
      if (validReply(data) && !controller.signal.aborted) {
        if (visibilityVersion.current === accessVersion) setValue(data);
        setNotice(input.action === 'cancel' ? { text: 'أُلغي الاشتراك.', status: 'idle' }
          : { text: 'حُفظ الاشتراك.', status: 'active' });
      }
    } catch (failure) {
      if (currentScope() && !controller.signal.aborted) {
        setValue(null);
        setNotice({ text: failure instanceof ApiError && failure.status < 500
          ? failure.message : 'تعذّر تأكيد الطلب. تُحدّث حالة الاشتراك من الخادم.' });
      }
    } finally {
      mutation.current = null;
      if (currentScope() && !controller.signal.aborted) setSaving(false);
    }
  }

  const dateTime = (iso: string) => new Date(iso).toLocaleString(appLocale(), {
    ...zoneOptions(), ...(zone ? { timeZone: zone } : {}), dateStyle: 'short', timeStyle: 'short',
  });

  return <div className="space-y-3 text-sm text-slate-700">
    {notice && (!notice.status || notice.status === value?.status) && <p role="status">{notice.text}</p>}
    {error && <div className="space-y-2">
      <p role="alert" className="text-rose-700">{error}</p>
      <button type="button" className={secondary} onClick={() => { setError(''); setRefresh(tick => tick + 1); }}>إعادة فحص الحالة</button>
    </div>}
    {!value && !error && <p role="status">جارٍ استرجاع حالة المتابعة…</p>}
    {value?.status === 'unavailable' && <p>اربط هذه التغطية بمحطة متاحة لتفعيل المتابعة.</p>}
    {value?.station && <>
      <p className="font-semibold text-slate-800 wrap-anywhere">النطاق · هذه التغطية في محطة {value.station}</p>
      <p>يصلك تنبيه واحد داخل مدار عند تسجيل خبر معتمد في التغطية وله مادة مصدر يمكنك فتحها.</p>
      {value.startedAt && value.expiresAt && <dl className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
        <div><dt className="font-semibold">بدأت المتابعة</dt><dd><time dateTime={value.startedAt}>{dateTime(value.startedAt)}</time></dd></div>
        <div><dt className="font-semibold">نهاية المهلة</dt><dd><time dateTime={value.expiresAt}>{dateTime(value.expiresAt)}</time></dd></div>
      </dl>}
      {value.status === 'matched' && <div className="space-y-2 border-t border-slate-200 pt-3">
        <p role="status" className="font-semibold text-slate-800">أُرسل تنبيه المتابعة.</p>
        {value.evidence ? <div>
          <p><time dateTime={value.evidence.matchedAt}>{dateTime(value.evidence.matchedAt)}</time></p>
          <a className={link} href={'/news/' + encodeURIComponent(value.evidence.articleId)}>{value.evidence.articleTitle}</a>
          <p className="wrap-anywhere">{value.evidence.source}</p>
          <a className={link} href={'/wires/' + encodeURIComponent(value.evidence.wireId)}>{value.evidence.title}</a>
        </div> : <p>دليل هذا التحديث غير متاح حاليًا في نطاقك.</p>}
      </div>}
      {value.status === 'expired' && <p>انتهت المهلة دون رصد اعتماد يستوفي شروط المتابعة. راجع المصادر المرتبطة لتحديد ما يحتاج استكمالًا.</p>}
      {value.status === 'active' ? <>
        <p role="status" className="font-semibold text-blue-700">المتابعة نشطة</p>
        <button type="button" className={secondary} disabled={saving} onClick={() => void change({ action: 'cancel' })}>
          <BellOff aria-hidden="true" className="size-4 shrink-0" />إلغاء الاشتراك
        </button>
      </> : <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 font-semibold">مدة المتابعة
          <select className="min-h-11 rounded-lg border border-slate-300 bg-white px-2 font-normal focus-visible:outline-2 focus-visible:outline-blue-600"
            value={days} disabled={saving} onChange={event => {
              const selected = COVERAGE_FOLLOW_UP_DAYS.find(day => String(day) === event.target.value);
              if (selected) setDays(selected);
            }}>
            {COVERAGE_FOLLOW_UP_DAYS.map(day => <option key={day} value={day}>{durations[day]}</option>)}
          </select>
        </label>
        <button type="button" className={button + ' bg-blue-600 text-white hover:bg-blue-700'} disabled={saving}
          onClick={() => void change({ action: 'subscribe', days })}>
          <Bell aria-hidden="true" className="size-4 shrink-0" />{value.status === 'idle' ? 'اشترك في المتابعة' : 'ابدأ متابعة جديدة'}
        </button>
      </div>}
    </>}
  </div>;
}
