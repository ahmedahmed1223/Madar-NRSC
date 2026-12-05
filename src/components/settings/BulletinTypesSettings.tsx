import { useRef, useState } from 'react';
import { Pencil, Plus } from 'lucide-react';
import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { RbacService } from '../../services/rbacService';
import { promptDialog } from '../../services/dialogs';
import { newId } from '../../shared/ids';
import { bulletinGraphicKindsOf, bulletinKindsOf, type BulletinTypeSettings } from '../../shared/bulletins';
import { SINGLETON_ID } from '../../shared/collections';
import { BulletinStoryTerminology } from './BulletinStoryTerminology';
import { SettingsDiscardButton } from './SettingsDiscardButton';

const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 sm:min-h-9';

export function BulletinTypesSettings() {
  useLiveData(['settings']);
  const settings = apiService.getSettings();
  const canEdit = RbacService.hasPermission(apiService.getCurrentUser(), 'system.settings');
  const [name, setName] = useState('');
  const [feedbackGroup, setFeedbackGroup] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string }>();
  const inProgress = useRef(false);

  async function change(build: () => BulletinTypeSettings, success: string) {
    if (!canEdit || inProgress.current) return false;
    inProgress.current = true;
    setBusy(true);
    setMessage(undefined);
    try {
      if (dataStore.hasPendingWrite('settings', SINGLETON_ID)) {
        throw new Error('انتظر تأكيد الإعدادات المحفوظة ثم أعد المحاولة');
      }
      apiService.saveSettings(build());
      const outcome = await dataStore.awaitWrite('settings', SINGLETON_ID);
      if (!outcome.ok) throw new Error(outcome.message || 'لم يؤكد الخادم حفظ الإعدادات');
      setMessage({ error: false, text: success });
      return true;
    } catch (error) {
      setMessage({ error: true, text: error instanceof Error ? error.message : 'تعذّر حفظ الإعدادات' });
      return false;
    } finally {
      inProgress.current = false;
      setBusy(false);
    }
  }

  const edit = async (current: string, label: string, build: (name: string) => BulletinTypeSettings) => {
    if (!canEdit || inProgress.current) return;
    const next = await promptDialog({
      title: label, label: 'الاسم الظاهر', defaultValue: current, required: true, confirmLabel: 'حفظ الاسم',
    });
    if (next === null || !next.trim() || next.trim() === current) return;
    await change(() => build(next.trim()), 'حُفظ الاسم المحدّث');
  };

  const groups = [
    { title: 'أنواع النشرات', rows: bulletinKindsOf(settings).map(kind => ({
      ...kind, change: (name: string) => ({ bulletinKinds: bulletinKindsOf(apiService.getSettings()).map(item => item.id === kind.id ? { ...item, name } : item) }),
    })) },
    { title: 'أنواع القصص والفقرات', rows: [] },
    { title: 'مسميات شارات الجرافيك', rows: bulletinGraphicKindsOf(settings).map(kind => ({
      ...kind, change: (name: string) => ({ bulletinGraphicLabels: { ...apiService.getSettings().bulletinGraphicLabels, [kind.id]: name } }),
    })) },
  ];

  return <div className="min-w-0 space-y-5">
    {groups.map((group, index) => <section aria-label={group.title} className="min-w-0 space-y-2.5" key={group.title}>
      <h2 className="text-base font-bold text-slate-900">{group.title}</h2>
      {index === 0 && canEdit && <form className="flex flex-wrap items-end gap-2" onSubmit={async event => {
        event.preventDefault();
        if (!name.trim()) return;
        setFeedbackGroup(index);
        const added = await change(() => ({
          bulletinKinds: [...bulletinKindsOf(apiService.getSettings()), { id: newId('bkind'), name: name.trim() }],
        }), 'أُضيف نوع النشرة. سيظهر في نماذج النشرات والقوالب.');
        if (added) setName('');
      }}>
        <label className="grid min-w-0 flex-1 gap-1 text-sm">اسم نوع النشرة
          <input required maxLength={80} value={name} onChange={event => setName(event.target.value)} disabled={busy}
            className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-slate-900" />
        </label>
        <button type="submit" disabled={busy || !name.trim()} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-600 px-3 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50">
          <Plus size={16} aria-hidden /> إضافة نوع
        </button>
        <SettingsDiscardButton disabled={busy || !name} onDiscard={() => { setName(''); setMessage(undefined); }} label="إلغاء الإضافة" />
      </form>}
      {feedbackGroup === index && message && <p role={message.error ? 'alert' : 'status'} className={message.error ? 'text-sm text-rose-700' : 'text-sm text-emerald-800'}>{message.text}</p>}
      {index === 1 ? <BulletinStoryTerminology settings={settings} busy={busy} canEdit={canEdit}
        save={(build, success) => { setFeedbackGroup(index); return change(build, success); }} /> :
      <ul className="divide-y divide-slate-200 border-y border-slate-200">
        {group.rows.map(row => <li className="flex min-w-0 items-center justify-between gap-2 py-1.5" key={row.id}>
          <div className="min-w-0 break-words text-sm">
            {row.name}
          </div>
          {canEdit && <button type="button" className={button} disabled={busy}
            title={'تعديل ' + row.name} aria-label={'تعديل ' + row.name}
            onClick={() => { setFeedbackGroup(index); void edit(row.name, 'تعديل الاسم الظاهر', row.change); }}><Pencil size={15} aria-hidden /></button>}
        </li>)}
      </ul>}
    </section>)}
  </div>;
}
