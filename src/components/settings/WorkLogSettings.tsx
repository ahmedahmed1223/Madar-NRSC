import { FormSaveBar } from '../common/FormSaveBar';
import { useEffect, useState } from 'react';
import { CopyPlus, Plus, Trash2 } from 'lucide-react';
import { useUiStyle } from '../../hooks/useUiStyle';
import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { confirmNamedChanges, describeNamedRows } from '../../services/dialogs';
import { notify } from '../../services/notify';
import { moveInArray } from '../dnd/Sortable';
import { request, type Data } from '../tasks/WorkLogPanel';
import { WORK_LOG_MAX_FIELDS } from '../../shared/workLogBatch';
import { WORK_LOG_REFERENCE_KINDS, WORK_LOG_STARTER_FAMILIES, workLogStarter, type WorkLogStarterFamily, type WorkLogConfig as Config, type WorkLogField, type WorkLogTemplate } from '../../shared/workLogTemplates';
import { WorkLogFieldLibrary } from './WorkLogFieldLibrary';
import { WorkLogReuseDialog, type WorkLogConfigScope, type WorkLogReuseMode } from './WorkLogReuseDialog';
import { GENERAL_INPUT as input } from './SettingsNav';
import { cleanOptions, editCaption, formButton, formLabel, hasOptions, OrderButtons, workLogLimit, WorkLogTemplateEditor } from './WorkLogTemplateEditor';

type Draft = { config: Config; templateId?: string };
const shell = 'min-w-0 rounded-xl border border-slate-200 bg-white';
const primary = 'min-h-11 rounded-lg bg-blue-600 px-4 font-bold text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50';

function validateField(field: WorkLogField) {
  if (!field.label.trim()) return 'أدخل اسم الحقل.';
  if ((field.kind === 'reference' || field.kind === 'referenceList') && (!field.referenceKind || !WORK_LOG_REFERENCE_KINDS.includes(field.referenceKind))) {
    return 'اختر نوع السجل للحقل «' + field.label + '».';
  }
  if (hasOptions(field)) {
    const options = cleanOptions(field);
    if (!options.length || options.length > workLogLimit || new Set(options).size !== options.length || options.some(value => value.length > 120)) {
      return 'اكتب خيارات مختلفة للحقل «' + field.label + '». الحد 30 خيارًا و120 حرفًا لكل خيار.';
    }
  }
  if (field.kind === 'duration' && (!field.durationFrom || !field.durationTo || field.durationFrom === field.durationTo)) {
    return 'اختر حقلين مختلفين لبدء وانتهاء «' + field.label + '».';
  }
  return null;
}

function validate(config: Config) {
  for (const template of config.templates) {
    if (!template.title.trim()) return { templateId: template.id, error: 'أدخل اسم النموذج.' };
    for (const field of template.fields) {
      const error = validateField(field);
      if (error) return { templateId: template.id, error };
      const lookup = (id?: string) => template.fields.find(item => item.id === id);
      if (field.kind === 'duration' && [lookup(field.durationFrom), lookup(field.durationTo)]
        .some(item => item?.kind !== 'time' || Boolean(item.managerOnly) !== Boolean(field.managerOnly))) {
        return { templateId: template.id, error: 'حقل مدة «' + field.label + '» يحتاج إلى وقتَي بدء وانتهاء ضمن نطاق التعبئة نفسه.' };
      }
      if (field.referenceScope && field.referenceDepartmentField) {
        const controller = lookup(field.referenceDepartmentField);
        if (controller?.kind !== 'reference' || controller.referenceKind !== 'department' || (controller.managerOnly && !field.managerOnly)) {
          return { templateId: template.id, error: 'اختر حقل قسم متاحًا لحقل «' + field.label + '» أو أزل الربط.' };
        }
      }
      if (field.visibleWhen) {
        const controlling = lookup(field.visibleWhen.fieldId);
        const options = controlling?.kind === 'checkbox' ? ['true'] : controlling && hasOptions(controlling) ? cleanOptions(controlling) : [];
        if (!controlling || controlling.visibleWhen || (controlling.managerOnly && !field.managerOnly) ||
          !field.visibleWhen.values.length || field.visibleWhen.values.some(value => !options.includes(value))) {
          return { templateId: template.id, error: 'راجع شرط ظهور الحقل «' + field.label + '» واختر إجابة صالحة.' };
        }
      }
    }
  }
  return null;
}

