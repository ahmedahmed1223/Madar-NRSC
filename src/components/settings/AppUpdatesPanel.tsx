import { useEffect, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { deviceVersionStatus, isNewerVersion, type AppUpdateStatus } from '../../shared/appUpdates';
import { apiFetch } from '../../services/http';
import { dataStore } from '../../services/dataStore';
import { confirmDialog } from '../../services/dialogs';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { navigateTo } from '../../services/uiEvents';
import { useUiStyle } from '../../hooks/useUiStyle';

const checkStatus = () => apiFetch<{ data: AppUpdateStatus }>('/api/v1/updates', { cache: 'no-store' });
const button = 'min-h-11 inline-flex items-center gap-2 px-3 rounded-lg border border-slate-300 bg-white text-sm font-bold text-slate-800 disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-blue-600';

export function AppUpdatesPanel({ canManage }: { canManage: boolean }) {
  const { isClassic } = useUiStyle();
  const localVersion = __APP_VERSION__;
  const [status, setStatus] = useState<AppUpdateStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (err) { setError(err instanceof Error ? err.message : 'تعذر فحص الإصدارات'); }
    finally { setBusy(false); }
  };

  const verifiedStatus = async () => {
    const { data } = await checkStatus();
    setStatus(data);
    return data;
  };

  const compatibility = status && deviceVersionStatus(localVersion, status.deployedVersion);
  const canReload = compatibility === 'older' || compatibility === 'ahead';
  const newer = status?.latest && isNewerVersion(status.latest.version, status.deployedVersion) ? status.latest : null;
  const requested = status?.requestedVersion;
  const tracking = status?.tracking;
  const backupAccess = canManage && RbacService.hasPermission(apiService.getCurrentUser(), 'system.database_manage') && RbacService.canOpenScreen(apiService.getCurrentUser(), 'database');

  useEffect(() => {
    if (!requested && tracking?.state !== 'accepted') return;
    const timer = window.setInterval(() => {
      void checkStatus().then(result => setStatus(result.data)).catch(() => {});
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [requested, tracking?.state]);

  const applyBrowser = () => run(async () => {
    const current = await verifiedStatus();
    if (current.broadcastActive) throw new Error('توجد جلسة بث نشطة. أعد التحقق بعد انتهائها.');
    const sync = await dataStore.verifySync();
    if (!sync?.current || sync.pending) throw new Error('انتظر تأكيد الإرسال واستلام آخر نسخة قبل إعادة تحميل الواجهة.');
    const checked = await verifiedStatus();
    if (checked.broadcastActive || dataStore.pendingCount()) throw new Error('تعذّر التحديث أثناء البث أو انتظار الإرسال.');
    const difference = deviceVersionStatus(localVersion, checked.deployedVersion);
    if (difference === 'older' || difference === 'ahead') window.location.reload();
  });

  const deploy = () => run(async () => {
    if (!newer || dataStore.pendingCount()) throw new Error('انتظر تأكيد المزامنة قبل طلب النشر.');
    const confirmed = await confirmDialog({
      title: `طلب نشر مدار v${newer.version}`,
      message: 'أكد انتهاء جلسات البث، بما فيها الجلسات المحلية غير المتصلة، وحفظ عمل الفريق قبل إعادة تشغيل الخادم.',
      confirmLabel: 'أؤكد انتهاء البث وأطلب النشر',
      cancelLabel: 'تراجع',
      danger: true,
    });
    if (!confirmed) return;
    if (dataStore.pendingCount()) throw new Error('ظهرت تعديلات قيد الإرسال. انتظر تأكيدها قبل النشر.');
    await apiFetch('/api/v1/updates/deploy', { method: 'POST', json: { version: newer.version, localAirEnded: true } });
    setStatus((current) => current ? { ...current, requestedVersion: newer.version } : current);
  });

  const btnCls = isClassic
    ? button
    : 'min-h-11 inline-flex items-center gap-2 px-3.5 rounded-xl border border-slate-200 bg-white text-sm font-bold text-slate-800 shadow-2xs hover:bg-slate-50 disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-blue-600';

  return (
    <section aria-label="تحديثات مدار" className={isClassic
      ? 'rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3'
      : 'rounded-2xl border border-slate-200/90 bg-white p-4 sm:p-5 shadow-2xs space-y-3'}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-bold text-slate-900">تحديثات مدار</h2>
          <p className="text-sm text-slate-600 mt-1">
            إصدار الواجهة{' '}
            <b dir="ltr" className={isClassic ? undefined : 'ms-1 inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-xs font-bold text-slate-900 tabular-nums'}>
              v{localVersion}
            </b>
            {status && (
              <>
                {' '}· إصدار الخادم{' '}
                <b dir="ltr" className={isClassic ? undefined : 'ms-1 inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-xs font-bold text-slate-900 tabular-nums'}>
                  v{status.deployedVersion}
                </b>
              </>
            )}
          </p>
        </div>
        <button type="button" className={btnCls} disabled={busy} onClick={() => void run(async () => { await verifiedStatus(); })}>
          <RefreshCw size={16} aria-hidden="true" /> {busy ? 'جارٍ التحقق…' : 'فحص الإصدارات'}
        </button>
      </div>
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      {status && <div role="status" className="text-sm text-slate-700">
        <p className={compatibility === 'matching' ? 'text-emerald-800' : 'font-semibold text-amber-900'}>
          {compatibility === 'matching' ? 'إصدار هذا الجهاز مطابق للخادم.'
            : compatibility === 'older' ? 'واجهة هذا الجهاز أقدم من الخادم. احفظ العمل وحدّث الواجهة بعد انتهاء البث.'
              : compatibility === 'ahead' ? 'واجهة هذا الجهاز أحدث من الخادم. راجع نقطة الرجوع وحمّل واجهة الخادم قبل مواصلة التحرير.'
                : 'تعذّرت مطابقة إصدار هذا الجهاز مع الخادم.'}
        </p>
        {backupAccess && <p className="my-2">قبل الرجوع، أوقف الكتابات وراجع السجلات المتغيّرة منذ نقطة الاستعادة في «تجربة الاستعادة». وثّق ما ستعيد إدخاله بعد التبديل، ثم افحص إصدار كل جهاز.</p>}
        {!status.latest ? 'تعذر الوصول إلى أحدث إصدار منشور.' : newer
          ? <>أحدث إصدار منشور <b dir="ltr">v{newer.version}</b>.</>
          : 'الخادم يشغّل أحدث إصدار منشور أو إصدارًا أحدث.'}
        {status.broadcastActive && <p className="mt-1">يتاح التحديث بعد انتهاء البث النشط.</p>}
        {tracking ? <p className="mt-1">طلب نشر <b dir="ltr">v{tracking.version}</b> · {new Date(tracking.requestedAt).toLocaleString(appLocale(), zoneOptions())} · {
          tracking.state === 'deployed' ? 'تأكد تشغيل الإصدار المطلوب أو إصدار أحدث على الخادم.'
            : tracking.state === 'accepted' ? 'استلم نظام النشر الطلب. في انتظار ظهور الإصدار على الخادم.'
              : 'لم يتأكد تشغيل الإصدار. راجع سجل مهمة النشر لدى منصة الاستضافة.'}</p>
          : requested && <p className="mt-1">استلم نظام النشر الطلب للإصدار <b dir="ltr">v{requested}</b>. افحص الإصدار مجددًا بعد اكتمال النشر.</p>}
        {newer && !status.deployment && <p className="mt-1">{canManage
          ? 'النشر من داخل مدار غير مهيأ على هذا الخادم. استخدم منصة الاستضافة لنشر الإصدار.'
          : 'اطلب من مدير النظام نشر الإصدار على الخادم، ثم افحص الإصدارات مرة أخرى.'}</p>}
      </div>}
      {canManage && status?.backupRequired && <div className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
        <p>يتطلب النشر نسخة كاملة تحقّق الخادم من تسليمها إلى الوجهة الخارجية خلال آخر 24 ساعة.</p>
        {backupAccess && <button type="button" className={btnCls} onClick={() => navigateTo.emit('/database')}>فتح النسخ والاستعادة</button>}
      </div>}
      <div className="flex flex-wrap items-center gap-2">
        {canReload && <button type="button" className={btnCls} disabled={busy || status?.broadcastActive} onClick={() => void applyBrowser()}>
          <Download size={16} aria-hidden="true" /> {compatibility === 'ahead' ? 'تحميل واجهة الخادم' : 'تحميل الواجهة الجديدة'}
        </button>}
        {canManage && newer && status?.deployment && <button type="button" className={btnCls} disabled={busy || status.broadcastActive || !!requested || status.backupRequired} onClick={() => void deploy()}>طلب نشر الإصدار على الخادم</button>}
        {newer && <a href={newer.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center px-2 text-sm font-bold text-blue-700 hover:underline">ملاحظات الإصدار على GitHub</a>}
      </div>
    </section>
  );
}
