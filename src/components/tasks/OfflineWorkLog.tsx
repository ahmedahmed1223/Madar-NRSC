import { GregorianDateField } from '../common/GregorianDateReadback';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { useModalFocus } from '../../hooks/useModalFocus';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { stationWall } from '../../shared/stationTime';
import { workLogEntryTitle } from '../../shared/workLogEntryTitle';
import { patchWorkLogValues, workLogDateError, workLogEntriesError, workLogFieldVisible } from '../../shared/workLogBatch';
import {
  discardOfflineAchievement, hasVaultSession, listOfflineAchievements, offlineWorkLogProtection, prepareOfflineWorkLog, saveOfflineAchievement,
  removeEmptyWorkLogVault, syncOfflineAchievements, unlockOfflineWorkLog, type OfflineAchievement, type OfflineWorkLogVault,
} from '../../services/offlineWorkLog';
import { WorkLogFormFields } from './WorkLogFormFields';
import { FormSaveBar } from '../common/FormSaveBar';
import { notify } from '../../services/notify';
import { confirmDialog } from '../../services/dialogs';
import { OfflinePersonalPanel, type OfflinePersonalTab } from './OfflinePersonalPanel';
import { FilterTabs } from '../common/FilterTabs';
import { syncOfflinePersonalWorkspace } from '../../services/offlinePersonalWorkspace';
import { FormPageScope } from '../common/FormPage';
import type { OfflineSnapshotReadiness, OfflineWorkspaceReadiness } from '../../services/offlineWorkspacePreference';

const input = 'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-slate-900';
const primary = 'min-h-11 rounded-lg bg-blue-700 px-4 text-sm font-bold text-white hover:bg-blue-800 disabled:opacity-50';
const secondary = 'min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50';
const offlineFormRoot = 'offline-form-page-root';
const tabs: { id: OfflinePersonalTab; label: string }[] = [
  { id: 'achievements', label: 'سجل العمل' }, { id: 'tasks', label: 'مهامي الشخصية' }, { id: 'notes', label: 'ملاحظاتي' },
  { id: 'roster', label: 'جدول دوامي' }, { id: 'uploads', label: 'الرفع الميداني' }, { id: 'sync', label: 'المزامنة' },
];

