import { apiFetch } from '../../services/http';
import { notify } from '../../services/notify';
import { PrimaryStorageSettings, type BackupPrimaryReadiness } from './PrimaryStorageSettings';
import { useEffect, useRef, useState } from 'react';
import { DropboxAuthorization, DropboxEnvironmentKeys } from './DropboxAuthorization';
import { CheckCircle2, Cloud, Copy, ExternalLink, FolderTree, KeyRound, RefreshCw, Save, Server, TriangleAlert } from 'lucide-react';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { confirmDialog } from '../../services/dialogs';
import { storageClient } from '../../services/storageClient';
import { StoragePurposeTable } from './StoragePurposeTable';
import { writeBrowserHistory } from '../../services/browserHistory';
import { SINGLETON_ID } from '../../shared/collections';
import { storageOf, validateStorage, type DropboxCheck, type DropboxCheckStatus, type DropboxVerification, type PrimaryBackupsTarget, type PrimaryStorageTarget, type ResolvedStorageSettings, type StorageStatus } from '../../shared/storage';
import { copyTextToClipboard } from '../../services/clipboard';
import { PasswordVisibilityButton } from '../auth/PasswordFields';
import { AqTasksSettings } from './AqTasksSettings';
import { MediaArchiveStatus } from './MediaArchiveStatus';
import { StorageDestinationSettings } from './StorageDestinationSettings';
import { MediaDestinations } from '../media/MediaDestinations';
import { RbacService } from '../../services/rbacService';
import { ContributorDropLinkSettings } from './ContributorDropLinkSettings';
import { getStorageTabForHash, StorageWorkflowPanel, StorageWorkflowTabs, type StorageTabId } from './StorageWorkflowTabs';
import { FormSaveBar } from '../common/FormSaveBar';
import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';

const INPUT = 'w-full min-h-11 px-3 py-2 border border-slate-300 rounded-lg bg-white text-sm text-slate-900';
const BTN = 'min-h-11 px-4 rounded-lg text-sm font-bold inline-flex items-center gap-2 disabled:opacity-50';
const PRIMARY = `${BTN} bg-blue-600 hover:bg-blue-700 text-white`;
const SECONDARY = `${BTN} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`;

// Deliberately use examples, not the current token, origin or configured share path.
const BRIDGE_WINDOWS_COMMAND = [
  "node --version",
  "$env:MADAR_URL = 'https://madar.example.com'",
  "$env:SHARE_PATH = '\\\\fileserver\\news'",
  "$env:MADAR_BRIDGE_TOKEN = [System.Net.NetworkCredential]::new('', (Read-Host 'Bridge token' -AsSecureString)).Password",
  "try { node ./madar-bridge.mjs } finally { Remove-Item Env:MADAR_BRIDGE_TOKEN -ErrorAction SilentlyContinue }"
].join('\n');
const BRIDGE_BASH_COMMAND = [
  "node --version",
  "(",
  "  export MADAR_URL='https://madar.example.com' SHARE_PATH='/mnt/news'",
  "  read -rsp 'Bridge token: ' MADAR_BRIDGE_TOKEN || exit 1",
  "  printf '\\n'",
  "  export MADAR_BRIDGE_TOKEN",
  "  node ./madar-bridge.mjs",
  ")"
].join('\n');

const RETURN_MESSAGES: Record<string, { ok: boolean; text: string }> = {
  'gdrive-connected': { ok: true, text: 'رُبط Google Drive. فعّله واحفظ الإعدادات لتبدأ النسخ.' },
  'gdrive-denied': { ok: false, text: 'لم تُمنح الموافقة في Google. أعد المحاولة واقبل الأذونات المطلوبة.' },
  'gdrive-expired': { ok: false, text: 'انتهت مهلة الربط أو تغيّر الحساب المسجل. ابدأ الربط من جديد.' },
  'gdrive-failed': { ok: false, text: 'تعذر إكمال الربط مع Google Drive. تحقق من معرّف العميل وسرّه ومن عنوان الرجوع المسجّل.' },
};

const DROPBOX_CHECK_MESSAGES: Record<DropboxCheckStatus, string> = {
  invalid_team_member: 'عضو الفريق غير متاح. اختر عضوًا نشطًا وتحقق من تفويضه.',
  root_changed: 'تغيّر جذر مساحة Dropbox. راجع مسارات المكتبة ثم جدّد الربط.',
  verified: 'تم التحقق',
  not_configured: 'بيانات الربط غير محفوظة أو غير مكتملة',
  invalid_credentials: 'تعذر تأكيد بيانات الربط. تحقق من مفاتيح التطبيق أو أعد التفويض.',
  missing_scope: 'الإذن غير ممنوح. فعّله في Dropbox ثم أعد الربط.',
  folder_missing: 'لم يعثر Dropbox على المجلد. تحقق من المسار المحفوظ.',
  folder_denied: 'رفض Dropbox الوصول إلى المجلد.',
  unavailable: 'خدمة Dropbox غير متاحة الآن. أعد المحاولة لاحقاً.',
  failed: 'تعذر إكمال الفحص في Dropbox.',
};

function when(iso?: string) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('ar', { dateStyle: 'short', timeStyle: 'short' });
}

