import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { stationWall } from '../../shared/stationTime';
import { patchWorkLogValues, workLogDateError, workLogEntriesError, workLogFieldVisible } from '../../shared/workLogBatch';
import {
  hasOfflineWorkLog, listOfflineAchievements, prepareOfflineWorkLog, saveOfflineAchievement,
  removeEmptyWorkLogVault, syncOfflineAchievements, unlockOfflineWorkLog, type OfflineAchievement, type OfflineWorkLogVault,
} from '../../services/offlineWorkLog';
import { WorkLogFormFields } from './WorkLogFormFields';
import { FormSaveBar } from '../common/FormSaveBar';
import { notify } from '../../services/notify';
import { confirmDialog } from '../../services/dialogs';

const input = 'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-slate-900';
const primary = 'min-h-11 rounded-lg bg-blue-700 px-4 text-sm font-bold text-white hover:bg-blue-800 disabled:opacity-50';
const secondary = 'min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50';

export function OfflineWorkLog({ currentUserId, visible, close }: { currentUserId?: string; visible: boolean; close: () => void }) {
  const { isOnline } = useOnlineStatus();
  const [prepared, setPrepared] = useState<boolean>();
  const [secret, setSecret] = useState('');
  const [unlocked, setVault] = useState<OfflineWorkLogVault>();
  const vault = currentUserId && currentUserId !== unlocked?.profile.userId ? undefined : unlocked;
  const [items, setItems] = useState<OfflineAchievement[]>([]);
  const [draft, setDraft] = useState<OfflineAchievement>();
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const inFlight = useRef(false);
  const screenRef = useRef<HTMLElement>(null);
  const panelVisible = useRef(visible);
  panelVisible.current = visible;
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const needsSync = items.some(item => item.ready && !item.error);
  const configuration = vault?.profile.configuration;
  useUnsavedChangesGuard(changed);

  useEffect(() => {
    if (visible) screenRef.current?.focus({ preventScroll: true });
  }, [visible]);
  useEffect(() => {
    if (unlocked && !vault) {
      setVault(undefined);
      setDraft(undefined);
      setChanged(false);
      setItems([]);
    }
  }, [unlocked, vault]);
  useEffect(() => {
    void hasOfflineWorkLog().then(setPrepared).catch(() => setError('التخزين المحلي غير متاح على هذا الجهاز.'));
  }, []);

  useEffect(() => {
    if (!vault || !isOnline || !needsSync) return;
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
        if (!stopped) setSyncing(false);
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
  }, [isOnline, needsSync, vault]);

  const open = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || (!prepared && (!isOnline || !currentUserId))) return;
    setBusy(true);
    setError('');
    try {
      const unlocked = prepared ? await unlockOfflineWorkLog(secret, currentUserId) : await prepareOfflineWorkLog(secret, currentUserId!);
      setItems(await listOfflineAchievements(unlocked));
      setVault(unlocked);
      setSecret('');
    } catch (error) {
      setError(prepared ? 'تعذّر فتح السجل. تحقق من كلمة الفتح والحساب.' : error instanceof Error ? error.message : 'تعذّر تجهيز السجل.');
    } finally { setBusy(false); }
  };

  const begin = () => {
    if (!vault) return;
    setDraft({ id: crypto.randomUUID(), templateId: vault.profile.configuration.templates[0].id,
      workDate: stationWall(Date.now(), vault.profile.timeZone).date, values: {}, ready: false });
    setChanged(false);
    setStatus('');
  };

  const template = configuration?.templates.find(item => item.id === draft?.templateId);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft || !vault || busy || inFlight.current) return;
    setError('');
    setBusy(true);
    const values = Object.fromEntries((template?.fields ?? []).flatMap(field => {
      if (field.managerOnly || field.kind === 'duration' || !workLogFieldVisible(field, draft.values)) return [];
      const value = draft.values[field.id] ?? (field.kind === 'checkbox' ? false : undefined);
      return value === undefined ? [] : [[field.id, value]];
    }));
    const problem = workLogDateError(draft.workDate, vault.profile.configuration.graceDays, vault.profile.timeZone, new Date()) ||
      workLogEntriesError([{ ...draft, values }], vault.profile.configuration.templates);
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

  const removeVault = async () => {
    if (busy || syncing || items.length || !await confirmDialog({
      title: 'حذف نسخة الجهاز', message: 'ستحتاج إلى تجهيز سجل العمل من جديد أثناء الاتصال.',
      confirmLabel: 'حذف نسخة الجهاز', danger: true,
    })) return;
    setBusy(true);
    try {
      await removeEmptyWorkLogVault();
      setVault(undefined);
      setPrepared(false);
      setStatus('حُذفت النسخة المحلية من هذا الجهاز.');
    } catch {
      setError('تعذّر حذف النسخة. تحقق من عدم وجود مسودات في نافذة أخرى.');
    } finally { setBusy(false); }
  };

  return <main ref={screenRef} tabIndex={-1} dir="rtl" className="h-dvh overflow-y-auto bg-slate-50 text-slate-900">
    <div className="mx-auto grid min-w-0 max-w-2xl gap-4 p-4 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div><h1 className="text-xl font-bold">سجل العمل دون اتصال</h1>
          <p className="text-xs text-slate-600">{isOnline ? 'متصل بالشبكة' : 'غير متصل · الحفظ على هذا الجهاز'}</p></div>
        <button type="button" className={secondary} onClick={() => void leave(close)}>العودة إلى مدار</button>
      </header>
      {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
      {status && <p role="status" className="rounded-lg bg-blue-50 p-3 text-sm text-blue-900">{status}</p>}
      {syncing && <p role="status" className="text-sm">جارٍ مزامنة الإنجازات…</p>}
      {!vault && prepared !== undefined && (prepared || currentUserId && isOnline ?
        <form onSubmit={open} className="grid gap-3 rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-sm">{prepared ? 'افتح النسخة المشفّرة بكلمة الفتح التي اخترتها لهذا الجهاز.'
            : 'احفظ نماذج قسمك على جهاز خاص. اختر كلمة فتح من 8 أحرف على الأقل، واستخدمها عند فتح السجل دون اتصال.'}</p>
          <label className="grid gap-1 text-sm font-semibold">كلمة فتح السجل
            <input className={input} type="password" autoComplete={prepared ? 'current-password' : 'new-password'}
              required minLength={8} maxLength={128} value={secret} onChange={event => setSecret(event.target.value)} />
          </label>
          <button type="submit" disabled={busy} className={primary}>{prepared ? 'فتح السجل' : 'تجهيز السجل'}</button>
        </form> : <p>افتح سجل العمل من حسابك أثناء الاتصال لتجهيز نسخة هذا الجهاز.</p>)}
      {vault && configuration && !draft && <>
        <button type="button" className={primary} onClick={begin}>تسجيل إنجاز</button>
        <section aria-label="الإنجازات على الجهاز" className="grid gap-2">
          <h2 className="font-bold">الإنجازات على الجهاز ({items.length})</h2>
          {!items.length && <p className="text-sm text-slate-600">لا توجد إنجازات تنتظر الحفظ على الخادم.</p>}
          {items.map(item => <article key={item.id} className="grid gap-2 rounded-lg border border-slate-200 bg-white p-3 text-sm">
            <h3 className="font-bold">{configuration.templates.find(template => template.id === item.templateId)?.title || 'إنجاز محلي'} · {item.workDate}</h3>
            <p>{item.error || (item.ready ? 'بانتظار المزامنة' : 'مسودة محلية')}</p>
            {(!item.ready || item.error) && <button type="button" disabled={syncing} className={secondary}
              onClick={() => setDraft(item)}>مراجعة الإنجاز</button>}
          </article>)}
        </section>
        {!items.length && <button className={secondary + ' justify-self-start'} type="button" disabled={busy || syncing}
          onClick={() => void removeVault()}>حذف النسخة من هذا الجهاز</button>}
      </>}
      {vault && draft && configuration && <form noValidate onSubmit={save} className="grid gap-4 rounded-xl border border-slate-200 bg-white p-4">
        <label className="grid gap-1 text-sm font-bold">تاريخ العمل
          <input className={input} type="date" value={draft.workDate} onChange={event => {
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
        {template && <WorkLogFormFields template={template} values={draft.values} offline={!isOnline || !currentUserId}
          onChange={(fieldId, value) => {
            setChanged(true); setDraft({ ...draft, values: patchWorkLogValues(template, draft.values, fieldId, value) });
          }} />}
        <FormSaveBar>
          <button className={secondary} type="button" disabled={busy} onClick={() => void leave(() => setDraft(undefined))}>رجوع</button>
          <button className={primary} type="submit" disabled={busy || syncing}>حفظ الإنجاز على الجهاز</button>
        </FormSaveBar>
      </form>}
    </div>
  </main>;
}