function normalizedField(field: WorkLogField, id = field.id): WorkLogField {
  return { id, label: field.label.trim(), kind: field.kind, required: Boolean(field.required),
    ...(hasOptions(field) && { options: cleanOptions(field) }),
    ...((field.kind === 'reference' || field.kind === 'referenceList') && { referenceKind: field.referenceKind }),
    ...(field.kind === 'reference' && field.allowNoReference && { allowNoReference: true }),
    ...((field.kind === 'reference' || field.kind === 'referenceList') && field.referenceScope &&
      (field.referenceKind === 'department' || field.referenceKind === 'employee') && {
        referenceScope: field.referenceScope,
        ...(field.referenceDepartmentIds?.length && { referenceDepartmentIds: field.referenceDepartmentIds }),
        ...(field.referenceKind === 'employee' && {
          ...(field.referenceDepartmentField && { referenceDepartmentField: field.referenceDepartmentField }),
          ...(field.referenceEmployeeIds?.length && { referenceEmployeeIds: field.referenceEmployeeIds }),
        }),
      }),
    ...(field.section?.trim() && { section: field.section.trim() }),
    ...(field.visibleWhen && { visibleWhen: field.visibleWhen }),
    ...(field.managerOnly && { managerOnly: true }),
    ...(field.kind === 'duration' && { durationFrom: field.durationFrom, durationTo: field.durationTo }),
    ...(field.kind === 'number' && Number.isFinite(field.min) && { min: field.min }),
    ...(field.kind === 'number' && field.whole && { whole: true }),
  };
}

function normalize(config: Config): Config {
  return { ...configValue(config), templates: config.templates.map(template => ({
    ...template, title: template.title.trim(), fields: template.fields.map(field => normalizedField(field)),
  })), ...(config.fieldPresets && { fieldPresets: config.fieldPresets.map(field => normalizedField({ ...field, referenceDepartmentField: undefined })) }) };
}

function configValue({ departmentId, graceDays, templates, requireApproval, fieldPresets }: Config): Config {
  return { departmentId, graceDays, templates, ...(requireApproval !== undefined && { requireApproval }),
    ...(fieldPresets !== undefined && { fieldPresets }) };
}