function StatusChip({ ok, warn, children }: { ok: boolean; warn?: boolean; children: React.ReactNode }) {
  const tone = ok ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : warn ? 'bg-amber-50 text-amber-900 border-amber-200' : 'bg-slate-100 text-slate-700 border-slate-200';
  return <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-bold ${tone}`}>{children}</span>;
}

function DropboxCheckRow({ label, result }: { label: React.ReactNode; result: DropboxCheckStatus }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <dt className="text-sm font-semibold text-slate-700">{label}</dt>
      <dd><StatusChip ok={result === 'verified'} warn={result !== 'verified'}>{DROPBOX_CHECK_MESSAGES[result]}</StatusChip></dd>
    </div>
  );
}

function DropboxCheckAccount({ result }: { result: DropboxVerification }) {
  if (!result.account) return null;
  return <div className="flex flex-wrap items-baseline gap-2 text-sm">
    <dt className="font-semibold text-slate-700">الحساب الذي فحصه مدار</dt>
    <dd className="min-w-0 break-words">
      <bdi>{result.account}</bdi>
      {result.teamMemberId && <bdi className="ms-2 break-all text-xs text-slate-600">{result.teamMemberId}</bdi>}
    </dd>
  </div>;
}

/**
 * Where library files are kept: Dropbox, Google Drive and the station's shared folder (SMB),
 * the latter through «جسر مدار» on a computer inside the network or a folder mounted on the server.
 */
export function StorageSettings() {
  const [destinationsOpen, setDestinationsOpen] = useState(false);
  const [tab, setTab] = useState<StorageTabId>(() => {
    const address = new URL(window.location.href);
    if (address.searchParams.has('storage')) return 'connections';
    return getStorageTabForHash(address.hash) ?? 'destinations';
  });
  const currentUser = apiService.getCurrentUser();
  const canBrowseDestinations = RbacService.hasPermission(currentUser, 'media.view');
  const canConfigureDestinations = RbacService.hasPermission(currentUser, 'system.storage_destinations_manage');
  const canConfigureArchive = RbacService.hasPermission(currentUser, 'system.archive_manage');
  const destinationPanel = useRef<HTMLDetailsElement>(null);
  const dropboxAuthorization = useRef<HTMLDetailsElement>(null);
  const [copyFailures, setCopyFailures] = useState<Awaited<ReturnType<typeof storageClient.queue>>['lastErrors']>();
  const [settings, setSettings] = useState<ResolvedStorageSettings>(() => storageOf(apiService.getSettings()));
  const [baseline, setBaseline] = useState(() => JSON.stringify(storageOf(apiService.getSettings())));
  const [networksText, setNetworksText] = useState(() => settings.share.localNetworks.join('\n'));
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [statusError, setStatusError] = useState('');
  const [backupReadiness, setBackupReadiness] = useState<BackupPrimaryReadiness | null>(null);
  const [message, setMessageState] = useState<{ ok: boolean; text: string } | null>(null);
  const setMessage = (feedback: { ok: boolean; text: string } | null) => {
    setMessageState(feedback);
    if (feedback) notify({ type: feedback.ok ? 'success' : 'error', message: feedback.text });
  };
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState('');
  const [dropboxChecks, setDropboxChecks] = useState<Partial<Record<DropboxCheck, DropboxVerification>>>({});
  const [drive, setDrive] = useState({ clientId: '', clientSecret: '' });
  const [redirectUri, setRedirectUri] = useState('');
  const [token, setToken] = useState('');
  const [showDriveSecret, setShowDriveSecret] = useState(false);

  const current: ResolvedStorageSettings = { ...settings, share: { ...settings.share, localNetworks: networksText.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean) } };
  const dirty = JSON.stringify(current) !== baseline;
  useSettingsFormGuard(dirty, saving || !!busy);
  const discard = () => {
    if (saving || busy) return;
    const initial = JSON.parse(baseline) as ResolvedStorageSettings;
    setSettings(initial);
    setNetworksText(initial.share.localNetworks.join('\n'));
    setMessageState(null);
  };

  const refresh = async () => {
    try {
      setStatus(await storageClient.status());
      setStatusError('');
    } catch {
      setStatusError('تعذر قراءة حالة التخزين من الخادم.');
    }
  };
  useEffect(() => {
    void refresh();
    const backupCheck = new AbortController();
    void apiFetch<{ data: { primaryDestinations?: BackupPrimaryReadiness } }>('/api/v1/db/backup-status', { signal: backupCheck.signal })
      .then(result => { if (!backupCheck.signal.aborted) setBackupReadiness(result.data.primaryDestinations ?? null); })
      .catch(() => undefined);
    // Back from Google's consent page.
    const address = new URL(window.location.href);
    const result = address.searchParams.get('storage');
    if (result && RETURN_MESSAGES[result]) {
      setMessage(RETURN_MESSAGES[result]);
      address.searchParams.delete('storage');
      writeBrowserHistory('replace', window.history.state, address.pathname + address.search + address.hash);
    }
    const showLinkedTab = () => {
      const linkedTab = getStorageTabForHash(window.location.hash);
      if (linkedTab) setTab(linkedTab);
    };
    window.addEventListener('hashchange', showLinkedTab);
    const t = window.setInterval(refresh, 30_000);
    return () => {
      window.removeEventListener('hashchange', showLinkedTab);
      window.clearInterval(t);
      backupCheck.abort();
    };
  }, []);

  const run = async (label: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(label);
    setMessage(null);
    try {
      await fn();
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : 'تعذر إكمال العملية' });
    } finally {
      setBusy('');
    }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || !dirty) return;
    const invalid = validateStorage(current);
    if (invalid) return setMessage({ ok: false, text: invalid });
    if (status?.gdrive.serviceAccount && (current.gdrive.enabled || current.gdrive.serviceBrowseEnabled || current.primaryMedia === 'gdrive') &&
        !/^[A-Za-z0-9_-]{5,200}$/.test(current.gdrive.rootFolderId)) {
      return setMessage({ ok: false, text: 'أدخل معرّف مجلد Drive المشترك قبل حفظ إعدادات التخزين.' });
    }
    setSaving(true);
    setMessage(null);
    try {
      apiService.saveSettings({ storage: current });
      const result = await dataStore.awaitWrite('settings', SINGLETON_ID);
      if (!result.ok) throw new Error(result.message || 'لم يؤكد الخادم الحفظ');
      setSettings(current);
      setBaseline(JSON.stringify(current));
      setDropboxChecks({});
      setMessage({ ok: true, text: 'حُفظت إعدادات التخزين.' });
      void refresh();
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : 'تعذر حفظ الإعدادات' });
    } finally {
      setSaving(false);
    }
  };

  const copy = (text: string) => {
    void copyTextToClipboard(text).then(copied => setMessage({ ok: copied, text: copied ? 'نُسخ إلى الحافظة.' : 'تعذّر النسخ إلى الحافظة.' }));
  };

  const q = status?.queue;
  const cloudSummary = (provider: 'dropbox' | 'gdrive') => {
    if (!status?.[provider].connected) return 'غير مربوط';
    if (status.primaryMedia === provider) return 'وجهة الوسائط الأساسية';
    if (status[provider].enabled) return 'النسخ الإضافي مفعّل';
    return provider === 'gdrive' && status.gdrive.browseEnabled === false ? 'التصفح متوقف' : 'متاح للتصفح';
  };
  const checkDropbox = (check: DropboxCheck) => run(`dbx-check-${check}`, async () => {
    setDropboxChecks((prev) => ({ ...prev, [check]: undefined }));
    const result = await storageClient.verifyDropbox(check);
    setDropboxChecks((prev) => ({ ...prev, [check]: result }));
    const checks = [
      { label: 'ربط Dropbox', status: result.credentials },
      { label: 'مجلد Dropbox', status: result.folder },
      { label: 'قراءة ملفات Dropbox', status: result.read },
      { label: 'كتابة ملفات Dropbox', status: result.write },
      { label: 'كتابة العضو في المجلد المشترك', status: result.folderWrite },
    ];
    const problem = checks.find(item => item.status && item.status !== 'verified');
    setMessage(problem?.status ? { ok: false, text: problem.label + ' · ' + DROPBOX_CHECK_MESSAGES[problem.status] } : {
      ok: true, text: check === 'connection' ? 'نجح فحص الاتصال بمجلد Dropbox.' : 'تحقّق مدار من تفويض التطبيق للقراءة والكتابة في Dropbox.',
    });
  });
  const connectionCheck = dropboxChecks.connection;
  const permissionCheck = dropboxChecks.permissions;
  const scopeMissing = permissionCheck?.read === 'missing_scope' || permissionCheck?.write === 'missing_scope';
  const sharedFolderDenied = permissionCheck?.folderWrite === 'folder_denied' || permissionCheck?.write === 'folder_denied';

  return (
    <section className="min-w-0 space-y-4" aria-label="إعدادات التخزين">
      <StorageWorkflowTabs active={tab} onChange={setTab} />
      {status && tab === 'retention' && <StoragePurposeTable status={status} settings={storageOf(apiService.getSettings())} readiness={backupReadiness} />}
      <StorageWorkflowPanel tab="destinations" active={tab}>
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
          <div className="max-w-prose">
            <h2 className="text-lg font-bold text-slate-900">الحسابات والوجهات</h2>
            <p className="mt-1 text-sm leading-6 text-slate-700">
              اربط حساب Drive أو Dropbox، ثم أضف مجلدًا منه كوجهة للمحطات المطلوبة. تظهر الوجهات المتاحة أيضًا في مكتبة الوسائط.
            </p>
          </div>
          {canBrowseDestinations && <button type="button" className={SECONDARY} onClick={() => setDestinationsOpen(true)}>
            <FolderTree className="size-4" aria-hidden="true" /> تصفح مجلدات التخزين
          </button>}
        </div>
        {canConfigureDestinations && <StorageDestinationSettings panelRef={destinationPanel} />}
      </StorageWorkflowPanel>
      <StorageWorkflowPanel tab="retention" active={tab}>
        <h2 className="text-lg font-bold text-slate-900">أماكن الحفظ والنسخ</h2>
        <form id="storage-retention-form" onSubmit={save} className="min-w-0 space-y-4" aria-label="الحفظ والنسخ">
        <PrimaryStorageSettings settings={settings} status={status} backups={backupReadiness} disabled={saving}
          onChange={(key, value) => setSettings(previous => key === 'primaryMedia'
            ? { ...previous, primaryMedia: value as PrimaryStorageTarget }
            : { ...previous, primaryBackups: value as PrimaryBackupsTarget, scheduledBackups: value === 'none' ? false : previous.scheduledBackups })}
          onScheduleChange={scheduledBackups => setSettings(previous => ({ ...previous, scheduledBackups }))} />
        <p className="text-sm text-slate-600 max-w-3xl leading-6">
          عند اختيار خادم مدار للوسائط، يمكن حفظ نسخ إضافية في الخدمات المرتبطة. لتفعيلها، افتح تبويب «اتصال الخدمات».
        </p>
        {statusError && <p role="alert" className="text-sm text-red-700">{statusError}</p>}
        <dl className="grid gap-2 min-[360px]:grid-cols-2 lg:grid-cols-4">
          {[
            { label: 'Dropbox', value: cloudSummary('dropbox'), ok: !!status?.dropbox.connected },
            { label: 'Google Drive', value: cloudSummary('gdrive'), ok: !!status?.gdrive.connected },
            { label: 'المجلد المشترك', value: status?.primaryMedia === 'nas' && status.share.mode === 'direct' ? 'وجهة الوسائط الأساسية' : !status?.share.enabled ? 'غير مفعّل' : status.share.mode === 'direct' ? 'مركّب على الخادم' : status.share.bridgeOnline ? 'الجسر متصل' : status.share.mode === 'bridge' ? 'الجسر غير متصل' : 'بلا جسر', ok: (status?.primaryMedia === 'nas' || !!status?.share.enabled) && (status.share.mode === 'direct' || status.share.bridgeOnline) },
            { label: 'بانتظار النسخ', value: q ? `${q.pending}${q.failed ? ` · ${q.failed} تعذّر` : ''}` : '—', ok: !!q && !q.failed },
          ].map((m) => (
            <div key={m.label} className="min-w-0 border-b border-slate-200 py-2">
              <dt className="text-xs text-slate-600">{m.label}</dt>
              <dd className={`mt-1 text-sm font-bold ${m.ok ? 'text-emerald-800' : 'text-slate-800'}`}>{m.value}</dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={SECONDARY} disabled={!!busy} onClick={() => run('sync', async () => { setStatus(await storageClient.syncNow()); setMessage({ ok: true, text: 'نُفذت دورة نسخ الآن.' }); })}>
            <RefreshCw className="w-4 h-4" aria-hidden="true" /> انسخ الآن
          </button>
          {!!q?.failed && <>
            <button type="button" className={SECONDARY} disabled={!!busy} aria-expanded={copyFailures !== undefined} onClick={() => {
              if (copyFailures) setCopyFailures(undefined);
              else void run('queue-details', async () => setCopyFailures((await storageClient.queue()).lastErrors));
            }}>{copyFailures ? 'إخفاء أسباب التعثّر' : 'عرض أسباب التعثّر'}</button>
            <button type="button" className={SECONDARY} disabled={!!busy} onClick={() => run('retry', async () => { const n = await storageClient.retryFailed(); setCopyFailures(undefined); setMessage({ ok: true, text: `أُعيدت ${n} ملفات إلى قائمة النسخ.` }); await refresh(); })}>
              <TriangleAlert className="w-4 h-4" aria-hidden="true" /> أعد محاولة ما تعذّر
            </button>
          </>}
        </div>
        {!!q?.failed && copyFailures && <section className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm" aria-label="آخر أسباب تعثّر النسخ" aria-live="polite">
          {copyFailures.length === 0 ? <p>لا توجد تفاصيل محفوظة لهذه العمليات.</p> : <ul className="space-y-2">
            {copyFailures.map(failure => <li key={failure.target + '/' + failure.uploadId} className="break-words">
              <strong>{failure.target === 'gdrive' ? 'Google Drive' : failure.target === 'dropbox' ? 'Dropbox' : 'المجلد المشترك'}</strong>
              <span> · {failure.error || 'تعذّر نسخ الملف'}</span>
            </li>)}
          </ul>}
        </section>}
        {settings.primaryMedia === 'local' && <label className="flex items-start gap-3 min-h-11 text-sm max-w-3xl">
          <input type="checkbox" className="mt-1 w-4 h-4" checked={!settings.keepLocalCopy} onChange={(e) => setSettings({ ...settings, keepLocalCopy: !e.target.checked })} />
          <span>
            <span className="font-semibold text-slate-900">وفّر مساحة الخادم</span>
            <span className="block text-slate-600">يُحذف ملف الخادم بعد التأكد من وجوده في Dropbox أو Google Drive، ويُقرأ منهما عند فتحه.</span>
          </span>
        </label>}
        </form>
      </StorageWorkflowPanel>
      <StorageWorkflowPanel tab="connections" active={tab}>
        <h2 className="text-lg font-bold text-slate-900">اتصال الخدمات</h2>
        <p className="max-w-prose text-sm leading-6 text-slate-700">افحص التفويض والوصول قبل تشغيل النسخ إلى الخدمة.</p>
        {RbacService.hasPermission(currentUser, 'system.settings') &&
          RbacService.hasPermission(currentUser, 'system.aq_tasks_manage') &&
          <AqTasksSettings key={currentUser.id} />}
        <form id="storage-connections-form" onSubmit={save} className="min-w-0 space-y-6" aria-label="ربط خدمات التخزين">
      {/* Dropbox */}
      <fieldset className="min-w-0 space-y-4 border-t border-slate-200 pt-4" disabled={saving}>
        <legend className="text-lg font-bold text-slate-900 inline-flex items-center gap-2"><Cloud className="w-5 h-5 text-blue-600" aria-hidden="true" /> Dropbox</legend>
        <div className="flex flex-wrap items-center gap-2">
          {status && (status.dropbox.connected ? <StatusChip ok={false}>بيانات الربط محفوظة{status.dropbox.account ? ` · ${status.dropbox.account}` : ''}</StatusChip> : <StatusChip ok={false}>غير مربوط</StatusChip>)}
          {status?.dropbox.lastError && <StatusChip ok={false} warn>آخر خطأ: {status.dropbox.lastError}</StatusChip>}
        </div>
        {status?.dropbox.connected && !status.dropbox.enabled && (
          <p role="status" className="text-sm text-slate-700">الربط محفوظ والنسخ متوقف. يمكنك تصفح Dropbox الآن من مكتبة الوسائط. ولنسخ المواد تلقائياً، حدّد المجلد وفعّل «انسخ ملفات المكتبة إلى Dropbox» ثم اضغط «حفظ إعدادات التخزين».</p>
        )}
        <div className="grid sm:grid-cols-2 gap-4 max-w-3xl">
          <label className="flex items-center gap-2 min-h-11 text-sm font-semibold">
            <input type="checkbox" className="w-4 h-4" checked={settings.dropbox.enabled} onChange={(e) => setSettings({ ...settings, dropbox: { ...settings.dropbox, enabled: e.target.checked } })} />
            انسخ ملفات المكتبة إلى Dropbox
          </label>
          <label className="block text-sm">
            <span className="font-semibold text-slate-800">المجلد في Dropbox</span>
            <input className={`${INPUT} mt-1`} dir="ltr" value={settings.dropbox.rootPath} onChange={(e) => setSettings({ ...settings, dropbox: { ...settings.dropbox, rootPath: e.target.value } })} placeholder="/مدار" />
          </label>
        </div>
        <div className="space-y-2 max-w-3xl">
          <div className="flex flex-wrap gap-2">
            <button type="button" className={SECONDARY} disabled={!!busy} onClick={() => void checkDropbox('connection')}>
              <RefreshCw className="w-4 h-4" aria-hidden="true" /> فحص الاتصال والمجلد
            </button>
            <button type="button" className={SECONDARY} disabled={!!busy} onClick={() => void checkDropbox('permissions')}>
              <KeyRound className="w-4 h-4" aria-hidden="true" /> فحص أذونات القراءة والكتابة
            </button>
          </div>
          <p className="text-sm text-slate-600">يستخدم الفحص إعدادات Dropbox المحفوظة ويتحقق من الأذونات دون رفع ملفات.</p>
          {(scopeMissing || sharedFolderDenied) && <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            <p className="font-bold">{sharedFolderDenied ? 'المجلد المشترك متاح للقراءة، والكتابة غير متاحة لهذا العضو.' : 'التفويض الحالي لا يمنح كل أذونات نقل الملفات.'}</p>
            <p>{sharedFolderDenied
              ? 'تحقق من دور العضو في المجلد المشترك، واختر «مساحة الفريق» إذا كان المجلد ضمن Team Space.'
              : <>إذا كانت الأذونات مفعّلة في Dropbox، جدّد التفويض ليحصل الرمز الحالي على الأذونات المطلوبة. {permissionCheck?.read === 'missing_scope' && <bdi>files.content.read</bdi>}{permissionCheck?.read === 'missing_scope' && permissionCheck?.write === 'missing_scope' && ' و'}{permissionCheck?.write === 'missing_scope' && <bdi>files.content.write</bdi>}</>}</p>
            {!status?.dropbox.managedByEnvironment && <button type="button" className={SECONDARY} onClick={() => {
              const panel = dropboxAuthorization.current;
              if (panel) { panel.open = true; panel.querySelector('summary')?.focus(); }
            }}>فتح نموذج تجديد التفويض</button>}
          </div>}

          <div aria-live="polite" className="space-y-2">
            {busy.startsWith('dbx-check-') && <p className="text-sm text-slate-600">جارٍ التحقق من Dropbox…</p>}
            {connectionCheck && (
              <dl className="space-y-1">
                <DropboxCheckRow label="تجديد تفويض Dropbox" result={connectionCheck.credentials} />
                <DropboxCheckAccount result={connectionCheck} />
                {connectionCheck.folder && <DropboxCheckRow label={<>عرض محتويات المجلد <bdi>{connectionCheck.root}</bdi></>} result={connectionCheck.folder} />}
              </dl>
            )}
            {permissionCheck && (
              <dl className="space-y-1">
                {permissionCheck.credentials !== 'verified' && <DropboxCheckRow label="تجديد تفويض فحص الأذونات" result={permissionCheck.credentials} />}
                <DropboxCheckAccount result={permissionCheck} />
                {permissionCheck.folder && <DropboxCheckRow label={<>الوصول إلى المجلد <bdi>{permissionCheck.root}</bdi></>} result={permissionCheck.folder} />}
                {permissionCheck.read && <DropboxCheckRow label="تفويض قراءة الملفات" result={permissionCheck.read} />}
                {permissionCheck.write && <DropboxCheckRow label="تفويض كتابة الملفات" result={permissionCheck.write} />}
                {permissionCheck.folderWrite && <DropboxCheckRow label="كتابة العضو في المجلد المشترك" result={permissionCheck.folderWrite} />}
              </dl>
            )}
          </div>
        </div>
        {status?.dropbox.managedByEnvironment ? (
          <div><p className="mb-1 text-sm font-semibold">يدير الخادم ربط Dropbox عبر متغيرات البيئة.</p><DropboxEnvironmentKeys /></div>
        ) : (
          <>
            {status?.dropbox.connected && (
              <button type="button" className={SECONDARY} disabled={!!busy} onClick={() => run('dbx-off', async () => {
                if (!(await confirmDialog({ title: 'فصل Dropbox', message: 'يتوقف النسخ إلى Dropbox، والملفات التي لا توجد إلا فيه لن تُفتح حتى تعيد الربط. الملفات في Dropbox نفسها لا تُحذف.', confirmLabel: 'فصل', danger: true }))) return;
                setStatus(await storageClient.disconnect('dropbox'));
                setDropboxChecks({});
              })}>فصل Dropbox</button>
            )}
            <DropboxAuthorization panelRef={dropboxAuthorization} connected={!!status?.dropbox.connected} onFeedback={setMessage} onConnected={next => {
              setStatus(next);
              setDropboxChecks({});
            }} />
          </>
        )}
      </fieldset>

      {/* Google Drive */}
      <fieldset className="min-w-0 space-y-4 border-t border-slate-200 pt-4" disabled={saving}>
        <legend className="text-lg font-bold text-slate-900 inline-flex items-center gap-2"><Cloud className="w-5 h-5 text-blue-600" aria-hidden="true" /> Google Drive</legend>
        <div className="flex flex-wrap items-center gap-2">
          {status?.gdrive.connected ? <StatusChip ok><CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" /> {status.gdrive.serviceAccount ? 'مُعدّ بحساب خدمة' : 'مربوط بحساب'} {status.gdrive.account || 'Google'}</StatusChip> : <StatusChip ok={false}>غير مربوط</StatusChip>}
          {status?.gdrive.lastError && <StatusChip ok={false} warn>آخر خطأ: {status.gdrive.lastError}</StatusChip>}
        </div>
        <div className="grid sm:grid-cols-3 gap-4 max-w-4xl">
          <label className="flex items-center gap-2 min-h-11 text-sm font-semibold">
            <input type="checkbox" className="w-4 h-4" checked={settings.gdrive.enabled} onChange={(e) => setSettings({ ...settings, gdrive: { ...settings.gdrive, enabled: e.target.checked } })} />
            انسخ ملفات المكتبة إلى Google Drive
          </label>
          {!status?.gdrive.serviceAccount && <label className="block text-sm">
            <span className="font-semibold text-slate-800">اسم المجلد</span>
            <input className={`${INPUT} mt-1`} value={settings.gdrive.rootName} onChange={(e) => setSettings({ ...settings, gdrive: { ...settings.gdrive, rootName: e.target.value } })} />
          </label>}
          <label className="block text-sm">
            <span className="font-semibold text-slate-800">{status?.gdrive.serviceAccount ? 'معرّف مجلد Drive المشترك' : 'أو معرّف مجلد موجود (اختياري)'}</span>
            <input className={`${INPUT} mt-1`} dir="ltr" value={settings.gdrive.rootFolderId} onChange={(e) => setSettings({ ...settings, gdrive: { ...settings.gdrive, rootFolderId: e.target.value.trim() } })} placeholder="Folder ID" aria-describedby="gdrive-folder-hint" /><span id="gdrive-folder-hint" className="block text-xs text-slate-500 mt-1">معرّف مجلد قائم، مثلاً مجلد في Drive مشترك.</span>
          </label>
        </div>
        {status?.gdrive.serviceAccount && (
          <label className="flex min-h-11 items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1 size-4 shrink-0" checked={!!settings.gdrive.serviceBrowseEnabled}
              onChange={e => setSettings({ ...settings, gdrive: { ...settings.gdrive, serviceBrowseEnabled: e.target.checked } })} />
            <span><strong className="block">إتاحة المجلد في مكتبة الوسائط</strong>
              <span className="text-slate-600">يمكن لمن يملك صلاحية المكتبة تصفّح هذا المجلد المشترك. للمجلدات المخصصة لمحطة، استخدم «مجلدات التخزين».</span>
            </span>
          </label>
        )}
        {status?.gdrive.serviceAccount ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="min-w-0 flex-1 text-sm text-slate-600">يعمل الربط تلقائيًا من الخادم. شارك المجلد مع حساب الخدمة، ثم افحص الصلاحية واحفظ الإعدادات.</p>
            <button type="button" className={SECONDARY} disabled={!!busy || !settings.gdrive.rootFolderId} onClick={() => run('gd-verify', async () => {
              const result = await storageClient.verifyDriveService(settings.gdrive.rootFolderId);
              setMessage({ ok: true, text: result.canAddChildren
                ? 'حساب الخدمة يستطيع الوصول والرفع إلى «' + result.folderName + '».'
                : 'حساب الخدمة يستطيع القراءة من «' + result.folderName + '». امنحه صلاحية إضافة الملفات إذا أردت الرفع.' });
            })}>فحص مجلد Google Drive</button>
          </div>
        ) : status?.gdrive.managedByEnvironment ? (
          <p className="text-sm text-slate-600">مفاتيح Google Drive محددة في إعدادات الخادم (متغيرات البيئة).</p>
        ) : status?.gdrive.connected ? (
          <button type="button" className={SECONDARY} disabled={!!busy} onClick={() => run('gd-off', async () => {
            if (!(await confirmDialog({ title: 'فصل Google Drive', message: 'يتوقف النسخ إلى Google Drive، والملفات التي لا توجد إلا فيه لن تُفتح حتى تعيد الربط. لا يُحذف شيء من Drive.', confirmLabel: 'فصل', danger: true }))) return;
            setStatus(await storageClient.disconnect('gdrive'));
          })}>فصل Google Drive</button>
        ) : (
          <div className="grid gap-3">
          <p className="text-sm text-slate-600">للربط المؤسسي الآلي، يضيف مدير الخادم حساب خدمة Google Drive ويشارك معه مجلد مساحة مشتركة. يستطيع الموظفون بعدها استخدام Drive من مدار بحساباتهم الحالية.</p>
          <details className="max-w-3xl rounded-lg border border-slate-200 bg-slate-50 p-4">
            <summary className="cursor-pointer min-h-11 flex items-center font-semibold text-slate-900">ربط حساب شخصي قديم</summary>
            <ol className="mt-3 space-y-4 text-sm text-slate-700 list-decimal pr-5">
              <li>في <a className="text-blue-700 underline" href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer">Google Cloud Console</a> فعّل Google Drive API وأنشئ «OAuth client ID» من نوع Web application.</li>
              <li className="space-y-2">
                <span>أضف عنوان الرجوع هذا إلى «Authorized redirect URIs»:</span>
                <div className="flex flex-wrap items-center gap-2">
                  <code dir="ltr" className="px-2 py-1.5 rounded bg-white border border-slate-200 text-xs break-all">{redirectUri || `${window.location.origin}/api/v1/storage/gdrive/callback`}</code>
                  <button type="button" className={SECONDARY} onClick={() => copy(redirectUri || `${window.location.origin}/api/v1/storage/gdrive/callback`)}><Copy className="w-4 h-4" aria-hidden="true" /> نسخ</button>
                </div>
              </li>
              <li className="space-y-2">
                <span>انسخ معرّف العميل وسرّه، ثم اربط (ستنتقل إلى Google وتعود إلى هنا):</span>
                <div className="grid sm:grid-cols-2 gap-3">
                  <input className={INPUT} dir="ltr" aria-label="Client ID" placeholder="Client ID" value={drive.clientId} onChange={(e) => setDrive({ ...drive, clientId: e.target.value.trim() })} />
                  <span className="flex items-center gap-1"><input className={`${INPUT} min-w-0`} dir="ltr" type={showDriveSecret ? 'text' : 'password'} autoComplete="off" aria-label="Client secret" placeholder="Client secret" value={drive.clientSecret} onChange={(e) => setDrive({ ...drive, clientSecret: e.target.value.trim() })} /><PasswordVisibilityButton visible={showDriveSecret} onClick={() => setShowDriveSecret(value => !value)} /></span>
                </div>
                <button type="button" className={PRIMARY} disabled={!drive.clientId || !drive.clientSecret || !!busy || dirty} onClick={() => run('gd-connect', async () => {
                  const r = await storageClient.driveAuthorizeUrl(drive.clientId, drive.clientSecret);
                  setRedirectUri(r.redirectUri);
                  window.location.assign(r.url);
                })}>ربط Google Drive</button>
                {dirty && <p className="text-xs text-amber-900">احفظ التغييرات أولاً؛ الربط ينقلك خارج الصفحة.</p>}
              </li>
            </ol>
          </details>
          </div>
        )}
      </fieldset>

      {/* Shared folder */}
      <fieldset className="min-w-0 space-y-4 border-t border-slate-200 pt-4" disabled={saving}>
        <legend className="text-lg font-bold text-slate-900 inline-flex items-center gap-2"><FolderTree className="w-5 h-5 text-blue-600" aria-hidden="true" /> المجلد المشترك على شبكة المحطة (SMB)</legend>
        <p className="text-sm text-slate-600 max-w-3xl leading-6">
          للزملاء داخل شبكة المحطة: عند الرفع يظهر لهم خيار «احفظ نسخة في المجلد المشترك». يكتب في المجلد «جسر مدار» — برنامج صغير يعمل على جهاز داخل الشبكة يرى المجلد — أو الخادم نفسه إن كان المجلد مركّباً عليه. الجسر يرسل أيضاً قائمة ملفات المجلد ليُبحث فيها من المكتبة.
        </p>
        <div className="grid sm:grid-cols-2 gap-4 max-w-3xl">
          <label className="flex items-center gap-2 min-h-11 text-sm font-semibold">
            <input type="checkbox" className="w-4 h-4" checked={settings.share.enabled} onChange={(e) => setSettings({ ...settings, share: { ...settings.share, enabled: e.target.checked } })} />
            فعّل الحفظ في المجلد المشترك
          </label>
          <label className="flex items-center gap-2 min-h-11 text-sm">
            <input type="checkbox" className="w-4 h-4" checked={settings.share.copyByDefault} onChange={(e) => setSettings({ ...settings, share: { ...settings.share, copyByDefault: e.target.checked } })} />
            الخيار محدد مسبقاً عند الرفع
          </label>
          <label className="block text-sm">
            <span className="font-semibold text-slate-800">مسار المجلد كما يراه الزملاء</span>
            <input className={`${INPUT} mt-1`} dir="ltr" value={settings.share.displayPath} onChange={(e) => setSettings({ ...settings, share: { ...settings.share, displayPath: e.target.value } })} placeholder="\\fileserver\news" />
          </label>
          <label className="block text-sm">
            <span className="font-semibold text-slate-800">عناوين شبكة المحطة</span>
            <textarea className={`${INPUT} mt-1 h-24 font-mono`} dir="ltr" value={networksText} onChange={(e) => setNetworksText(e.target.value)} aria-describedby="share-networks-hint" />
            <span id="share-networks-hint" className="block text-xs text-slate-500 mt-1">نطاق في كل سطر (مثلاً <span dir="ltr">10.0.0.0/8</span>). من يتصل من هذه العناوين يُعدّ داخل المحطة.</span>
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {status?.share.mode === 'direct' && <StatusChip ok><Server className="w-3.5 h-3.5" aria-hidden="true" /> المجلد مركّب على الخادم</StatusChip>}
          {status?.share.mode !== 'direct' && (status?.share.bridgeOnline
            ? <StatusChip ok><CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" /> الجسر متصل {status.share.bridgeVersion ? `(الإصدار ${status.share.bridgeVersion})` : ''}</StatusChip>
            : <StatusChip ok={false} warn={!!status?.share.hasBridgeToken}>{status?.share.hasBridgeToken ? `الجسر غير متصل · آخر ظهور ${when(status.share.bridgeLastSeen)}` : 'لا يوجد جسر بعد'}</StatusChip>)}
          {status?.share.mode === 'bridge' && <>
            <StatusChip ok={!!status.share.writeProbe?.ok} warn={!status.share.writeProbe}>
              اختبار الكتابة المؤقتة · {status.share.writeProbe ? (status.share.writeProbe.ok ? 'نجح' : 'فشل') + ' · ' + when(status.share.writeProbe.at) : 'لم يرد اختبار بعد'}
            </StatusChip>
            <span className="break-all text-xs text-slate-700">آخر إيصال رفع · {status.share.lastReceipt
              ? status.share.lastReceipt.uploadId + ' · ' + when(status.share.lastReceipt.at) : 'لا يوجد إيصال بعد'}</span>
          </>}
          {!!status?.share.indexedFiles && <StatusChip ok>{status.share.indexedFiles.toLocaleString('ar')} ملف مفهرس · {when(status.share.indexedAt)}</StatusChip>}
          {status && <StatusChip ok={status.isLocal}>{status.isLocal ? 'جهازك الآن داخل شبكة المحطة' : 'جهازك الآن خارج شبكة المحطة'}</StatusChip>}
        </div>
        {status?.share.mode !== 'direct' && (
          <details className="max-w-3xl rounded-lg border border-slate-200 bg-slate-50 p-4" open={!status?.share.hasBridgeToken && settings.share.enabled}>
            <summary className="cursor-pointer min-h-11 flex items-center font-semibold text-slate-900">تشغيل «جسر مدار»</summary>
            <ol className="mt-3 space-y-4 text-sm text-slate-700 list-decimal pr-5">
              <li className="space-y-2">
                <span>على جهاز داخل الشبكة يرى المجلد المشترك ثبّت Node.js 20 أو أحدث، ثم نزّل برنامج الجسر إليه:</span>
                <a href="/api/v1/storage/bridge/program" download className={`${SECONDARY} w-fit`}>تنزيل madar-bridge.mjs</a>
                <p className="text-xs text-slate-600">نزّل الملف من هذه الصفحة بعد تسجيل الدخول كمسؤول. هذا ملف Node.js للتشغيل اليدوي، وليس مثبّتًا. لا تعرض هذه الصفحة بصمة تحقق للملف.</p>
              </li>
              <li className="space-y-2">
                <span>أصدر رمزاً للجسر (يظهر مرة واحدة، وإصدار رمز جديد يوقف القديم):</span>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={SECONDARY} disabled={!!busy} onClick={() => run('token', async () => {
                    if (status?.share.hasBridgeToken && !(await confirmDialog({ title: 'رمز جديد للجسر', message: 'الجسر الذي يعمل بالرمز الحالي سيتوقف حتى تضع فيه الرمز الجديد.', confirmLabel: 'إصدار رمز جديد' }))) return;
                    setToken(await storageClient.newBridgeToken());
                    await refresh();
                  })}><KeyRound className="w-4 h-4" aria-hidden="true" /> {status?.share.hasBridgeToken ? 'إصدار رمز جديد' : 'إصدار رمز'}</button>
                  {status?.share.hasBridgeToken && (
                    <button type="button" className={SECONDARY} disabled={!!busy} onClick={() => run('revoke', async () => {
                      if (!(await confirmDialog({ title: 'إيقاف الجسر', message: 'يُلغى رمز الجسر ويتوقف الحفظ في المجلد المشترك والبحث فيه.', confirmLabel: 'إيقاف', danger: true }))) return;
                      await storageClient.revokeBridge();
                      setToken('');
                      await refresh();
                    })}>إلغاء الرمز</button>
                  )}
                </div>
                {token && (
                  <div className="flex flex-wrap items-center gap-2" role="status">
                    <code dir="ltr" className="px-2 py-1.5 rounded bg-white border border-slate-200 text-xs break-all">{token}</code>
                    <button type="button" className={SECONDARY} onClick={() => copy(token)}><Copy className="w-4 h-4" aria-hidden="true" /> نسخ الرمز</button>
                  </div>
                )}
              </li>
              <li className="space-y-2">
                <span>افتح الطرفية في مجلد الملف الذي نزّلته. استبدل عنوان HTTPS ومسار المجلد في المثال، ثم أدخل الرمز عند ظهور الطلب. لا تضع الرمز داخل الأمر أو في سجل التشغيل.</span>
                {[
                  ['Windows PowerShell', 'نسخ أمر Windows', BRIDGE_WINDOWS_COMMAND],
                  ['Bash (Linux / macOS)', 'نسخ أمر Bash', BRIDGE_BASH_COMMAND],
                ].map(([shell, label, command]) => (
                  <details key={shell} className="min-w-0 rounded-md border border-slate-200 bg-white p-2">
                    <summary className="cursor-pointer py-2 font-semibold" dir="ltr">{shell}</summary>
                    <pre dir="ltr" className="max-w-full overflow-x-auto rounded bg-slate-50 p-2 text-xs"><code>{command}</code></pre>
                    <button type="button" className={SECONDARY} onClick={() => copy(command)}><Copy className="w-4 h-4" aria-hidden="true" /> {label}</button>
                  </details>
                ))}
                <p className="text-xs text-slate-600">في Linux وmacOS، اربط المجلد المشترك أولًا. الجسر يتصل بالخادم عبر HTTPS ولا يحتاج إلى فتح منافذ واردة.</p>
                <p className="text-xs text-slate-600">بعد التشغيل، أعد فحص الحالة أعلى هذه البطاقة. إصدار الجسر المتصل يأتي من آخر اتصال، ولا يثبت إصدار الملف الذي نزّلته.</p>
              </li>
            </ol>
          </details>
        )}
      </fieldset>

        </form>
        {canConfigureArchive && <MediaArchiveStatus />}
      </StorageWorkflowPanel>
      <StorageWorkflowPanel tab="links" active={tab}>
        <ContributorDropLinkSettings />
      </StorageWorkflowPanel>
      {message && <p className={'text-sm font-semibold ' + (message.ok ? 'text-emerald-800' : 'text-red-700')}>{message.text}</p>}
      {(dirty || saving) && <FormSaveBar saving={saving} status={dirty ? 'تعديلات التخزين بانتظار الحفظ' : undefined}>
        <button type="submit" form={tab === 'connections' ? 'storage-connections-form' : 'storage-retention-form'} className={PRIMARY} disabled={!dirty || saving}>
          <Save className="size-4" aria-hidden="true" /> {saving ? 'جارٍ الحفظ…' : 'حفظ إعدادات التخزين'}
        </button>
        <button type="button" className={SECONDARY} disabled={!dirty || saving || !!busy} onClick={discard}>إلغاء التعديلات</button>
      </FormSaveBar>}
        {destinationsOpen && <MediaDestinations userId={currentUser.id} isAdmin={canConfigureDestinations}
          canManage={RbacService.hasPermission(currentUser, 'media.delete')} onClose={() => setDestinationsOpen(false)}
          onConfigure={canConfigureDestinations ? () => {
            setDestinationsOpen(false);
            setTab('destinations');
            const panel = destinationPanel.current;
            if (!panel) return;
            panel.open = true;
            requestAnimationFrame(() => {
              panel.querySelector('summary')?.focus();
              panel.scrollIntoView({ block: 'nearest' });
            });
          } : undefined} />}
    </section>
  );
}
