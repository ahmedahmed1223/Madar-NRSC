import { useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Copy, Eye, EyeOff, ListOrdered, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { normalizeArabic } from '../../shared/search';
import { GraphicTemplateFields, type GraphicInput } from './GraphicTemplateFields';
import { editableGraphicTemplates, type GraphicKindDefinition } from '../../shared/bulletins';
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
  useLiveData(['settings', 'bulletins', 'bulletinStories']);
  const [alternatives, setAlternatives] = useState<Record<string, string>>({});
  const stories = apiService.getBulletinStories();
  const readingPaces = new Map(apiService.getBulletins().map(b => [b.id, b.readingWpm]));
  const settings = apiService.getSettings();
  const canEdit = RbacService.hasPermission(apiService.getCurrentUser(), 'system.settings');
  const [name, setName] = useState('');
  const [graphicName, setGraphicName] = useState('');
  const [graphicSearch, setGraphicSearch] = useState('');
  const [visibility, setVisibility] = useState('all');
  const [flagName, setFlagName] = useState('');
  const [graphicBase, setGraphicBase] = useState<GraphicKind>('STRAP');
  const [fields, setFields] = useState<GraphicInput[]>([]);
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
  const visibleGraphics = graphics.filter(kind=>!settings.bulletinGraphicDeleted?.includes(kind.id));
  const activeGraphics = visibleGraphics.filter(k=>!k.archived);
  const query = normalizeArabic(graphicSearch).trim();
  const filteredGraphics = visibleGraphics.filter(k=>
    (visibility==='all'||(visibility==='hidden')===!!k.archived) &&
    (!query || normalizeArabic([k.name,...(k.fields ?? [])].join(' ')).includes(query)));
  const updateGraphic = (id: string, patch: Partial<GraphicKindDefinition>) => {
    const latest = apiService.getSettings();
    const original = graphics.find(item=>item.id===id);
    const current = bulletinGraphicKindsOf(latest).find(item=>item.id===id);
    if (!current || JSON.stringify(current)!==JSON.stringify(original) || latest.bulletinGraphicDeleted?.includes(id))
      throw new Error('تغيّر القالب. راجع القائمة قبل المحاولة مجددًا.');
    const kinds = editableGraphicTemplates(latest);
    if (current.base===id && patch.archived!==undefined) {
      const archived = new Set(latest.bulletinGraphicArchivedBases);
      if (patch.archived) archived.add(current.base); else archived.delete(current.base);
      return {bulletinGraphicKinds:kinds,bulletinGraphicArchivedBases:[...archived]};
    }
    return {bulletinGraphicKinds:kinds.map(kind=>kind.id===id ? {...kind,...patch} : kind)};
  };
  const reorderGraphic = (position:number, direction:number) => {
    setFeedbackGroup(2);
    void change(()=>{
      const latest = apiService.getSettings();
      const ids = visibleGraphics.map(g=>g.id);
      if (JSON.stringify(ids)!==JSON.stringify(bulletinGraphicKindsOf(latest).filter(g=>!latest.bulletinGraphicDeleted?.includes(g.id)).map(g=>g.id))) {
        throw new Error('تغيّر ترتيب القوالب. راجع القائمة ثم أعد المحاولة.');
      }
      ids.splice(position+direction,0,...ids.splice(position,1));
      return {bulletinGraphicKinds:editableGraphicTemplates(latest),bulletinGraphicOrder:ids};
    },'حُفظ ترتيب القوالب.');
  };
  const openGraphic = async (row:GraphicKindDefinition, copy=false) => {
    if (graphicDirty && !await confirmDialog('تجاهل مسودة الشارة وفتح القالب المحدد؟')) return;
    setEditing(copy ? undefined : row);
    setGraphicName(copy ? ('نسخة من '+row.name).slice(0,80) : row.name);
    setGraphicBase(row.base);
    setFields((row.fields ?? []).map((name,i)=>({name,type:row.fieldTypes?.[i] ?? 'text'})));
    setMessage(undefined);
    graphicInput.current?.focus();
    graphicInput.current?.scrollIntoView({block:'center'});
  };
  const groups = [
    { title: 'أنواع النشرات', rows: bulletinKindsOf(settings).map(kind => ({
      ...kind, change: (name: string) => ({ bulletinKinds: bulletinKindsOf(apiService.getSettings()).map(item => item.id === kind.id ? { ...item, name } : item) }),
    })) },
    { title: 'أنواع القصص والفقرات', rows: [] },
    { title: 'الشارات والجرافيك', rows: filteredGraphics.map(kind => ({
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
          const seconds = airStories(linked).reduce((sum, story) => sum + storyTiming(story, readingPaces.get(story.bulletinId)).total, 0);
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
        <p className="text-sm text-slate-600">يظهر أول قالب نشط عند إضافة شارة إلى القصة. يمكنك إخفاء القالب دون مساس بالقصص السابقة.</p>
        {canEdit && <form className="grid min-w-0 gap-3 rounded-xl border border-slate-200 bg-white p-3 sm:grid-cols-2 sm:p-4" onSubmit={async event => {
          event.preventDefault();
          if (!graphicName.trim()) return;
          setFeedbackGroup(index);
          const added = await change(() => {
            const latest = apiService.getSettings();
            const name = graphicName.trim();
            const labels = fields.length ? fields.map(f=>f.name.trim()) : undefined;
            const fieldTypes = fields.some(f=>f.type!=='text') ? fields.map(f=>f.type) : undefined;
            if (labels?.some(f=>!f)) throw new Error('أدخل اسمًا لكل حقل أو أزل الحقل الفارغ.');
            if (!editing) return { bulletinGraphicKinds: [...editableGraphicTemplates(latest),
              { id: newId('bgk'), name, base: graphicBase, fields: labels, fieldTypes }] };
            const current = bulletinGraphicKindsOf(latest).find(k=>k.id===editing.id);
            if (!current || current.name!==editing.name || current.archived!==editing.archived ||
              latest.bulletinGraphicDeleted?.includes(editing.id) || JSON.stringify(current.fieldTypes)!==JSON.stringify(editing.fieldTypes) ||
              JSON.stringify(current.fields)!==JSON.stringify(editing.fields)) {
              throw new Error('تغيّر القالب أثناء التعديل. ألغِ التعديل وافتح النسخة الحالية.');
            }
            if (editing.id !== editing.base) return updateGraphic(editing.id,{ name, fields:labels, fieldTypes });
            const next = {...latest.bulletinGraphicFields};
            if (labels) next[editing.base]=labels;
            else delete next[editing.base];
            const types = {...latest.bulletinGraphicFieldTypes};
            if (fieldTypes) types[editing.base]=fieldTypes; else delete types[editing.base];
            return { bulletinGraphicKinds:editableGraphicTemplates(latest),bulletinGraphicFields:next,bulletinGraphicFieldTypes:types, bulletinGraphicLabels:{...latest.bulletinGraphicLabels,[editing.base]:name} };
          }, editing ? 'حُفظ قالب الشارة.' : 'أُضيفت الشارة إلى محرّر القصة.');
          if (added) { clearGraphic(); setGraphicSearch(''); setVisibility('all'); }
        }}>
          <h3 className="flex min-w-0 items-center gap-2 text-sm font-bold text-slate-900 sm:col-span-2">
            {editing ? <Pencil size={16}/> : <Plus size={16}/>}
            <span className="break-words">{editing ? 'تعديل قالب «'+editing.name+'»' : 'قالب جديد'}</span>
          </h3>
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
          <div className="flex flex-wrap gap-2 border-t border-slate-200 pt-3 sm:col-span-2">
            <button type="submit" disabled={busy || !graphicName.trim()} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-600 px-3 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50">
              {editing ? 'حفظ قالب الشارة' : <><Plus size={16} aria-hidden /> إضافة شارة</>}
            </button>
            <SettingsDiscardButton disabled={busy || !graphicDirty} label={editing ? 'إلغاء تعديل الشارة' : 'إلغاء إضافة الشارة'}
              onDiscard={() => { clearGraphic(); setMessage(undefined); }} />
          </div>
        </form>}
      </>}
      {feedbackGroup === index && message && <p role={message.error ? 'alert' : 'status'} className={message.error ? 'text-sm text-rose-700' : 'text-sm text-emerald-800'}>{message.text}</p>}
      {index===2 && <div className="flex min-w-0 flex-wrap items-center gap-2 pt-2">
        <h3 className="text-sm font-bold text-slate-900">القوالب ({filteredGraphics.length})</h3>
        <label className="flex min-w-0 grow basis-48 items-center gap-2 rounded-lg border border-slate-300 bg-white px-2 text-slate-600 focus-within:ring-2 focus-within:ring-blue-600">
          <Search size={16} aria-hidden/>
          <input type="search" aria-label="بحث باسم القالب أو الحقل" placeholder="ابحث باسم القالب أو الحقل" value={graphicSearch}
            onChange={event=>setGraphicSearch(event.target.value)} className="min-h-11 min-w-0 flex-1 bg-transparent text-sm text-slate-900 outline-none sm:min-h-9"/>
        </label>
        <select aria-label="عرض القوالب حسب الحالة" className="min-h-11 rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-800 sm:min-h-9"
          value={visibility} onChange={e=>setVisibility(e.target.value)}>
          <option value="all">الكل</option><option value="active">نشطة ({activeGraphics.length})</option>
          <option value="hidden">مخفية ({visibleGraphics.length-activeGraphics.length})</option>
        </select>
        {!filteredGraphics.length && <p className="w-full text-sm text-slate-600">لا توجد قوالب مطابقة.</p>}
      </div>}
      {index === 1 ? <BulletinStoryTerminology settings={settings} busy={busy} canEdit={canEdit}
        save={(build, success) => { setFeedbackGroup(index); return change(build, success); }} /> :
      <ul className="divide-y divide-slate-200 border-y border-slate-200">
        {group.rows.map(row => <li className={'flex min-w-0 flex-wrap items-center justify-between gap-2 py-2 '+(editing?.id===row.id?'bg-blue-50':'')} key={row.id}>
          <div className="min-w-0 flex-1 break-words text-sm">
            <span className="font-semibold text-slate-900">{row.name}</span>
            {'base' in row && <span className={'ms-2 text-xs font-semibold '+(row.archived?'text-slate-600':'text-emerald-800')}>
              {row.archived?'مخفي':activeGraphics[0]?.id===row.id?'افتراضي':'نشط'}
            </span>}
            {'base' in row && row.fields?.length ? <p className="text-xs text-slate-600">{row.fields.join(' · ')}</p> : null}
            {'base' in row && <p className="text-xs text-slate-600">
              {row.base===row.id ? 'قالب أساسي' : bases.find(base => base.id === row.base)?.name}
            </p>}
          </div>
          {canEdit && 'base' in row && <div className="flex w-full flex-wrap items-center gap-1 sm:w-auto">
            {([
              ['رفع قالب ',ArrowUp,!!query || visibility!=='all' || visibleGraphics[0]?.id===row.id,()=>reorderGraphic(visibleGraphics.findIndex(k=>k.id===row.id),-1)],
              ['خفض قالب ',ArrowDown,!!query || visibility!=='all' || visibleGraphics.at(-1)?.id===row.id,()=>reorderGraphic(visibleGraphics.findIndex(k=>k.id===row.id),1)],
              ['حقول شارة ',ListOrdered,false,()=>openGraphic(row)],
              ['نسخ قالب ',Copy,false,()=>openGraphic(row,true)],
              [row.archived?'استعادة ':'أرشفة ',row.archived?Eye:EyeOff,editing?.id===row.id,()=>{
                setFeedbackGroup(index);
                void change(()=>updateGraphic(row.id,{archived:!row.archived}),row.archived?'استُعيدت الشارة':'أُرشفت الشارة');
              }],
              ['حذف قالب ',Trash2,editing?.id===row.id,async ()=>{
                if (!await confirmDialog({title:'حذف قالب '+row.name+'؟',message:'سيُحذف القالب من القائمة وتبقى الشارات السابقة في قصصها. لإخفائه مؤقتًا اختر الأرشفة.',danger:true,confirmLabel:'تأكيد الحذف'})) return;
                setFeedbackGroup(index);
                await change(()=>{
                  const latest=apiService.getSettings();
                  return {...updateGraphic(row.id,{archived:true}),
                    bulletinGraphicOrder:latest.bulletinGraphicOrder?.filter(id=>id!==row.id),
                    bulletinGraphicDeleted:[...(latest.bulletinGraphicDeleted??[]),row.id]};
                },'حُذف القالب من القائمة.');
              }],
            ] as const).map(([action,Icon,disabled,run])=><button type="button" key={action}
              className={'inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg hover:bg-slate-100 disabled:opacity-35 focus-visible:ring-2 sm:min-h-9 sm:min-w-9 '+(Icon===Trash2?'ms-auto text-rose-700 sm:ms-3':Icon===ListOrdered?'border border-slate-300 px-2 text-xs font-semibold text-slate-900':'text-slate-700')}
              title={(Icon===EyeOff?'إخفاء وأرشفة ':Icon===ListOrdered?'تعديل اسم وحقول ':action)+row.name} aria-label={action+row.name} disabled={busy||disabled} onClick={()=>void run()}>
              <Icon size={16} aria-hidden/>{Icon===ListOrdered && <span className="hidden sm:inline">تعديل</span>}
            </button>)}
          </div>}
          {canEdit && !('base' in row) && <button type="button" className={button} disabled={busy}
            title={'تعديل ' + row.name} aria-label={'تعديل ' + row.name}
            onClick={() => { setFeedbackGroup(index); void edit(row.name, 'تعديل الاسم الظاهر', row.change); }}><Pencil size={15} aria-hidden /></button>}
        </li>)}
      </ul>}
    </section>)}
  </div>;
}