export function WorkLogSettings({ embedded = false, onDirtyChange }: { embedded?: boolean; onDirtyChange?: (dirty: boolean) => void } = {}) {
  const { isClassic } = useUiStyle();
  const [presets, setPresets] = useState<WorkLogConfigScope[] | null>(null);
  const [movements, setMovements] = useState<Data['report']['movements']>([]);
  const [scope, setScope] = useState('');
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [attempt, retry] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [reuse, setReuse] = useState<WorkLogReuseMode | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [busy, setBusy] = useState(false);
  const [starter, setStarter] = useState<WorkLogStarterFamily | ''>('');
  const preset = presets?.find(item => item.departmentId === scope);
  const draft = drafts[scope];
  const editing = draft?.config ?? preset;
  const library = editing?.fieldPresets ?? [];
  const template = editing?.templates.find(item => item.id === draft?.templateId) ?? editing?.templates[0];
  const dirty = Object.entries(drafts).some(([id, item]) => {
    const saved = presets?.find(value => value.departmentId === id);
    return saved && JSON.stringify(item.config) !== JSON.stringify(configValue(saved));
  });
  const scopeDirty = Boolean(draft && preset && JSON.stringify(draft.config) !== JSON.stringify(configValue(preset)));
  useUnsavedChangesGuard(dirty);
  useSettingsFormGuard(dirty, busy, () => {
    setDrafts({});
    setReuse(null);
    setError('');
  });
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false); }, [dirty, onDirtyChange]);

  useEffect(() => {
    let active = true;
    void request<Data>().then(value => { if (active) { setPresets(value.manageable); setMovements(value.report?.movements ?? []); } })
      .catch(err => { if (active) setLoadError(err instanceof Error ? err.message : 'تعذّر تحميل النماذج.'); });
    return () => { active = false; };
  }, [attempt]);

  function patch(config: Config, templateId = template?.id) {
    setDrafts(previous => ({ ...previous, [config.departmentId]: { config: configValue(config), templateId } }));
    setError('');
  }

  function discardScope() {
    if (!preset || busy) return;
    patch(configValue(preset));
    setReuse(null);
    setStarter('');
    setAnnouncement('أُلغيت تعديلات هذا النطاق.');
  }

  function saveFieldPreset(field: WorkLogField) {
    if (!editing || library.length >= workLogLimit || field.kind === 'duration') return;
    field = { ...field, visibleWhen: undefined, referenceDepartmentField: undefined };
    const issue = validateField(field);
    if (issue) { setError(issue); return; }
    const existing = library.some(item => JSON.stringify(normalizedField(item, '')) === JSON.stringify(normalizedField(field, '')));
    if (existing) {
      notify({ type: 'info', message: 'هذه الصيغة موجودة بالفعل في مكتبة الحقول.' });
      return;
    }
    patch({ ...editing, fieldPresets: [...library, normalizedField(field, crypto.randomUUID())] });
    notify({ type: 'info', message: 'أُضيف «' + field.label.trim() + '» إلى مسودة المكتبة. احفظ الإعدادات لإتاحته.' });
  }

  function useSavedField(field: WorkLogField) {
    if (!editing || !template || template.fields.length >= WORK_LOG_MAX_FIELDS) return;
    const id = crypto.randomUUID();
    patch({ ...editing, templates: editing.templates.map(item => item.id === template.id
      ? { ...item, fields: [...item.fields, normalizedField(field, id)] } : item) });
    setReuse(null);
    setAnnouncement('أُضيفت نسخة من الحقل «' + field.label + '» إلى النموذج.');
    requestAnimationFrame(() => document.getElementById('work-log-field-' + id)?.focus());
  }

  function addTemplate(source: WorkLogTemplate, title: string) {
    if (!editing || editing.templates.length >= workLogLimit) return;
    const id = crypto.randomUUID();
    const fieldIds = new Map(source.fields.map(field => [field.id, source.profile ? field.id : crypto.randomUUID()]));
    const fields = source.fields.map(field => normalizedField({
      ...field, ...(field.visibleWhen && { visibleWhen: { ...field.visibleWhen, fieldId: fieldIds.get(field.visibleWhen.fieldId)! } }),
      referenceDepartmentField: field.referenceDepartmentField && fieldIds.get(field.referenceDepartmentField),
      durationFrom: field.durationFrom && fieldIds.get(field.durationFrom),
      durationTo: field.durationTo && fieldIds.get(field.durationTo),
    }, fieldIds.get(field.id)!));
    patch({ ...editing, templates: [...editing.templates, { ...source, id, title, fields, titleFieldId: source.titleFieldId ? fieldIds.get(source.titleFieldId) : undefined }] }, id);
    setReuse(null);
    setStarter('');
    setAnnouncement('أُضيفت مسودة «' + title + '» في النطاق المحدد.');
    requestAnimationFrame(() => document.getElementById('work-log-template-title')?.focus());
  }

  function cloneSavedTemplate(source: WorkLogTemplate) {
    addTemplate(source, source.title.slice(0, 113).trim() + ' — نسخة');
  }

  async function save(configuration: Config) {
    const issue = validate(configuration);
    if (issue) {
      patch(configuration, issue.templateId);
      setError(issue.error);
      return;
    }
    const saved = normalize(configuration);
    setBusy(true);
    setError('');
    try {
      const previous = presets?.find(item => item.departmentId === saved.departmentId);
      const before = previous ? normalize(previous).templates : [];
      const nameTemplate = (item: WorkLogTemplate) => ({ id: item.id, name: item.title });
      const nameField = (item: WorkLogField) => ({ id: item.id, name: item.label });
      const templateReview = describeNamedRows(before.map(nameTemplate), saved.templates.map(nameTemplate), 'نموذج سجل عمل', true);
      const fieldReview = saved.templates.flatMap(item => {
        const old = before.find(entry => entry.id === item.id);
        if (!old) return [];
        const review = describeNamedRows(old.fields.map(nameField), item.fields.map(nameField), 'حقل', true);
        if (!review.changes.length) return [];
        return [{ ...review, changes: review.changes.map(change => '«' + item.title + '» · ' + change) }];
      });
      const libraryReview = describeNamedRows(
        (previous?.fieldPresets ?? []).map(nameField), (saved.fieldPresets ?? []).map(nameField), 'حقل من المكتبة',
      );
      const changes = [...templateReview.changes, ...fieldReview.flatMap(review => review.changes), ...libraryReview.changes];
      for (const old of before) {
        const next = saved.templates.find(row => row.id === old.id);
        if (JSON.stringify(old) === JSON.stringify(next)) continue;
        for (const field of next?.fields ?? []) {
          const prior = old.fields.find(item => item.id === field.id);
          if (JSON.stringify(prior?.options) !== JSON.stringify(field.options)) {
            changes.push(field.label + ' · الخيارات من ' + (prior?.options?.join('، ') || 'بلا خيارات') + ' إلى ' + (field.options?.join('، ') || 'بلا خيارات'));
          }
          if (field.kind === 'duration' && (!prior || field.durationFrom !== prior.durationFrom || field.durationTo !== prior.durationTo)) {
            changes.push(field.label + ' · تُحسب الدقائق للسجلات الجديدة فقط.');
          }
        }
      }
      const destructive = templateReview.destructive || fieldReview.some(review => review.destructive) || libraryReview.destructive;
      if (destructive) changes.push('تبقى الإنجازات المسجّلة سابقًا محفوظة.');
      if (!await confirmNamedChanges(changes, destructive)) return;
      await request('/configuration', saved, 'PUT');
      setPresets(items => items?.map(item => item.departmentId === saved.departmentId ? { ...saved, name: item.name } : item) ?? null);
      patch(saved);
      notify({ type: 'success', message: 'حُفظت إعدادات سجل العمل.' });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذّر حفظ إعدادات سجل العمل.');
    } finally {
      setBusy(false);
    }
  }

  const cardCls = isClassic ? shell : 'min-w-0 rounded-2xl border border-slate-200/90 bg-white shadow-2xs';
  const primaryCls = isClassic ? primary : 'min-h-11 rounded-xl bg-blue-600 px-4 font-bold text-white shadow-2xs hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50';

  return <div dir="rtl" className="grid min-w-0 gap-4 text-sm">
    <header className={isClassic ? undefined : 'flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5'}>
      <div className="min-w-0">
        {embedded
          ? <h2 className={isClassic ? 'text-xl font-bold' : 'text-lg sm:text-xl font-extrabold tracking-tight text-slate-900'}>إعدادات سجل العمل</h2>
          : <h1 className={isClassic ? 'text-xl font-bold' : 'no-strap text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900'}>إعدادات سجل العمل</h1>}
      </div>
      {!isClassic && presets && presets.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
          <span className="inline-flex items-center gap-1.5 text-slate-700">
            <span className="tabular-nums text-blue-700">{presets.length}</span>
            <span>نطاق متاح</span>
          </span>
          {editing && (
            <span className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50/70 px-3 py-1.5 text-blue-900">
              <span className="tabular-nums">{editing.templates.length}</span>
              <span>نماذج مفعّلة</span>
            </span>
          )}
        </div>
      )}
      {!isClassic && <p className="basis-full text-xs sm:text-sm text-slate-600">تهيئة نماذج سجل العمل والحقول المشتركة ومهلة التسجيل والاعتماد الإداري لكل نطاق.</p>}
    </header>
    {loadError && <div role="alert" className={cardCls + ' flex flex-wrap items-center gap-3 p-4'}>
      <p className="text-rose-800">{loadError}</p><button type="button" className={formButton} onClick={() => { setLoadError(''); retry(attempt + 1); }}>إعادة المحاولة</button>
    </div>}
    {!presets && !loadError && <p role="status" className={cardCls + ' p-4 text-slate-600'}>جارٍ تحميل الأقسام والنماذج…</p>}
    {presets?.length === 0 && <p role="status" className={cardCls + ' p-4 text-slate-600'}>لا توجد أقسام متاحة لإدارة النماذج.</p>}
    {presets && presets.length > 0 && <form className="grid gap-4" onSubmit={event => { event.preventDefault(); if (editing && scopeDirty && !busy) void save(editing); }}>
      <fieldset disabled={busy} className="grid min-w-0 gap-4">
        <div className={cardCls + ' grid items-start gap-x-4 gap-y-2 p-4 sm:p-5' + (editing ? ' sm:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]' : '')}>
          <label className={formLabel}>اختر القسم أو قالب المؤسسة
            <select className={input} value={scope} onChange={event => { setScope(event.target.value); setError(''); }}>
              <option value="">اختر</option>
              {presets.map(item => <option key={item.departmentId} value={item.departmentId}>{item.name}{drafts[item.departmentId] && JSON.stringify(drafts[item.departmentId].config) !== JSON.stringify(configValue(item)) ? ' · غير محفوظ' : ''}</option>)}
            </select>
          </label>
          {editing && <label className={formLabel}>مهلة التسجيل بالأيام
            <input className={input} required type="number" min={0} max={90} step={1} value={Number.isFinite(editing.graceDays) ? editing.graceDays : ''}
              onChange={event => patch({ ...editing, graceDays: event.target.valueAsNumber })} />
            <span className="font-normal text-slate-600">صفر يتيح التسجيل في يوم العمل نفسه.</span>
          </label>}
          {editing && <label className="flex min-h-11 items-start gap-3 border-t border-slate-200 pt-3 sm:col-span-2">
            <input className="mt-1" type="checkbox" checked={editing.requireApproval === true}
              onChange={event => patch({ ...editing, requireApproval: event.target.checked })} />
            <span><strong>اشتراط اعتماد مدير القسم لكل الإنجازات اليدوية</strong><br />
              <span className="text-slate-600">يسري على البنود الجديدة. عند إيقافه يحدد كل نموذج متى يلزم الاعتماد.</span></span>
          </label>}
          {!editing && <p className="text-xs text-slate-600">اختر النطاق لعرض نماذجه ومهلة التسجيل.</p>}
        </div>
        {editing && template && <div className={cardCls + ' grid min-w-0 divide-y divide-slate-200 overflow-hidden lg:grid-cols-[minmax(16rem,1fr)_minmax(0,2fr)] lg:divide-y-0'}>
          <aside className={isClassic ? 'min-w-0 bg-slate-50 p-4 sm:p-5 lg:border-e lg:border-slate-200' : 'min-w-0 bg-slate-50/70 p-4 sm:p-5 lg:border-e lg:border-slate-200/90'} aria-labelledby="work-log-template-list">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 id="work-log-template-list" className={isClassic ? 'font-bold' : 'text-base font-extrabold text-slate-900'}>النماذج</h2>
              <button type="button" className={formButton} disabled={editing.templates.length >= workLogLimit} onClick={() => {
                const id = crypto.randomUUID();
                patch({ ...editing, templates: [...editing.templates, { id, title: '', reviewRequired: false,
                  fields: [{ id: crypto.randomUUID(), label: 'ملخص الإنجاز', kind: 'text', required: true }] }] }, id);
                requestAnimationFrame(() => document.getElementById('work-log-template-title')?.focus());
              }}><Plus size={16} aria-hidden="true" />إضافة نموذج</button>
            </div>
            <button type="button" className={formButton + ' mb-1'} disabled={editing.templates.length >= workLogLimit} onClick={() => setReuse('template')}>
              <CopyPlus size={16} aria-hidden="true" />نسخ نموذج محفوظ
            </button>
            <div className="grid gap-2 border-b border-slate-200 py-3">
              <label className={formLabel}>نموذج جاهز
                <select className={input} value={starter} onChange={event => setStarter(event.target.value as WorkLogStarterFamily | '')}>
                  <option value="">اختر نموذجًا</option>
                  {WORK_LOG_STARTER_FAMILIES.map(family => <option value={family} key={family}>{workLogStarter(family).title}</option>)}
                </select>
              </label>
              <button type="button" className={formButton} disabled={!starter || editing.templates.length >= workLogLimit}
                onClick={() => { if (starter) { const source = workLogStarter(starter); addTemplate(source, source.title); } }}>
                <Plus size={16} aria-hidden="true" />إضافة النموذج الجاهز
              </button>
            </div>
            <ol className={isClassic ? 'divide-y divide-slate-200' : 'space-y-1.5 pt-2'} aria-label="النماذج بالترتيب">
              {editing.templates.map((item, index) => {
                const title = editCaption(item.title, 'نموذج جديد');
                const active = item.id === template.id;
                const itemBtnCls = isClassic
                  ? 'min-h-11 min-w-0 flex-1 rounded-lg px-2 text-start font-semibold focus-visible:outline-2 focus-visible:outline-blue-600 ' + (active ? 'bg-blue-50 text-blue-900' : 'hover:bg-white')
                  : 'min-h-11 min-w-0 flex-1 rounded-xl border px-2.5 py-1.5 text-start font-semibold transition-all focus-visible:outline-2 focus-visible:outline-blue-600 ' + (active ? 'border-blue-200 bg-blue-50/90 text-blue-900 shadow-2xs' : 'border-transparent bg-transparent text-slate-700 hover:border-slate-200 hover:bg-white');
                return <li key={item.id} className={`flex min-w-0 flex-wrap items-center gap-1 ${isClassic ? 'py-2' : 'py-0.5'}`}>
                  <button type="button" aria-current={active ? 'true' : undefined} className={itemBtnCls}
                    onClick={() => patch(editing, item.id)}>
                    <span className={isClassic ? 'me-2 tabular-nums' : 'me-2 inline-flex size-5 items-center justify-center rounded-md bg-white/80 text-xs font-bold tabular-nums text-slate-600'}>{index + 1}</span>
                    <span className="break-words">{title}</span>
                  </button>
                  <OrderButtons label={title} position={index} total={editing.templates.length} onMove={position => {
                    patch({ ...editing, templates: moveInArray(editing.templates, index, position) });
                    setAnnouncement('انتقل نموذج «' + title + '» إلى الموضع ' + (position + 1));
                  }} />
                </li>;
              })}
            </ol>
            <button type="button" className={formButton + ' mt-3 text-rose-700'} disabled={editing.templates.length <= 1} onClick={() => {
              patch({ ...editing, templates: editing.templates.filter(item => item.id !== template.id) });
            }}><Trash2 size={16} aria-hidden="true" />حذف النموذج المحدد</button>
          </aside>
          <WorkLogTemplateEditor key={editing.departmentId + '/' + template.id} template={template} configurationId={editing.departmentId} onAnnounce={setAnnouncement}
            libraryFull={library.length >= workLogLimit} onSaveField={saveFieldPreset} onReuseField={() => setReuse('field')}
            onChange={value => patch({ ...editing, templates: editing.templates.map(item => item.id === value.id ? value : item) })} />
        </div>}
        {editing && scopeDirty && template && <p className="rounded-lg bg-blue-50 p-3 text-sm">
          «{template.title}» · {movements.filter(row => row.departmentId === editing.departmentId && row.templateId === template.id).length} حركة في التقرير المحمّل.
          تعرض السجلات السابقة أسماء الحقول وخياراتها المحفوظة وقت التسجيل.
        </p>}
        {editing && <WorkLogFieldLibrary fields={library} onRemove={id =>
          patch({ ...editing, fieldPresets: library.filter(field => field.id !== id) })} />}
      </fieldset>
      {error && <p role="alert" className="text-rose-800">{error}</p>}
      {editing && <FormSaveBar saving={busy} status={scopeDirty ? 'لديك تعديلات غير محفوظة في هذا النطاق.' : 'الإعدادات مطابقة للنسخة المحفوظة.'}>
        <button type="submit" className={primaryCls} disabled={busy || !scopeDirty}>حفظ الإعدادات</button>
        <button type="button" className={formButton} disabled={busy || !scopeDirty} onClick={discardScope}>إلغاء التغييرات</button>
      </FormSaveBar>}
      <p role="status" className="sr-only">{announcement}</p>
    </form>}
    {reuse && preset && presets && <WorkLogReuseDialog mode={reuse} scopes={presets} currentScope={scope}
      destination={reuse === 'field' && template ? editCaption(template.title, 'نموذج جديد') + ' · ' + preset.name : preset.name}
      onClose={() => setReuse(null)} onUseField={useSavedField} onCloneTemplate={cloneSavedTemplate} />}
  </div>;
}
