import { LogOut, RefreshCw } from 'lucide-react';
import { SearchableSelect } from '../common/SearchableSelect';
import { useEffect, useId, useMemo, useState } from 'react';
import type { User } from '../../types';
import { authClient } from '../../services/authClient';
import { confirmDialog } from '../../services/dialogs';
import { apiFetch, ApiError } from '../../services/http';
import { RbacService } from '../../services/rbacService';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import type { AdminActiveSessionUser, AdminSessionAction, AdminSessions } from '../../shared/adminSessions';

const pageSize = 20;
const labels: Record<AdminSessionAction, string> = {
  LOGIN: 'تسجيل الدخول', LOGOUT: 'تسجيل الخروج', LOGIN_FAILED: 'دخول غير ناجح', SESSIONS_REVOKED: 'إنهاء الجلسات',
};
const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50';
const tabs = [['active', 'الحسابات المسجّلة الدخول'], ['history', 'سجل الجلسات']] as const;
type Panel = (typeof tabs)[number][0];

function number(value: number) {
  return value.toLocaleString(appLocale());
}

function Time({ value }: { value: string }) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return <span>—</span>;
  return <time dateTime={value} className="tabular-nums">{date.toLocaleString(appLocale(), {
    ...zoneOptions(), year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  })}</time>;
}

function Pagination({ offset, total, onChange }: { offset: number; total: number; onChange: (offset: number) => void }) {
  if (offset === 0 && total <= pageSize) return null;
  return <nav aria-label="صفحات النتائج" className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3">
    <p className="text-sm text-slate-600">{number(offset + 1)}–{number(Math.min(total, offset + pageSize))} من {number(total)}</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={button} disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - pageSize))}>الصفحة السابقة</button>
      <button type="button" className={button} disabled={offset + pageSize >= total} onClick={() => onChange(offset + pageSize)}>الصفحة التالية</button>
    </div>
  </nav>;
}

interface UserSessionsProps {
  currentUser: User;
  users: readonly User[];
  stations: readonly { id: string; name: string }[];
}

