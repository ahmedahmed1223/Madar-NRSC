import { EditLockManager } from './EditLockManager';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AR, countLabel } from '../../shared/arabicPlural';
import { AlertTriangle, CheckCircle2, LogOut, RefreshCw } from 'lucide-react';
import { apiFetch, withRequestDeadline } from '../../services/http';
import { apiService } from '../../services/api';
import { navigateTo } from '../../services/uiEvents';
import { RbacService } from '../../services/rbacService';
import { confirmDialog } from '../../services/dialogs';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { bytesLabel, supportSummary, type AdminOverview, type StorageFolderMeasurement } from '../../shared/adminOverview';
import { PRIMARY_STORAGE_NAMES } from '../../shared/storage';

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString(appLocale(), { ...zoneOptions(), day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
const TH = 'p-3 font-bold text-right whitespace-nowrap';
const OPERATION = { feed: 'جلب المصدر', read: 'تصفح', write: 'حفظ ملف', iptv: 'تشغيل IPTV' };

/** Short description of a browser from its user-agent string. */
function deviceLabel(agent?: string) {
  if (!agent) return 'جهاز غير معروف';
  const system = /Android/i.test(agent) ? 'أندرويد' : /iPhone|iPad/i.test(agent) ? 'آيفون/آيباد' : /Windows/i.test(agent) ? 'ويندوز' : /Mac OS/i.test(agent) ? 'ماك' : /Linux/i.test(agent) ? 'لينكس' : 'نظام آخر';
  const browser = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : 'متصفح';
  return `${browser} — ${system}`;
}

const Stat = ({ label, value, tone = '' }: { label: string; value: React.ReactNode; tone?: string }) => (
  <div className="bg-white border border-slate-200 rounded-2xl p-3">
    <dt className="text-xs text-slate-600">{label}</dt>
    <dd className={`text-lg font-bold tabular-nums ${tone || 'text-slate-900'}`}>{value}</dd>
  </div>
);

const measurementLabel = (part?: StorageFolderMeasurement) => !part ? 'غير متاحة' :
  (part.complete ? '' : 'على الأقل ') + bytesLabel(part.allocatedBytes ?? part.apparentBytes);
const BACKUP_STATE = { disabled: 'الجدولة متوقفة', failed: 'فشلت المحاولة الأخيرة', overdue: 'لا تسليم حديث', delivered: 'تسليم مسجّل' };
/** The administrator's day-to-day view of the system: who is signed in, storage, people, content and background jobs. */
export function SystemMonitor() {
  const [data, setData] = useState<AdminOverview | null>(null);
  const [error, setError] = useState('');
  const [refreshError, setRefreshError] = useState('');
  const lastReceivedAt = useRef(0);
  const pending = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const me = apiService.getCurrentUser();
  const canRevoke = RbacService.hasPermission(me, 'users.suspend_delete');

  const load = useCallback(async () => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    try {
      const result = await withRequestDeadline(12_000, signal => apiFetch<{ data: AdminOverview }>('/api/v1/admin/overview', { signal }), controller.signal);
      if (pending.current !== controller) return;
      lastReceivedAt.current = Date.now();
      setData(result.data);
      setRefreshError('');
    } catch (err) {
      if (pending.current === controller) setRefreshError(err instanceof Error ? err.message : 'تعذر قراءة حالة النظام');
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setLoading(false);
      }
    }
  }, []);
  useEffect(() => {
    const refresh = () => { if (!document.hidden) void load(); };
    void load();
    const timer = window.setInterval(refresh, 30000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      const controller = pending.current;
      pending.current = null;
      controller?.abort();
    };
  }, [load]);
  const revoke = async (userId: string, name: string) => {
    const self = userId === me.id;
    if (!(await confirmDialog({ title: 'إنهاء الجلسات', message: self ? 'تسجيل خروجك من أجهزتك الأخرى؟ يبقى هذا الجهاز.' : `تسجيل خروج ${name} من كل أجهزته؟ يدخل مجدداً بكلمة مروره.`, confirmLabel: 'إنهاء الجلسات', cancelLabel: 'تراجع', danger: !self }))) return;
    try {
      setError('');
      await apiFetch('/api/v1/admin/sessions/revoke', { method: 'POST', json: { userId } });
      setMessage(self ? 'أُنهيت جلساتك على الأجهزة الأخرى' : `أُنهيت جلسات ${name}`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنهاء الجلسات');
    }
  };

  const stale = !!data && (!!refreshError || Date.now() - lastReceivedAt.current > 90_000);
  const local = data?.storage.local;
  const incomplete = !local || local.status !== 'complete' || !data?.storage.disk
    || data?.jobs.some(job => job.ok === undefined)
    || data?.integrations?.some(row => !row.lastFailureAt && !row.lastSuccessAt);
  return (
    <section className="py-4 space-y-6" aria-label="مراقبة النظام">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">مراقبة النظام</h2>
          <p className="text-sm text-slate-600">{data ? `آخر قراءة: ${when(data.generatedAt)}` : 'ما يتابعه مدير النظام يومياً في مكان واحد.'}</p>
        </div>
        <button type="button" onClick={load} disabled={loading} className="min-h-11 px-4 rounded-xl border border-slate-200 bg-white text-sm font-bold text-slate-700 inline-flex items-center gap-2 disabled:opacity-50">
          <RefreshCw className="w-4 h-4" />
          {loading ? 'جارٍ التحديث…' : 'تحديث'}
        </button>
      </div>

      {refreshError && <p role="alert" className="p-3 rounded-xl border border-rose-200 bg-rose-50 text-sm font-bold text-rose-700">{refreshError}</p>}
      {error && <p role="alert" className="p-3 rounded-xl border border-rose-200 bg-rose-50 text-sm font-bold text-rose-700">{error}</p>}
      {stale && <p role="status" className="p-3 rounded-xl border border-amber-200 bg-amber-50 text-sm text-amber-900">
        آخر قراءة غير مؤكدة · {when(data?.generatedAt)}. تُعرض البيانات السابقة فقط؛ أعد التحديث.
      </p>}
      {message && <p role="status" className="p-3 rounded-xl border border-emerald-200 bg-emerald-50 text-sm font-bold text-emerald-800">{message}</p>}
      {!data && !refreshError && <p role="status" className="text-sm text-slate-600">جارٍ قراءة الحالة…</p>}

      {data && (
        <>
          {data.alerts.length === 0 && !stale && !incomplete ? (
            <p role="status" className="flex items-center gap-2 p-3 rounded-xl border border-emerald-200 bg-emerald-50 text-sm font-bold text-emerald-800">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              لا شيء يحتاج تدخلاً الآن.
            </p>
          ) : data.alerts.length ? (
            <ul className="space-y-2" aria-label="ما يحتاج تدخلاً">
              {data.alerts.map((alert) => (
                <li key={alert.text} className={`flex items-start gap-2 p-3 rounded-xl border text-sm font-bold ${alert.level === 'error' ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="min-w-0 [overflow-wrap:anywhere]">{alert.level === 'error' ? 'خطأ: ' : 'تنبيه: '}{alert.text}
                    {alert.impact && <p className="mt-1 font-normal">{alert.impact}</p>}
                    <p className="mt-1 font-normal">{alert.remedy || 'راجع إعدادات الخدمة وأعد الفحص.'}</p>
                    <p className="mt-1 text-xs">{alert.owner || 'مدير النظام'} · {alert.since ? 'منذ ' + when(alert.since) : 'رُصد عند الفحص ' + when(data.generatedAt)}</p>
                    {alert.lastSuccessAt && <p>آخر نجاح · {when(alert.lastSuccessAt)}</p>}
                  </div>
                </li>
              ))}
            </ul>
          ) : !stale ? <p role="status" className="text-sm text-slate-600">لا تنبيهات مسجّلة؛ بعض المؤشرات لم تُفحص أو لم تكتمل قراءتها.</p> : null}
          {data.taskSearch && <p className="text-sm text-slate-700">البحث المفهرس مؤجل في 10.9 · النسبة المضبوطة {data.taskSearch.configuredPercent}% · الفعلية {data.taskSearch.effectivePercent}%</p>}
          <section aria-label="التخزين" className="space-y-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900">التخزين</h3>
              <p className="text-xs text-slate-600">{local?.measuredAt ? 'قياس الملفات: ' + when(local.measuredAt) : 'يُحسب حجم الملفات في الخلفية'}</p>
            </div>
            {data.storage.policy && <p className="text-sm text-slate-700">وجهة الوسائط الأساسية: {PRIMARY_STORAGE_NAMES[data.storage.policy.primaryMedia]} · الاحتفاظ المحلي: {data.storage.policy.keepLocalCopy ? 'مفعّل' : 'متوقف'}</p>}
            <dl className="grid grid-cols-2 lg:grid-cols-4 gap-2">
              <Stat label="حجم الوسائط المسجّل" value={bytesLabel(data.storage.uploads.bytes)} />
              <Stat label="ملفات محلية قِيست" value={measurementLabel(local?.uploads)} />
              <Stat label="وسائط لها دليل تخزين خارجي" value={data.storage.inventory ? bytesLabel(data.storage.inventory.recordedRemote.bytes) : 'غير متاحة'} />
              <Stat label="قاعدة البيانات" value={bytesLabel(data.storage.databaseBytes)} />
              <Stat label="نسخ في مجلد مدار" value={measurementLabel(local?.backups)} />
              <Stat label="مجلدات مؤقتة معروفة" value={measurementLabel(local?.temporary)} />
              <Stat label="مساحة حرة على قرص البيانات المشترك" value={data.storage.disk ? bytesLabel(data.storage.disk.freeBytes) + ' من ' + bytesLabel(data.storage.disk.totalBytes) : 'غير متاحة'} tone={data.storage.disk && data.storage.disk.freeBytes < 2 * 1024 ** 3 ? 'text-rose-700' : ''} />
              <Stat label="نسخ احتياطي مجدول" value={data.storage.backup ? BACKUP_STATE[data.storage.backup.status] : 'غير متاح'} />
            </dl>
            {data.storage.backup && <p className="text-xs text-slate-600">وجهة النسخ: {data.storage.backup.target === 'none' ? 'غير محددة' : PRIMARY_STORAGE_NAMES[data.storage.backup.target]} · آخر تسليم مسجّل: {when(data.storage.backup.lastDeliveryAt)}. لا يثبت ذلك قابلية الاستعادة.</p>}
            {local?.status !== 'complete' && <p className="text-xs text-amber-900">{local?.status === 'partial' ? 'القياس جزئي بسبب حدود الفحص أو تعذر قراءة بعض الملفات.' : local?.status === 'stale' ? 'القيم تخص قياسًا سابقًا؛ يجري التحقق من تحديثها.' : 'الحجم المحلي غير مؤكد حتى اكتمال القياس.'}</p>}
            <p className="text-xs text-slate-600">الجرد المسجّل لا يقيس القرص أو يفحص الموفّر. القياس يستثني النسخ الخارجية والحاويات، ويستخدم الحجم الظاهر إن تعذر قياس الكتل.</p>
            <details className="rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700">
              <summary className="cursor-pointer py-3 font-bold">تفاصيل الجرد · {when(data.storage.inventoryMeasuredAt)}</summary>
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 pb-3">
                <div><dt>وسائط مسجّلة ({data.storage.uploads.files})</dt><dd>{bytesLabel(data.storage.uploads.bytes)}</dd></div>
                {data.storage.inventory && <>
                  <div><dt>متوقعة محليًا ({data.storage.inventory.expectedLocal.files})</dt><dd>{bytesLabel(data.storage.inventory.expectedLocal.bytes)}</dd></div>
                  <div><dt>مؤشر الإخلاء المحلي ({data.storage.inventory.evicted.files})</dt><dd>{bytesLabel(data.storage.inventory.evicted.bytes)}</dd></div>
                  <div><dt>نسخ خارجية مسجّلة ({data.storage.inventory.recordedCopies.files})</dt><dd>{bytesLabel(data.storage.inventory.recordedCopies.bytes)}</dd></div>
                  <div><dt>مراجع وجهات مُدارة ({data.storage.inventory.managedReferences.files})</dt><dd>{bytesLabel(data.storage.inventory.managedReferences.bytes)}</dd></div>
                </>}
                <div><dt>ملفات متوقعة غير موجودة محليًا</dt><dd>{local?.missing ? (local.missing.exact ? '' : 'عينة: ') + local.missing.files + ' · ' + bytesLabel(local.missing.bytes) : 'غير مؤكد'}</dd></div>
                {local?.missing && local.missing.mismatched > 0 && <div><dt>حجم محلي مختلف عن السجل</dt><dd>{local.missing.mismatched}</dd></div>}
                <div><dt>ملفات غير مرتبطة {data.storage.unused.sampled ? '(عينة)' : ''} ({data.storage.unused.files})</dt><dd>{bytesLabel(data.storage.unused.bytes)} (مسجّل)</dd></div>
              </dl>
              <p className="pb-3 text-xs text-slate-600">الفئات قد تتداخل؛ لا تجمع أحجامها. لا حذف أو تغيير للتخزين.</p>
            </details>
          </section>

          {!!data.integrations?.length && <section aria-label="صحة التكاملات" className="min-w-0 space-y-2">
            <h3 className="font-bold text-slate-900">صحة التكاملات</h3>
            <p className="text-xs text-slate-600">آخر عمليات فعلية دون طلبات فحص خارجية. حالة IPTV من مشغّل مسؤول المحطة عند فتح البث. تُحدّث اللوحة كل ٣٠ ثانية.</p>
            <div className="max-h-80 overflow-auto rounded-xl border border-slate-200 bg-white">
              <table className="w-full text-right text-sm">
                <thead className="sticky top-0 bg-slate-100 text-slate-800"><tr>
                  {['المصدر أو الوجهة', 'العملية', 'الإخفاقات المتتالية', 'آخر نجاح', 'آخر خطأ'].map(label => <th scope="col" key={label} className={TH}>{label}</th>)}
                </tr></thead>
                <tbody className="divide-y divide-slate-200">{data.integrations.map((row, index) => (
                  <tr key={row.kind + index} className="text-slate-800">
                    <th scope="row" className="p-3 text-start"><bdi>{row.label}</bdi></th>
                    <td className="whitespace-nowrap p-3">{OPERATION[row.kind]}</td>
                    <td className={'whitespace-nowrap p-3 font-semibold ' + (row.failures ? 'text-rose-700' : 'text-slate-700')}>
                      {!row.lastFailureAt && !row.lastSuccessAt ? 'لم يُفحص' : row.failures > 1 ? 'تعطّل متكرر (' + row.failures + ')' : row.failures}
                    </td>
                    <td className="whitespace-nowrap p-3">{when(row.lastSuccessAt)}</td>
                    <td className="whitespace-nowrap p-3">{when(row.lastFailureAt)} {row.lastFailureCode && <bdi dir="ltr">HTTP {row.lastFailureCode}</bdi>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </section>}

          <div className="space-y-2">
            <h3 className="text-sm font-bold text-slate-900">الحسابات</h3>
            <dl className="grid grid-cols-2 lg:grid-cols-5 gap-2">
              <Stat label="حسابات فعالة" value={data.people.active} />
              <Stat label="موقوفة" value={data.people.suspended} />
              <Stat label="بلا محطة" value={data.people.withoutStation} />
              <Stat label="مقفلة بعد محاولات خاطئة" value={data.people.locked} tone={data.people.locked ? 'text-amber-700' : ''} />
              <Stat label="بانتظار تغيير كلمة المرور" value={data.people.mustChangePassword} tone={data.people.mustChangePassword ? 'text-amber-700' : ''} />
            </dl>
            {data.people.privilegedWithout2fa.length > 0 && (
              <p className="text-sm text-slate-700">أصحاب صلاحيات الإدارة أو اعتماد الأخبار أو نشرها بلا تحقق بخطوتين: {data.people.privilegedWithout2fa.map((u) => u.name).join('، ')}.</p>
            )}
            {!!data.people.pendingPasswordUsers?.length && (
              <details className="text-sm text-slate-700">
                <summary className="cursor-pointer py-2 font-bold">حسابات بانتظار تغيير كلمة المرور ({data.people.pendingPasswordUsers.length})</summary>
                <ul className="grid max-h-48 gap-1 overflow-auto sm:grid-cols-2">
                  {data.people.pendingPasswordUsers.map(user => <li key={user.id}>{user.name}</li>)}
                </ul>
              </details>
            )}
          </div>

          <div className="space-y-2">
            <h3 className="text-sm font-bold text-slate-900">المحتوى</h3>
            <dl className="grid grid-cols-2 lg:grid-cols-4 gap-2">
              <Stat label="المحطات" value={data.content.stations} />
              <Stat label="تكليفات جارية" value={data.content.openCards} />
              <Stat label="بطاقات متعطلة / متأخرة" value={`${data.content.blockedCards} / ${data.content.lateCards}`} tone={data.content.blockedCards ? 'text-rose-700' : ''} />
              <Stat label="تنبيهات لم تُقرأ" value={data.content.notificationsWaiting} />
              <Stat label="الرسائل المحفوظة" value={data.content.messages} />
              <Stat label="أقدم رسالة" value={when(data.content.oldestMessageAt)} />
              <Stat label="مجموعات المحادثة" value={data.content.groups} />
            </dl>
            <p className="text-xs text-slate-500">مدة الاحتفاظ بالرسائل والسجلات يحددها LOG_RETENTION_DAYS في إعدادات الخادم.</p>
          </div>

          <div className="space-y-2">
            <h3 className="text-sm font-bold text-slate-900">المهام الدورية</h3>
            {data.jobs.length === 0 ? (
              <p className="text-sm text-slate-600">لم تُسجَّل مهام دورية في هذا التشغيل.</p>
            ) : (
              <div role="region" tabIndex={0} aria-label="جدول المهام الدورية (يمكن تمريره أفقياً)" className="bg-white border border-slate-200 rounded-2xl overflow-x-auto">
                <table className="w-full min-w-[40rem] text-sm">
                  <thead>
                    <tr className="text-slate-600 border-b border-slate-200">
                      {['المهمة', 'كل', 'آخر تشغيل', 'آخر نجاح', 'النتيجة'].map((h) => (
                        <th key={h} scope="col" className={TH}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.jobs.map((job) => (
                      <tr key={job.name} className="border-b border-slate-100 last:border-0">
                        <th scope="row" className="p-3 text-right font-bold text-slate-900">{job.name}
                          {job.incident?.resolvedAt && <p className="text-xs text-emerald-800">تعافت بعد تنبيه {when(job.incident.since)} · أُغلق {when(job.incident.resolvedAt)}</p>}
                        </th>
                        <td className="p-3 tabular-nums whitespace-nowrap">{job.everyMinutes === undefined ? '—' : job.everyMinutes >= 60 ? countLabel(Math.round(job.everyMinutes / 60), AR.hour) : job.everyMinutes >= 1 ? countLabel(Math.round(job.everyMinutes), AR.minute) : countLabel(Math.round(job.everyMinutes * 60), { one: 'ثانية واحدة', two: 'ثانيتان', few: 'ثوانٍ', many: 'ثانية' })}</td>
                        <td className="p-3 whitespace-nowrap">{when(job.lastRunAt)}</td>
                        <td className="p-3 whitespace-nowrap">{when(job.lastSuccessAt)}</td>
                        <td className="p-3 font-bold">{job.incident && !job.incident.resolvedAt
                          ? <span className="text-rose-700">{job.error || 'متأخرة'}</span>
                          : job.ok === false ? job.error : job.ok ? 'نجاح الدورة المسجّل' : 'لم تُسجَّل نتيجة بعد'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900">الجلسات النشطة</h3>
              {RbacService.canViewUserSessions(me) && <button type="button" onClick={() => navigateTo.emit('/users/sessions')}
                className="min-h-11 px-3 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-blue-700 hover:bg-blue-50">
                فتح الجلسات والسجل
              </button>}
            </div>
            <p className="text-sm text-slate-600">{data.sessions.users} مسجّلون على {data.sessions.devices} جهازاً؛ {data.sessions.activeNow} نشطون في آخر خمس دقائق.</p>
            <div role="region" tabIndex={0} aria-label="جدول الجلسات النشطة (يمكن تمريره أفقياً)" className="bg-white border border-slate-200 rounded-2xl overflow-x-auto">
              <table className="w-full min-w-[40rem] text-sm">
                <thead>
                  <tr className="text-slate-600 border-b border-slate-200">
                    {['المستخدم', 'الأجهزة', 'آخر نشاط', 'آخر جهاز', 'العنوان', ''].map((h, i) => (
                      <th key={i} scope="col" className={TH}>{h || <span className="sr-only">إجراء</span>}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.sessions.list.map((s) => (
                    <tr key={s.userId} className="border-b border-slate-100 last:border-0">
                      <th scope="row" className="p-3 text-right font-bold text-slate-900">{s.name}{s.userId === me.id ? ' (أنت)' : ''}</th>
                      <td className="p-3 tabular-nums">{s.devices}</td>
                      <td className="p-3 whitespace-nowrap">{when(s.lastSeenAt)}</td>
                      <td className="p-3 whitespace-nowrap">{deviceLabel(s.agent)}</td>
                      <td className="p-3 tabular-nums" dir="ltr">{s.ip || '—'}</td>
                      <td className="p-3">
                        {canRevoke && (s.userId !== me.id || s.devices > 1) && (
                          <button type="button" onClick={() => revoke(s.userId, s.name)} className="min-h-11 sm:min-h-9 px-3 rounded-lg border border-slate-300 text-slate-700 hover:border-rose-200 hover:text-rose-700 hover:bg-rose-50 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap">
                            <LogOut className="w-3.5 h-3.5" />
                            {s.userId === me.id ? 'إنهاء جلساتي الأخرى' : 'إنهاء الجلسات'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
      {data && <details><summary className="cursor-pointer py-3 font-bold">ملخص دعم منقّح دون بيانات الجلسات</summary>
        <textarea dir="ltr" readOnly aria-label="ملخص الدعم" className="w-full rounded-lg border p-3 text-xs" rows={7} value={supportSummary(data)} />
      </details>}
      <EditLockManager />

    </section>
  );
}
