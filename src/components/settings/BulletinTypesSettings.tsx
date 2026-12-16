import { useRef, useState } from 'react';
import { ListOrdered, Pencil, Plus } from 'lucide-react';
import { GraphicTemplateFields } from './GraphicTemplateFields';
import { GRAPHIC_FIELD_PRESETS, type GraphicKindDefinition } from '../../shared/bulletins';
import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { RbacService } from '../../services/rbacService';
import { confirmDialog, promptDialog } from '../../services/dialogs';
import { airStories, storyTiming } from '../../shared/bulletins';
import { readSettingsWorkImpact } from '../../services/settingsWorkImpact';
import { newId } from '../../shared/ids';
import { storyFlagsOf, type StoryFlag } from '../../shared/storyFlags';
import { bulletinGraphicKindsOf, bulletinKindsOf, bulletinTypeSettingsError, type BulletinTypeSettings, type GraphicKind } from '../../shared/bulletins';
import { SINGLETON_ID } from '../../shared/collections';
import { BulletinStoryTerminology } from './BulletinStoryTerminology';
import { SettingsDiscardButton } from './SettingsDiscardButton';

const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 sm:min-h-9';

export function BulletinTypesSettings() {
  useLiveData(['settings', 'bulletinStories']);
  const [alternatives, setAlternatives] = useState<Record<string, string>>({});
  const stories = apiService.getBulletinStories();
  const settings = apiService.getSettings();
  const canEdit = RbacService.hasPermission(apiService.getCurrentUser(), 'system.settings');
  const [name, setName] = useState('');
  const [graphicName, setGraphicName] = useState('');
  const [flagName, setFlagName] = useState('');
  const [graphicBase, setGraphicBase] = useState<GraphicKind>('STRAP');
  const [fields, setFields] = useState<string[]>([]);
  const [editing, setEditing] = useState<GraphicKindDefinition>();
  const graphicInput = useRef<HTMLInputElement>(null);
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
      const patch = build();
      const current = apiService.getSettings();
      const invalid = bulletinTypeSettingsError({ ...current, ...patch }, current);
      if (invalid) throw new Error(invalid);
      apiService.saveSettings(patch);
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

  const graphics = bulletinGraphicKindsOf(settings);
  const flags = storyFlagsOf(settings);
  const updateFlag = (flag: StoryFlag, patch: Partial<Pick<StoryFlag, 'archived' | 'name' | 'replacementId'>>) => {
    const latest = storyFlagsOf(apiService.getSettings());
    const current = latest.find(item => item.id === flag.id);
    if (!current || current.name !== flag.name || current.archived !== flag.archived || current.replacementId !== flag.replacementId) {
      throw new Error('تغيّرت الحالة أثناء المراجعة. راجع الاسم الحالي ثم أعد المحاولة.');
    }
    return { bulletinStoryFlags: latest.map(item => item.id === flag.id ? { ...item, ...patch }
      : patch.archived && item.replacementId === flag.id ? { ...item, replacementId: patch.replacementId } : item) };
  };
  const bases = graphics.filter(kind => kind.id === kind.base);
  const clearGraphic = () => { setGraphicName(''); setGraphicBase('STRAP'); setFields([]); setEditing(undefined); };
  const graphicDirty = !!editing || !!graphicName || graphicBase !== 'STRAP' || fields.length > 0;
  const updateGraphic = (id: string, patch: { name?: string; archived?: boolean; fields?: string[] }) => ({
    bulletinGraphicKinds: (apiService.getSettings().bulletinGraphicKinds || []).map(kind => kind.id === id ? { ...kind, ...patch } : kind),
  });
  const groups = [
    { title: 'أنواع النشرات', rows: bulletinKindsOf(settings).map(kind => ({
      ...kind, change: (name: string) => ({ bulletinKinds: bulletinKindsOf(apiService.getSettings()).map(item => item.id === kind.id ? { ...item, name } : item) }),
    })) },
    { title: 'أنواع القصص والفقرات', rows: [] },
    { title: 'الشارات والجرافيك', rows: graphics.map(kind => ({
      ...kind, change: (name: string) => kind.id === kind.base
        ? { bulletinGraphicLabels: { ...apiService.getSettings().bulletinGraphicLabels, [kind.base]: name } }
        : updateGraphic(kind.id, { name }),
    })) },
  ];

  return <div className="min-w-0 space-y-5">
    <section aria-label="حالات التحرير للأخبار والبرامج" className="min-w-0 space-y-2.5">
      <h2 className="text-base font-bold text-slate-900">حالات التحرير للأخبار والبرامج</h2>
      <p className="text-sm text-slate-600">تظهر الحالات في الأخبار وفقرات النشرة والبرامج دون تغيير مسار الاعتماد. تبقى الحالة المؤرشفة على المواد السابقة وتختفي من خيارات الإضافة.</p>
      {canEdit && <form className="flex flex-wrap items-end gap-2" onSubmit={async event => {
        event.preventDefault();
        if (!flagName.trim()) return;
        setFeedbackGroup(-1);
        const saved = await change(() => ({
          bulletinStoryFlags: [...storyFlagsOf(apiService.getSettings()), { id: newId('bflag'), name: flagName.trim() }],
        }), 'أُضيفت الحالة التحريرية.');
        if (saved) setFlagName('');
      }}>
        <label className="grid min-w-0 grow basis-52 gap-1 text-sm">اسم الحالة التحريرية
          <input required maxLength={80} value={flagName} disabled={busy} onChange={event => setFlagName(event.target.value)}
            className="min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-slate-900" />
        </label>
        <button type="submit" disabled={busy || !flagName.trim()} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-600 px-3 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50">
          <Plus size={16} aria-hidden /> إضافة حالة
        </button>
      </form>}
      {feedbackGroup === -1 && message && <p role={message.error ? 'alert' : 'status'}
        className={message.error ? 'text-sm text-rose-700' : 'text-sm text-emerald-800'}>{message.text}</p>}
      <ul className="divide-y divide-slate-200 border-y border-slate-200">
        {flags.map(flag => {
          const linked = stories.filter(story => !story.deletedAt && story.editorialFlagId === flag.id);
          const seconds = airStories(linked).reduce((sum, story) => sum + storyTiming(story).total, 0);
          const impact = linked.length + ' فقرة · بانتظار الاعتماد ' + linked.filter(story => story.status === 'READY').length + ' · زمن البث ' + seconds + ' ث';
          return <li key={flag.id} className="flex min-w-0 flex-wrap items-center gap-2 py-1.5 text-sm">
          <span className="min-w-0 grow basis-32 [overflow-wrap:anywhere]">{flag.name}{flag.archived && ' · مؤرشفة'}</span>
          <span className="text-xs text-slate-600">{impact} في الفقرات المحمّلة</span>
          {flag.archived && flag.replacementId && <span>البديل · {flags.find(candidate => candidate.id === flag.replacementId)?.name}</span>}
          {canEdit && !flag.archived && <select aria-label={'بديل ' + flag.name} className={button} value={alternatives[flag.id] ?? ''}
            onChange={event => setAlternatives({ ...alternatives, [flag.id]: event.target.value })}>
            <option value="">دون بديل</option>
            {flags.filter(candidate => !candidate.archived && candidate.id !== flag.id).map(candidate =>
              <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
          </select>}
          {canEdit && <>
            <button type="button" disabled={busy} className={button} aria-label={'تعديل حالة ' + flag.name} onClick={() => {
              setFeedbackGroup(-1);
              void edit(flag.name, 'تعديل اسم الحالة التحريرية', name => updateFlag(flag, { name }));
            }}><Pencil size={15} aria-hidden /> تعديل</button>
            <button type="button" disabled={busy} className={button}
              aria-label={(flag.archived ? 'استعادة حالة ' : 'أرشفة حالة ') + flag.name} onClick={async () => {
                setFeedbackGroup(-1);
                if (!flag.archived) {
                  if (inProgress.current) return;
                  inProgress.current = true;
                  setBusy(true);
                  try {
                    const snapshot = (await readSettingsWorkImpact()).flags.find(row => row.id === flag.id);
                    if (snapshot && !await confirmDialog(`${snapshot.count} فقرة · بانتظار الاعتماد ${snapshot.ready} · زمن البث ${snapshot.seconds} ث. تحتفظ الفقرات بحالتها وتوقيتها. البديل اقتراح في المحرّر. متابعة؟`)) return;
                  } catch {
                    setMessage({ error: true, text: 'تعذّر جلب أثر الحالة. أعد المحاولة قبل الأرشفة.' });
                    return;
                  } finally { inProgress.current = false; setBusy(false); }
                }
                void change(() => updateFlag(flag, { archived: !flag.archived, replacementId: flag.archived ? undefined : alternatives[flag.id] || undefined }),
                  flag.archived ? 'استُعيدت الحالة التحريرية.' : 'أُرشفت الحالة التحريرية.');
              }}>{flag.archived ? 'استعادة' : 'أرشفة'}</button>
          </>}
        </li>; })}
      </ul>
    </section>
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
      {index === 2 && <>
        <p className="text-sm text-slate-600">اختر قالبًا لتخصيصه أو أنشئ شارة جديدة. يحدد النوع الأساسي طريقة إرسالها إلى نظام الجرافيك.</p>
        {canEdit && <form className="grid min-w-0 gap-3 sm:grid-cols-2" onSubmit={async event => {
          event.preventDefault();
          if (!graphicName.trim()) return;
          setFeedbackGroup(index);
          const added = await change(() => {
            const latest = apiService.getSettings();
            const name = graphicName.trim();
            const labels = fields.length ? fields.map(f=>f.trim()) : undefined;
            if (labels?.some(f=>!f)) throw new Error('أدخل اسمًا لكل حقل أو أزل الحقل الفارغ.');
            if (!editing) return { bulletinGraphicKinds: [...(latest.bulletinGraphicKinds || []),
              { id: newId('bgk'), name, base: graphicBase, fields: labels }] };
            const current = bulletinGraphicKindsOf(latest).find(k=>k.id===editing.id);
            if (!current || current.name!==editing.name || current.archived!==editing.archived ||
              JSON.stringify(current.fields)!==JSON.stringify(editing.fields)) {
              throw new Error('تغيّر القالب أثناء التعديل. ألغِ التعديل وافتح النسخة الحالية.');
            }
            if (editing.id !== editing.base) return updateGraphic(editing.id,{ name, fields:labels });
            const next = {...latest.bulletinGraphicFields};
            if (labels) next[editing.base]=labels;
            else delete next[editing.base];
            return { bulletinGraphicFields:next, bulletinGraphicLabels:{...latest.bulletinGraphicLabels,[editing.base]:name} };
          }, editing ? 'حُفظ قالب الشارة.' : 'أُضيفت الشارة إلى محرّر القصة.');
          if (added) clearGraphic();
        }}>
          {!editing && <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
            <span className="text-xs font-semibold text-slate-600">ابدأ من قالب</span>
            {GRAPHIC_FIELD_PRESETS.map(preset=><button type="button" key={preset.name} className={button}
              disabled={busy} onClick={async ()=>{
                if (graphicDirty && !await confirmDialog('استبدال مسودة الشارة الحالية بحقول القالب؟')) return;
                setGraphicName(preset.name); setGraphicBase(preset.base); setFields([...preset.fields]); setMessage(undefined);
                graphicInput.current?.focus();
              }}>{preset.name}</button>)}
          </div>}
          <label className="grid min-w-0 gap-1 text-sm">اسم الشارة
            <input ref={graphicInput} required maxLength={80} disabled={busy} value={graphicName} onChange={event => setGraphicName(event.target.value)}
              className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-slate-900" />
          </label>
          <label className="grid min-w-0 gap-1 text-sm">نوع الشارة الأساسي
            <select disabled={busy || !!editing} value={graphicBase} onChange={event => setGraphicBase(event.target.value as GraphicKind)}
              className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-slate-900">
              {bases.map(kind => <option key={kind.id} value={kind.id}>{kind.name}</option>)}
            </select>
          </label>
          <GraphicTemplateFields fields={fields} change={next=>{setFields(next); setMessage(undefined);}} busy={busy} />
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <button type="submit" disabled={busy || !graphicName.trim()} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-600 px-3 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50">
              {editing ? 'حفظ قالب الشارة' : <><Plus size={16} aria-hidden /> إضافة شارة</>}
            </button>
            <SettingsDiscardButton disabled={busy || !graphicDirty} label={editing ? 'إلغاء تعديل الشارة' : 'إلغاء إضافة الشارة'}
              onDiscard={() => { clearGraphic(); setMessage(undefined); }} />
          </div>
        </form>}
      </>}
      {feedbackGroup === index && message && <p role={message.error ? 'alert' : 'status'} className={message.error ? 'text-sm text-rose-700' : 'text-sm text-emerald-800'}>{message.text}</p>}
      {index === 1 ? <BulletinStoryTerminology settings={settings} busy={busy} canEdit={canEdit}
        save={(build, success) => { setFeedbackGroup(index); return change(build, success); }} /> :
      <ul className="divide-y divide-slate-200 border-y border-slate-200">
        {group.rows.map(row => <li className="flex min-w-0 items-center justify-between gap-2 py-1.5" key={row.id}>
          <div className="min-w-0 flex-1 break-words text-sm">
            {row.name}
            {'base' in row && row.fields?.length ? <p className="text-xs text-slate-600">{row.fields.join(' · ')}</p> : null}
            {'base' in row && row.base !== row.id && <p className="text-xs text-slate-600">
              {bases.find(base => base.id === row.base)?.name}{row.archived && ' · مؤرشفة'}
            </p>}
          </div>
          {canEdit && 'base' in row && <button type="button" className={button} disabled={busy} title="تعديل القالب والحقول"
            aria-label={'حقول شارة ' + row.name} onClick={async ()=>{
              if (graphicDirty && !await confirmDialog('تجاهل مسودة الشارة وفتح القالب المحدد؟')) return;
              setEditing(row); setGraphicName(row.name); setGraphicBase(row.base); setFields([...(row.fields ?? [])]);
              setMessage(undefined); graphicInput.current?.focus();
            }}><ListOrdered size={16} aria-hidden /><span className="hidden sm:inline">الحقول</span></button>}
          {canEdit && 'base' in row && row.id !== row.base && <button type="button" className={button} disabled={busy || editing?.id===row.id}
            aria-label={(row.archived ? 'استعادة ' : 'أرشفة ') + row.name} onClick={() => {
              setFeedbackGroup(index);
              void change(() => updateGraphic(row.id, { archived: !row.archived }), row.archived ? 'استُعيدت الشارة' : 'أُرشفت الشارة');
            }}>{row.archived ? 'استعادة' : 'أرشفة'}</button>}
          {canEdit && <button type="button" className={button} disabled={busy}
            title={'تعديل ' + row.name} aria-label={'تعديل ' + row.name}
            onClick={() => { setFeedbackGroup(index); void edit(row.name, 'تعديل الاسم الظاهر', row.change); }}><Pencil size={15} aria-hidden /></button>}
        </li>)}
      </ul>}
    </section>)}
  </div>;
}