export function OfflineWorkLog({ currentUserId, canVerifyOnline, visible, close, initialTab = 'achievements', automatic, onAutomaticChange, onReadiness }: {
  currentUserId?: string; canVerifyOnline: boolean; visible: boolean; close: () => void; initialTab?: OfflinePersonalTab;
  automatic: boolean; onAutomaticChange: (enabled: boolean) => void; onReadiness: (value: OfflineWorkspaceReadiness) => void;
}) {
  const { isOnline } = useOnlineStatus();
  const [prepared, setPrepared] = useState<Awaited<ReturnType<typeof offlineWorkLogProtection>>>();
  const [protectionMode, setProtectionMode] = useState<'device' | 'passphrase'>('device');
  const [secret, setSecret] = useState('');
  const [unlocked, setVault] = useState<OfflineWorkLogVault>();
  const vault = unlocked && (!currentUserId || currentUserId === unlocked.profile.userId) && hasVaultSession(unlocked) ? unlocked : undefined;
  const canVerify = canVerifyOnline && isOnline && Boolean(currentUserId);
  const automaticOnline = automatic && canVerify;
  const automaticOffline = automatic && visible && !canVerify;
  const [preparation, setPreparation] = useState<'preparing' | 'manual' | 'unavailable'>('preparing');
  const [snapshotReadiness, setSnapshotReadiness] = useState<OfflineSnapshotReadiness>('preparing');
  const readiness = !automatic ? 'manual' : vault ? snapshotReadiness : preparation;
  const preparing = readiness === 'preparing' && (automaticOnline || automaticOffline);
  const canOpen = prepared ? prepared.canOpenOffline || canVerify : canVerify;
  const needsSecret = (prepared?.mode ?? protectionMode) === 'passphrase';
  const [items, setItems] = useState<OfflineAchievement[]>([]);
  const [draft, setDraft] = useState<OfflineAchievement>();
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncAttempt, setSyncAttempt] = useState(0);
  const inFlight = useRef(false);
  const screenRef = useRef<HTMLElement>(null);
  const formTitle = useRef<HTMLHeadingElement>(null);
  const panelVisible = useRef(visible);
  panelVisible.current = visible;
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [tab, setTab] = useState<OfflinePersonalTab>(initialTab);
  const [pendingPersonal, setPendingPersonal] = useState(0);
  const waiting = items.filter(item => item.ready && !item.error).length;
  const review = items.filter(item => item.error).length;
  const syncCount = pendingPersonal + waiting + review;
  const needsSync = waiting > 0;
  const configuration = vault?.profile.configuration;
  useUnsavedChangesGuard(changed);

  useEffect(() => { onReadiness(readiness); }, [readiness, onReadiness]);
  useEffect(() => { if (draft?.id) formTitle.current?.focus(); }, [draft?.id]);

  useEffect(() => {
    if (visible) setTab(initialTab);
  }, [visible, initialTab]);
  useEffect(() => {
    if (unlocked && !vault) {
      setVault(undefined);
      setDraft(undefined);
      setChanged(false);
      setItems([]);
      setSyncing(false);
      setStatus('');
      setSnapshotReadiness('preparing');
    }
  }, [unlocked, vault]);
  useEffect(() => {
    if (!visible || unlocked) return;
    let active = true;
    void offlineWorkLogProtection(currentUserId).then(value => {
      if (active) setPrepared(value);
    }).catch(() => {
      if (active) setError('التخزين المحلي غير متاح على هذا الجهاز.');
    });
    return () => { active = false; };
  }, [visible, unlocked, currentUserId]);

  useEffect(() => {
    if (unlocked || (!automaticOnline && !automaticOffline)) return;
    const controller = new AbortController();
    const { signal } = controller;
    setPreparation('preparing');
    void offlineWorkLogProtection(currentUserId).then(async protection => {
      if (signal.aborted) return;
      setPrepared(protection);
      if (protection?.mode === 'passphrase' || protection?.ownerMatches === false ||
        (!automaticOnline && !protection?.canOpenOffline)) {
        setPreparation('manual');
        return;
      }
      const deviceVault = !protection && currentUserId && automaticOnline
        ? await prepareOfflineWorkLog({ mode: 'device' }, currentUserId, signal).catch(async error => {
          // Another tab can win the atomic insert while both are preparing the same account.
          if (error instanceof DOMException && error.name === 'ConstraintError') {
            return unlockOfflineWorkLog('', currentUserId, true, signal);
          }
          throw error;
        })
        : await unlockOfflineWorkLog('', currentUserId, automaticOnline, signal);
      const drafts = await listOfflineAchievements(deviceVault);
      if (signal.aborted) return;
      setItems(drafts);
      setSnapshotReadiness('preparing');
      setVault(deviceVault);
      setPrepared({ mode: 'device', canOpenOffline: true, ownerMatches: true });
      setError('');
    }).catch(() => {
      if (!signal.aborted) setPreparation('unavailable');
    });
    return () => controller.abort();
  }, [automaticOffline, automaticOnline, currentUserId, unlocked]);

  useEffect(() => {
    if (!vault?.device) return;
    const checkSession = () => {
      if (hasVaultSession(vault)) return;
      setVault(undefined);
      setDraft(undefined);
      setChanged(false);
      setItems([]);
      setSyncing(false);
      setStatus('');
      setPrepared({ mode: 'device', canOpenOffline: false, ownerMatches: true });
      setSnapshotReadiness('preparing');
      setError('انتهت جلسة الجهاز. سجّل الدخول إلى حسابك أثناء الاتصال لفتح السجل.');
    };
    const timer = window.setInterval(checkSession, 1000);
    window.addEventListener('focus', checkSession);
    window.addEventListener('pageshow', checkSession);
    document.addEventListener('visibilitychange', checkSession);
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('madar-offline-air');
    channel?.addEventListener('message', checkSession);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', checkSession);
      window.removeEventListener('pageshow', checkSession);
      document.removeEventListener('visibilitychange', checkSession);
      channel?.close();
    };
  }, [vault]);

  useEffect(() => {
    if (!vault || !canVerify || !needsSync) return;
    let stopped = false;
    const sync = async () => {
      if (document.visibilityState !== 'visible' || inFlight.current) return;
      inFlight.current = true;
      setSyncing(true);
      try {
        const outcome = await syncOfflineAchievements(vault);
        const remaining = await listOfflineAchievements(vault);
        if (stopped) return;
        setItems(remaining);
        if (outcome.confirmed) {
          const message = `أكّد الخادم حفظ ${outcome.confirmed} من الإنجازات.${outcome.pendingReview ? ' بعضها بانتظار اعتماد القسم.' : ''}`;
          setStatus(message);
          if (!panelVisible.current) notify({ type: 'success', message });
        }
        setError('');
        if (outcome.profile.configuration !== vault.profile.configuration) {
          setVault({ ...vault, profile: outcome.profile });
        }
      } catch (error) {
        if (!stopped) setError(error instanceof TypeError
          ? 'تعذّر الوصول إلى الخادم. ستُعاد المحاولة تلقائيًا.'
          : error instanceof Error ? error.message : 'تعذرت المزامنة.');
      } finally {
        inFlight.current = false;
        setSyncing(false);
      }
    };
    const timer = window.setInterval(sync, 15_000);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('pageshow', sync);
    void sync();
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('pageshow', sync);
    };
  }, [canVerify, needsSync, vault, syncAttempt]);

  const open = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || preparing || !canOpen || prepared === undefined) return;
    setBusy(true);
    setError('');
    try {
      const unlocked = prepared
        ? await unlockOfflineWorkLog(secret, currentUserId, canVerify)
        : await prepareOfflineWorkLog(needsSecret ? { mode: 'passphrase', secret } : { mode: 'device' }, currentUserId!);
      if (!prepared) {
        await syncOfflinePersonalWorkspace(unlocked, AbortSignal.timeout(12_000)).catch(() => {
          setError('حُفظت إعدادات الجهاز. سيحاول مدار تجهيز المهام والملاحظات والدوام عند الاتصال.');
        });
      }
      setItems(await listOfflineAchievements(unlocked));
      setVault(unlocked);
      setPrepared(unlocked.device ? { mode: 'device', canOpenOffline: true, ownerMatches: true } : { mode: 'passphrase', canOpenOffline: true });
      setSecret('');
    } catch (error) {
      setError(prepared?.mode === 'passphrase'
        ? 'تعذّر فتح السجل. تحقق من كلمة الفتح والحساب.'
        : error instanceof Error && !(error instanceof DOMException) ? error.message
          : prepared ? 'تعذّر فتح السجل. حاول مجددًا أثناء الاتصال.' : 'تعذّر تجهيز السجل على هذا الجهاز.');
    } finally { setBusy(false); }
  };

  const begin = () => {
    if (!vault || !configuration?.templates.length) return;
    setDraft({ id: crypto.randomUUID(), templateId: configuration.templates[0].id,
      workDate: stationWall(Date.now(), vault.profile.timeZone).date, values: {}, ready: false });
    setChanged(false);
    setStatus('');
  };

  const template = configuration?.templates.find(item => item.id === draft?.templateId);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft || !vault || !configuration || busy || inFlight.current) return;
    setError('');
    setBusy(true);
    const values = Object.fromEntries((template?.fields ?? []).flatMap(field => {
      if (field.managerOnly || field.kind === 'duration' || !workLogFieldVisible(field, draft.values)) return [];
      const value = draft.values[field.id] ?? (field.kind === 'checkbox' ? false : undefined);
      return value === undefined ? [] : [[field.id, value]];
    }));
    const problem = workLogDateError(draft.workDate, configuration.graceDays, vault.profile.timeZone, new Date()) ||
      workLogEntriesError([{ ...draft, values }], configuration.templates);
    try {
      // Save incomplete values as a draft. Only a locally valid entry enters the send queue.
      await saveOfflineAchievement(vault, { ...draft, values, ready: !problem, error: undefined });
      setItems(await listOfflineAchievements(vault));
      setChanged(false);
      setDraft(undefined);
      setStatus(problem ? 'حُفظت مسودة على الجهاز. ' + problem : 'حُفظ الإنجاز على الجهاز وينتظر تأكيد الخادم.');
    } catch {
      setError('تعذّر حفظ الإنجاز على الجهاز. أبقِ الحقول مفتوحة وأعد المحاولة.');
    } finally { setBusy(false); }
  };

  const leave = async (action: () => void) => {
    if (busy) return;
    if (changed && !await confirmDialog({ title: 'مسودة غير محفوظة', message: 'هل تريد ترك التغييرات التي لم تحفظها على الجهاز؟',
      confirmLabel: 'ترك التغييرات', cancelLabel: 'متابعة الإدخال', danger: true })) return;
    setChanged(false);
    action();
  };

  const lockVault = () => {
    if (busy || inFlight.current) return;
    setVault(undefined);
    setItems([]);
    setStatus('');
    setError('');
  };

  const discard = async (item: OfflineAchievement) => {
    if (!vault || busy || inFlight.current || (item.ready && !item.error)) return;
    const confirmed = await confirmDialog({
      title: 'حذف المسودة المحلية',
      message: 'تُحذف هذه المسودة من هذا الجهاز فقط. تبقى بقية البنود والسجلات التي أكد الخادم حفظها.',
      confirmLabel: 'حذف المسودة',
      danger: true,
    });
    if (!confirmed || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      await discardOfflineAchievement(vault, item);
      setStatus('حُذفت المسودة من هذا الجهاز.');
    } catch (error) {
      setError(error instanceof Error ? error.message : 'تعذّر حذف المسودة من الجهاز.');
    } finally {
      try {
        setItems(await listOfflineAchievements(vault));
      } catch {
        setError('تعذّر تحديث قائمة الإنجازات على الجهاز.');
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    }
  };

  const removeVault = async () => {
    if (!vault || busy || syncing || items.length || !await confirmDialog({
      title: 'حذف نسخة الجهاز', message: 'ستحتاج إلى تجهيز سجل العمل من جديد أثناء الاتصال.',
      confirmLabel: 'حذف نسخة الجهاز', danger: true,
    })) return;
    setBusy(true);
    try {
      await removeEmptyWorkLogVault(vault);
      onAutomaticChange(false);
      setVault(undefined);
      setPrepared(null);
      setStatus('حُذفت النسخة المحلية من هذا الجهاز.');
    } catch (issue) {
      setError(issue instanceof Error && !(issue instanceof DOMException) ? issue.message
        : 'تعذّر حذف النسخة. تحقق من عدم وجود مسودات في نافذة أخرى.');
    } finally { setBusy(false); }
  };

  useModalFocus(visible, screenRef, { close: () => void leave(close), initialFocus: () => screenRef.current });

  const queueRows = <ul className="grid gap-2">
    {items.map(item => {
      const model = configuration?.templates.find(template => template.id === item.templateId);
      const title = model ? workLogEntryTitle({ templateSnapshot: model, values: item.values }) : 'إنجاز محلي';
      const state = item.error ? 'يحتاج إلى مراجعة' : item.ready ? 'بانتظار المزامنة' : 'مسودة محلية';
      return <li key={item.id} className="grid min-w-0 gap-2 rounded-lg border border-slate-200 bg-white p-3 text-sm">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-1">
          <h3 className="min-w-0 font-bold [overflow-wrap:anywhere]">{title}</h3>
          <time dateTime={item.workDate} dir="ltr" className="text-xs text-slate-600">{item.workDate}</time>
        </div>
        <p className={item.error ? 'font-semibold text-rose-800' : 'text-slate-700'}>{state}</p>
        {item.error && <p className="text-rose-800 [overflow-wrap:anywhere]">{item.error}</p>}
        {(!item.ready || item.error) && <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy || syncing || !configuration?.templates.length} className={secondary} onClick={() => {
            setTab('achievements');
            setDraft(item);
            setChanged(false);
            setStatus('');
            setError('');
          }}>مراجعة الإنجاز</button>
          <button type="button" disabled={busy || syncing} className={secondary}
            onClick={() => void discard(item)}>حذف مسودة من الجهاز</button>
        </div>}
      </li>;
    })}
  </ul>;

  return <section ref={screenRef} tabIndex={-1} dir="rtl" role={visible ? 'dialog' : undefined} aria-modal={visible || undefined} aria-labelledby="offline-workspace-title" className="h-dvh overflow-y-auto bg-slate-50 text-slate-900">
    <div data-offline-workspace-content className="mx-auto grid min-w-0 max-w-2xl gap-4 p-4 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div><h1 id="offline-workspace-title" className="text-xl font-bold">مساحة العمل دون اتصال</h1>
          <p className="text-xs text-slate-600">{isOnline ? 'متصل بالشبكة' : 'غير متصل · الحفظ على هذا الجهاز'}</p></div>
        <button type="button" className={secondary} onClick={() => void leave(close)}>العودة إلى مدار</button>
      </header>
      {canVerify && <details className="rounded-lg border border-slate-300 bg-white px-3 text-sm">
        <summary className="min-h-11 cursor-pointer content-center font-semibold">إعدادات هذا الجهاز</summary>
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" className="size-4 accent-blue-600" checked={automatic}
            onChange={event => onAutomaticChange(event.target.checked)} /> تجهيز العمل دون اتصال تلقائيًا
        </label>
        <p className="pb-3 text-xs text-slate-600">أوقف التجهيز التلقائي على المتصفح المشترك. تظل المسودات المشفّرة محفوظة.</p>
      </details>}
      {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
      {status && <p role="status" className="rounded-lg bg-blue-50 p-3 text-sm text-blue-900">{status}</p>}
      {syncing && <p role="status" className="text-sm">جارٍ مزامنة الإنجازات…</p>}
      {!vault && readiness === 'unavailable' && <p role="status" className="text-sm text-slate-600">تعذّر فتح أو تجهيز مساحة الجهاز تلقائيًا. يمكنك المحاولة من هنا أثناء الاتصال.</p>}
      {!vault && preparing && <p role="status" className="text-sm text-slate-600">جارٍ فتح مساحة الجهاز…</p>}
      {!vault && !preparing && prepared !== undefined && (canOpen ?
        <form onSubmit={open} className="grid gap-3 rounded-lg border border-slate-200 bg-white p-4">
          {!prepared && <fieldset disabled={busy} className="grid gap-2">
            <legend className="mb-2 text-sm font-semibold">حماية سجل العمل على الجهاز</legend>
            <label className="flex min-h-11 items-start gap-2 rounded-lg border border-slate-200 p-3 text-sm">
              <input className="mt-1" type="radio" name="work-log-protection" checked={protectionMode === 'device'}
                aria-labelledby="work-log-device-label" aria-describedby="work-log-device-help" onChange={() => { setProtectionMode('device'); setSecret(''); }} />
              <span><strong id="work-log-device-label">حماية على هذا الجهاز</strong>
                <span id="work-log-device-help" className="block text-slate-600">لجهازك ومتصفحك الخاصَّين. يُنشئ مدار مفتاح تشفير عشوائيًا في المتصفح. تفتح جلسة حسابك الصالحة السجل بلا عبارة مرور إضافية. اختر عبارة مرور إذا كنت تشارك الجهاز أو المتصفح.</span>
              </span>
            </label>
            <label className="flex min-h-11 items-start gap-2 rounded-lg border border-slate-200 p-3 text-sm">
              <input className="mt-1" type="radio" name="work-log-protection" checked={protectionMode === 'passphrase'}
                aria-labelledby="work-log-passphrase-label" aria-describedby="work-log-passphrase-help" onChange={() => setProtectionMode('passphrase')} />
              <span><strong id="work-log-passphrase-label">عبارة مرور منفصلة</strong>
                <span id="work-log-passphrase-help" className="block text-slate-600">أنسب للجهاز المشترك. احفظ عبارة من 8 أحرف على الأقل لإعادة فتح السجل بعد قفله أو إعادة تحميل التطبيق.</span>
              </span>
            </label>
          </fieldset>}
          {prepared && <p className="text-sm">{needsSecret
            ? 'افتح النسخة المشفّرة بكلمة الفتح التي اخترتها لهذا الجهاز.'
            : 'افتح نسختك المشفّرة باستخدام جلسة مدار على هذا الجهاز.'}</p>}
          {needsSecret && <label className="grid gap-1 text-sm font-semibold">كلمة فتح السجل
            <input className={input} type="password" autoComplete={prepared ? 'current-password' : 'new-password'}
              required minLength={8} maxLength={128} value={secret} onChange={event => setSecret(event.target.value)} />
          </label>}
          <button type="submit" disabled={busy} className={primary}>{prepared ? 'فتح السجل' : 'تجهيز السجل'}</button>
        </form> : <p>{prepared
          ? 'سجّل الدخول إلى حساب صاحب السجل أثناء الاتصال لفتح النسخة المحمية على هذا الجهاز.'
          : 'افتح سجل العمل من حسابك أثناء الاتصال لتجهيز نسخة هذا الجهاز.'}</p>)}
      {vault && <FilterTabs<OfflinePersonalTab> active={tab} onChange={value => void leave(() => {
        if (value !== tab) setDraft(undefined);
        setTab(value);
      })} label="أقسام العمل دون اتصال" tabs={tabs.map(item => item.id === 'sync' && syncCount ? {
        ...item, count: syncCount,
      } : item)} />}
      {vault && tab === 'sync' && <section aria-label="مزامنة الإنجازات" className="grid gap-3 rounded-lg border border-slate-200 bg-white p-3 sm:p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-bold">مزامنة الإنجازات</h2>
            <p className="text-sm text-slate-700">{waiting} بانتظار الإرسال · {review} تحتاج إلى مراجعة · {items.length - waiting - review} مسودات</p>
          </div>
          {needsSync && <button type="button" disabled={!canVerify || busy || syncing} className={secondary}
            onClick={() => setSyncAttempt(attempt => attempt + 1)}>مزامنة الإنجازات الآن</button>}
        </div>
        {needsSync && !canVerify && <p className="text-sm text-slate-600">{isOnline ? 'سجّل الدخول إلى حسابك لتأكيد الحفظ على الخادم.' : 'تُرسل الإنجازات الجاهزة عند عودة الاتصال.'}</p>}
        {items.length > 0 ? queueRows : <p className="text-sm text-slate-600">لا توجد إنجازات محلية تنتظر الإرسال أو المراجعة.</p>}
      </section>}
      {vault && <FormPageScope rootId={offlineFormRoot}><OfflinePersonalPanel key={JSON.stringify([vault.profile.userId, vault.profile.dbId])}
        vault={vault} tab={tab} visible={visible} canSync={canVerify} isOnline={isOnline} onPending={setPendingPersonal}
        onReadiness={setSnapshotReadiness}
        onOpenNotes={() => void leave(() => { setDraft(undefined); setTab('notes'); })} /></FormPageScope>}
      {vault && tab === 'achievements' && !configuration?.templates.length && <p className="text-sm text-slate-600">لا توجد نماذج سجل عمل مهيأة لهذا الحساب.</p>}
      {vault && tab === 'achievements' && !draft ? <>
        {!!configuration?.templates.length && <button type="button" className={primary} onClick={begin}>تسجيل إنجاز</button>}
        <section aria-label="الإنجازات على الجهاز" className="grid gap-2">
          <h2 className="font-bold">الإنجازات على الجهاز ({items.length})</h2>
          {!items.length && <p className="text-sm text-slate-600">لا توجد إنجازات تنتظر الحفظ على الخادم.</p>}
          {items.length > 0 && queueRows}
        </section>
        <div className="flex flex-wrap gap-2">
          {!vault.device && <button className={secondary} type="button" disabled={busy || syncing}
            onClick={lockVault}>قفل السجل</button>}
          {!items.length && <button className={secondary} type="button" disabled={busy || syncing || !!pendingPersonal}
            onClick={() => void removeVault()}>حذف النسخة من هذا الجهاز</button>}
        </div>
      </> : null}
      {vault && tab === 'achievements' && draft && configuration && <form noValidate onSubmit={save} className="grid gap-4 rounded-xl border border-slate-200 bg-white p-4">
        <h2 ref={formTitle} tabIndex={-1} className="text-base font-bold">{draft.error ? 'مراجعة الإنجاز' : 'تسجيل إنجاز'}</h2>
        {draft.error && <p className="text-sm text-rose-800">{draft.error}</p>}
        <label className="grid gap-1 text-sm font-bold">تاريخ العمل
          <GregorianDateField className={input} type="date" value={draft.workDate} onChange={event => {
            setChanged(true); setDraft({ ...draft, workDate: event.target.value });
          }} />
        </label>
        <label className="grid gap-1 text-sm font-bold">نوع الإنجاز
          <select className={input} value={draft.templateId} onChange={event => {
            setChanged(true); setDraft({ ...draft, templateId: event.target.value, values: {} });
          }}>
            {!template && <option value={draft.templateId}>نموذج أُوقف · اختر نموذجًا متاحًا</option>}
            {configuration.templates.map(template => <option key={template.id} value={template.id}>{template.title}</option>)}
          </select>
        </label>
        {template && <WorkLogFormFields template={template} values={draft.values} workDate={draft.workDate}
          today={stationWall(Date.now(), vault.profile.timeZone).date} offline={!isOnline || !currentUserId} offlineReferences={vault.profile.offlineReferences}
          onChange={(fieldId, value) => {
            setChanged(true); setDraft({ ...draft, values: patchWorkLogValues(template, draft.values, fieldId, value) });
          }} />}
        <FormSaveBar status={busy ? 'جارٍ الحفظ على هذا الجهاز…' : changed ? 'تغييرات غير محفوظة على الجهاز' : undefined}>
          <button className={secondary} type="button" disabled={busy} onClick={() => void leave(() => setDraft(undefined))}>إلغاء الإدخال</button>
          <button className={primary} type="submit" disabled={busy || syncing}>حفظ الإنجاز على الجهاز</button>
        </FormSaveBar>
      </form>}
    </div>
    <div id={offlineFormRoot} />
  </section>;
}