export function UserSessions({ currentUser, users, stations }: UserSessionsProps) {
  const [panel, setPanel] = useState<Panel>('active');
  const [userId, setUserId] = useState('');
  const [recent, setRecent] = useState(false);
  const [activeOffset, setActiveOffset] = useState(0);
  const [historyOffset, setHistoryOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ request: string; data?: AdminSessions; error?: string }>();
  const [confirmation, setConfirmation] = useState<string>();
  const [message, setMessage] = useState('');
  const [commandError, setCommandError] = useState('');
  const tabId = useId();
  const panelId = useId();
  const canRevoke = RbacService.hasPermission(currentUser, 'users.suspend_delete');

  const userOptions = useMemo(() => users.map(user => ({ id: user.id, name: user.fullName }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ar')), [users]);
  const stationNames = useMemo(() => new Map(stations.map(station => [station.id, station.name])), [stations]);
  const params = new URLSearchParams({
    activeLimit: String(pageSize), activeOffset: String(activeOffset),
    historyLimit: String(pageSize), historyOffset: String(historyOffset),
  });
  if (userId) params.set('userId', userId);
  if (recent) params.set('recent', '1');
  const url = '/api/v1/admin/sessions?' + params;
  const request = [currentUser.id, revision, url].join(':');
  const current = result?.request === request ? result : undefined;
  const data = current?.data;
  const loading = !current;

  useEffect(() => {
    const controller = new AbortController();
    apiFetch<{ data: AdminSessions }>(url, { cache: 'no-store', signal: controller.signal }).then(({ data: next }) => {
      if (controller.signal.aborted) return;
      setResult({ request, data: next });
      if (activeOffset && activeOffset >= next.active.total) {
        setActiveOffset(next.active.total ? Math.floor((next.active.total - 1) / pageSize) * pageSize : 0);
      }
      if (historyOffset && historyOffset >= next.history.total) {
        setHistoryOffset(next.history.total ? Math.floor((next.history.total - 1) / pageSize) * pageSize : 0);
      }
    }).catch(error => {
      if (controller.signal.aborted) return;
      const text = error instanceof ApiError && error.status === 403 ? 'لا تسمح صلاحياتك بعرض الجلسات.' : 'تعذّر قراءة الجلسات. أعد التحديث.';
      setResult({ request, error: text });
    });
    return () => controller.abort();
  }, [url, request, activeOffset, historyOffset]);

  function refresh() { setRevision(value => value + 1); }

  async function revoke(row: AdminActiveSessionUser) {
    if (confirmation || !row.canRevoke || !canRevoke || loading) return;
    setConfirmation(row.userId);
    setCommandError('');
    setMessage('');
    const self = row.userId === currentUser.id;
    try {
      if (!await confirmDialog({
        title: 'إنهاء الجلسات',
        message: self ? 'هل تريد تسجيل الخروج من أجهزتك الأخرى؟ تبقى جلسة هذا الجهاز مفتوحة.'
          : 'هل تريد تسجيل خروج ' + row.name + ' من كل أجهزته؟ يمكنه تسجيل الدخول مجددًا.',
        confirmLabel: 'إنهاء الجلسات', cancelLabel: 'تراجع', danger: !self,
      })) return;
      await authClient.revokeUserSessions(row.userId);
      setMessage(self ? 'أُنهيت جلساتك على الأجهزة الأخرى.' : 'أُنهيت جلسات ' + row.name + '.');
      refresh();
    } catch (error) {
      setCommandError(error instanceof ApiError && error.status === 403 ? 'صلاحياتك لا تسمح بإنهاء جلسات هذا الحساب.' : 'تعذّر إنهاء الجلسات. حدّث القائمة قبل إعادة المحاولة.');
      refresh();
    } finally { setConfirmation(undefined); }
  }

  const offsets = panel === 'active' ? { value: activeOffset, change: setActiveOffset } : { value: historyOffset, change: setHistoryOffset };
  return <section data-midone-admin-session className="min-w-0 space-y-4" aria-labelledby={panelId + '-heading'} dir="rtl">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 id={panelId + '-heading'} className="text-lg font-bold text-slate-900">جلسات المستخدمين</h2>
        {data && <p className="mt-1 text-sm text-slate-600">آخر تحديث <Time value={data.generatedAt} /></p>}
      </div>
      <button type="button" className={button} disabled={loading || !!confirmation} onClick={refresh}>
        <RefreshCw size={16} aria-hidden="true" />تحديث الجلسات
      </button>
    </header>

    {data && <dl data-midone-admin-summary className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {([
        ['نشطون الآن', data.activeNowCount],
        ['مسجّلون الدخول', data.signedInCount],
        ['أجهزة مسجّلة الدخول', data.deviceCount],
      ] as const).map(([label, value]) => <div key={label} className="min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2.5">
        <dt className="text-sm text-slate-600">{label}</dt><dd className="text-lg font-bold tabular-nums text-slate-900">{number(value)}</dd>
      </div>)}
    </dl>}

    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
      <div data-midone-admin-tabs role="tablist" aria-label="عرض الجلسات" className="flex flex-wrap gap-1 border-b border-slate-200">
        {tabs.map(([id, label], index) => <button key={id} id={tabId + id} type="button" role="tab"
          aria-selected={panel === id} aria-controls={panelId + id} tabIndex={panel === id ? 0 : -1}
          className={'-mb-px min-h-11 rounded-t-lg border-b-2 px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-blue-600 ' +
            (panel === id ? 'border-blue-600 text-blue-800' : 'border-transparent text-slate-700 hover:bg-slate-50')}
          onClick={() => setPanel(id)} onKeyDown={event => {
            const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1)
              : event.key === 'ArrowLeft' || event.key === 'ArrowRight' ? tabs[(index + 1) % tabs.length] : undefined;
            if (!next) return;
            event.preventDefault();
            setPanel(next[0]);
            document.getElementById(tabId + next[0])?.focus();
          }}>{label}</button>)}
      </div>

      <div role="tabpanel" id={panelId + panel} aria-labelledby={tabId + panel} className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <div className="grid w-full min-w-0 max-w-sm gap-1 text-sm font-semibold text-slate-800">
            <label htmlFor="sessions-user">المستخدم</label>
            <SearchableSelect id="sessions-user" label="المستخدم" className="w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
              options={[{ value: '', label: 'كل المستخدمين', fixed: true }, ...userOptions.map(o => ({ value: o.id, label: o.name }))]}
              value={userId} onChange={value => { setUserId(value); setActiveOffset(0); setHistoryOffset(0); }} />
          </div>
          {panel === 'active' && <label className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-slate-800">
            <input type="checkbox" checked={recent} onChange={event => { setRecent(event.target.checked); setActiveOffset(0); }} />
            النشطون الآن فقط
          </label>}
        </div>

        {panel === 'active' && data && <p className="text-sm text-slate-600">يُعدّ الحساب نشطًا إذا سجل نشاطًا خلال آخر {number(data.recentWithinMinutes)} دقائق.</p>}
        {message && <p role="status" className="text-sm text-emerald-800">{message}</p>}
        {commandError && <p role="alert" className="text-sm text-rose-800">{commandError}</p>}
        {loading && <p role="status" className="text-sm text-slate-600">جارٍ تحميل الجلسات…</p>}
        {current?.error && <p role="alert" className="text-sm text-rose-800">{current.error}</p>}

        {panel === 'active' && data && (data.active.items.length === 0
          ? <p className="border-t border-slate-200 py-3 text-sm text-slate-600">لا توجد حسابات مسجّلة الدخول مطابقة.</p>
          : <ul aria-label="الحسابات المسجّلة الدخول" className="divide-y divide-slate-200 border-y border-slate-200">
            {data.active.items.map(row => <li key={row.userId} className="grid min-w-0 gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(12rem,1fr)_auto] sm:items-center">
              <div className="min-w-0">
                <p className="break-words font-semibold text-slate-900">{row.name}{row.userId === currentUser.id && ' (أنت)'}</p>
                {row.stationId && stationNames.get(row.stationId) && <p className="break-words text-xs text-slate-600">{stationNames.get(row.stationId)}</p>}
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-700">
                <span className={'rounded-lg px-2 py-1 text-xs font-semibold ' + (row.activeNow ? 'bg-emerald-50 text-emerald-900' : 'bg-slate-100 text-slate-700')}>
                  {row.activeNow ? 'نشط الآن' : 'مسجّل الدخول'}
                </span>
                <span>الأجهزة {number(row.devices)}</span>
                <span>آخر نشاط <Time value={row.lastSeenAt} /></span>
              </div>
              {row.canRevoke && canRevoke && (row.userId !== currentUser.id || row.devices > 1) && <button type="button" className={button + ' justify-self-start'} disabled={!!confirmation}
                aria-label={row.userId === currentUser.id ? 'إنهاء جلساتي الأخرى' : 'إنهاء جلسات ' + row.name}
                onClick={() => void revoke(row)}>
                <LogOut size={16} aria-hidden="true" />
                {row.userId === currentUser.id ? 'إنهاء جلساتي الأخرى' : 'إنهاء الجلسات'}
              </button>}
            </li>)}
          </ul>)}

        {panel === 'history' && data && (data.history.items.length === 0
          ? <p className="border-t border-slate-200 py-3 text-sm text-slate-600">لا توجد أحداث جلسات مطابقة في السجل.</p>
          : <ul aria-label="أحداث الجلسات" className="divide-y divide-slate-200 border-y border-slate-200">
            {data.history.items.map(row => <li key={row.id} className="grid min-w-0 gap-1 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-center">
              <div className="min-w-0">
                <p className="break-words font-semibold text-slate-900">{row.name}</p>
                {row.stationId && stationNames.get(row.stationId) && <p className="break-words text-xs text-slate-600">{stationNames.get(row.stationId)}</p>}
              </div>
              <div className="min-w-0 break-words text-sm text-slate-700">
                <p className={row.action === 'LOGIN_FAILED' ? 'font-semibold text-rose-800' : 'font-semibold'}>{labels[row.action]}</p>
                {row.action === 'SESSIONS_REVOKED' && row.actorName && <p className="text-xs text-slate-600">بواسطة {row.actorName}</p>}
              </div>
              <p className="text-sm text-slate-600"><Time value={row.at} /></p>
            </li>)}
          </ul>)}
        {data && <Pagination offset={offsets.value} total={data[panel].total} onChange={offsets.change} />}
      </div>
    </div>
  </section>;
}
