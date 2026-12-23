import { createDepartmentLabeler } from '../../services/departmentLabels';
import { useState, type FormEvent } from 'react';
import { Archive, ArchiveRestore, FileText, FolderKanban, Newspaper, Plus, Save, SlidersHorizontal, Trash2 } from 'lucide-react';
import { apiService } from '../../services/api';
import { confirmSaved } from '../../services/confirmSave';
import { confirmNamedChanges, describeNamedRows } from '../../services/dialogs';
import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { SettingsDiscardButton } from './SettingsDiscardButton';
import { SINGLETON_ID } from '../../shared/collections';
import { departmentsOf } from '../../shared/departments';
import { newId } from '../../shared/ids';
import { TASK_RECURRENCE_LABELS, type TaskRecurrenceFrequency } from '../../shared/taskScheduling';
import {
  CARD_KINDS,
  customCardKindsError,
  customCardKindsOf,
  MAX_CUSTOM_CARD_KINDS,
  type CustomCardKindDef,
  DEFAULT_TASK_TEMPLATES,
  MAX_TASK_CATEGORIES,
  MAX_TASK_CUSTOM_FIELDS,
  MAX_TASK_TEMPLATES,
  TASK_CATEGORY_COLORS,
  TASK_CUSTOM_FIELD_KINDS,
  taskCategoriesError,
  taskCategoriesOf,
  taskCustomFieldsError,
  taskCustomFieldsOf,
  taskTemplatesError,
  taskTemplatesOf,
  type TaskCategoryColor,
  type TaskCategoryDef,
  type TaskCustomFieldDef,
  type TaskCustomFieldKind,
  type TaskTemplateDef,
  type TaskTemplatePriority,
} from '../../shared/taskCustomization';

type PanelTab = 'categories' | 'templates' | 'fields' | 'cardKinds';

const COLOR_LABELS: Record<TaskCategoryColor, string> = {
  blue: 'أزرق',
  emerald: 'أخضر',
  amber: 'عنبر',
  violet: 'بنفسجي',
  sky: 'سماوي',
  slate: 'رمادي',
};

const COLOR_DOT: Record<TaskCategoryColor, string> = {
  blue: 'bg-blue-500',
  emerald: 'bg-emerald-500',
  amber: 'bg-amber-500',
  violet: 'bg-violet-500',
  sky: 'bg-sky-500',
  slate: 'bg-slate-500',
};

const FIELD_KIND_LABELS: Record<TaskCustomFieldKind, string> = {
  text: 'نص قصير',
  longText: 'نص طويل',
  date: 'تاريخ',
  time: 'وقت',
  dateTime: 'تاريخ ووقت',
  multiSelect: 'اختيار متعدد',
  number: 'رقم',
  url: 'رابط',
  select: 'قائمة اختيار',
  checkbox: 'خانة تأكيد',
};

export function TaskCustomizationPanel() {
  const settings = apiService.getSettings();
  const labelDepartment = createDepartmentLabeler();
  const departments = departmentsOf(settings).filter((d) => !d.archived);
  const savedCategories = taskCategoriesOf(settings);
  const savedKinds = customCardKindsOf(settings);
  const savedTemplates = taskTemplatesOf(settings);
  const savedFields = taskCustomFieldsOf(settings);

  const [tab, setTab] = useState<PanelTab>('categories');
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  // Draft overrides (null = clean, synced with settings)
  const [categoriesDraft, setCategoriesDraft] = useState<TaskCategoryDef[] | null>(null);
  const [kindsDraft, setKindsDraft] = useState<CustomCardKindDef[] | null>(null);
  const [newKindName, setNewKindName] = useState('');
  const [templatesDraft, setTemplatesDraft] = useState<TaskTemplateDef[] | null>(null);
  const [fieldsDraft, setFieldsDraft] = useState<TaskCustomFieldDef[] | null>(null);

  const categories = categoriesDraft ?? savedCategories;
  const kinds = kindsDraft ?? savedKinds;
  const updateKinds = (next: CustomCardKindDef[] | null) => {
    setKindsDraft(next);
    setStatusMessage('');
    setErrorMessage('');
  };
  const templates = templatesDraft ?? savedTemplates;
  const fields = fieldsDraft ?? savedFields;
  const discardDrafts = () => {
    setCategoriesDraft(null);
    setKindsDraft(null);
    setNewKindName('');
    setTemplatesDraft(null);
    setFieldsDraft(null);
    setErrorMessage('');
    setStatusMessage('');
  };
  const dirty = !!(categoriesDraft || templatesDraft || fieldsDraft || kindsDraft || newKindName);
  useSettingsFormGuard(dirty, saving, discardDrafts);
  useUnsavedChangesGuard(dirty);

  // New category inputs
  const [catName, setCatName] = useState('');
  const [catColor, setCatColor] = useState<TaskCategoryColor>('blue');
  const [catWeight, setCatWeight] = useState(2);
  const [catDepartmentId, setCatDepartmentId] = useState('');

  // New template inputs
  const [tplName, setTplName] = useState('');
  const [tplTitle, setTplTitle] = useState('');
  const [tplDescription, setTplDescription] = useState('');
  const [tplCategoryId, setTplCategoryId] = useState('');
  const [tplPriority, setTplPriority] = useState<TaskTemplatePriority>('NORMAL');
  const [tplDueHours, setTplDueHours] = useState('24');
  const [tplRecurrence, setTplRecurrence] = useState<TaskRecurrenceFrequency | ''>('');
  const [tplChecklistText, setTplChecklistText] = useState('');
  const [tplDepartmentId, setTplDepartmentId] = useState('');
  const [libraryId, setLibraryId] = useState('');

  // New custom field inputs
  const [fldLabel, setFldLabel] = useState('');
  const [fldKind, setFldKind] = useState<TaskCustomFieldKind>('text');
  const [fldOptionsText, setFldOptionsText] = useState('');
  const [fldReqCreate, setFldReqCreate] = useState(false);
  const [fldReqComplete, setFldReqComplete] = useState(false);
  const [fldCategoryIds, setFldCategoryIds] = useState<string[]>([]);
  const editTemplate = (id: string, patch: Partial<TaskTemplateDef>) => { setTemplatesDraft(templates.map(row => row.id === id ? { ...row, ...patch } : row)); setStatusMessage(''); setErrorMessage(''); };
  const editField = (id: string, patch: Partial<TaskCustomFieldDef>) => { setFieldsDraft(fields.map(row => row.id === id ? { ...row, ...patch } : row)); setStatusMessage(''); setErrorMessage(''); };
  const categoryPicker = (value: string[], change: (ids: string[]) => void, label: string) => (
    <label className="block space-y-1 text-xs text-slate-600">{label} (بدون اختيار: كل التصنيفات)
      <select multiple aria-label={label} value={value} onChange={event => change(Array.from(event.target.selectedOptions, option => option.value))} className="block min-h-24 w-full rounded-lg border border-slate-300 bg-white px-2">
        {categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
      </select>
    </label>
  );

  const persistPatch = async (
    patch: Partial<{
      taskCategories: TaskCategoryDef[];
      cardKinds: CustomCardKindDef[];
      taskTemplates: TaskTemplateDef[];
      taskCustomFields: TaskCustomFieldDef[];
    }>,
    validationError: string | null,
    onSuccess: () => void,
    successText: string,
  ) => {
    if (saving) return;
    setStatusMessage('');
    setErrorMessage('');
    if (validationError) {
      setErrorMessage(validationError);
      return;
    }
    setSaving(true);
    try {
      const reviews = [
        patch.taskCategories && describeNamedRows(savedCategories, patch.taskCategories, 'تصنيف مهمة'),
        patch.cardKinds && describeNamedRows(savedKinds, patch.cardKinds, 'نوع مادة'),
        patch.taskTemplates && describeNamedRows(savedTemplates, patch.taskTemplates, 'قالب مهمة'),
        patch.taskCustomFields && describeNamedRows(
          savedFields.map(field => ({ ...field, name: field.label })),
          patch.taskCustomFields.map(field => ({ ...field, name: field.label })),
          'حقل مهمة',
        ),
      ];
      const latest = apiService.getSettings();
      const unchanged = (current: typeof latest) =>
        (!patch.taskCategories || JSON.stringify(taskCategoriesOf(current)) === JSON.stringify(taskCategoriesOf(latest))) &&
        (!patch.cardKinds || JSON.stringify(customCardKindsOf(current)) === JSON.stringify(customCardKindsOf(latest))) &&
        (!patch.taskTemplates || JSON.stringify(taskTemplatesOf(current)) === JSON.stringify(taskTemplatesOf(latest))) &&
        (!patch.taskCustomFields || JSON.stringify(taskCustomFieldsOf(current)) === JSON.stringify(taskCustomFieldsOf(latest)));
      if (!await confirmNamedChanges(reviews.flatMap(review => review?.changes ?? []), reviews.some(review => review?.destructive))) return;
      if (!unchanged(apiService.getSettings())) throw new Error('تغيّرت التخصيصات أثناء المراجعة. أعد فتح القسم ثم حاول مجددًا.');
      apiService.saveSettings(patch);
      if (await confirmSaved('settings', SINGLETON_ID)) {
        onSuccess();
        setStatusMessage(successText);
      } else {
        setStatusMessage('لم يؤكد الخادم الحفظ بعد');
      }
    } catch (cause) {
      setErrorMessage(cause instanceof Error ? cause.message : 'تعذر حفظ التخصيصات');
    } finally {
      setSaving(false);
    }
  };

  // --- Categories actions ---
  const handleAddCategory = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = catName.trim();
    if (!trimmed) return;
    const next: TaskCategoryDef[] = [
      ...categories,
      {
        id: newId('tcat').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36),
        name: trimmed,
        color: catColor,
        weight: Math.max(1, Math.min(10, Math.round(catWeight))),
        ...(catDepartmentId ? { departmentId: catDepartmentId } : {}),
      },
    ];
    setCategoriesDraft(next);
    setCatName('');
    setCatDepartmentId('');
    setErrorMessage('');
    setStatusMessage('');
  };

  const toggleArchiveCategory = (id: string) => {
    setCategoriesDraft(categories.map((c) => (c.id === id ? { ...c, archived: !c.archived } : c)));
    setErrorMessage('');
    setStatusMessage('');
  };

  const updateCategoryField = <K extends keyof TaskCategoryDef>(id: string, key: K, value: TaskCategoryDef[K]) => {
    setCategoriesDraft(categories.map((c) => (c.id === id ? { ...c, [key]: value } : c)));
    setErrorMessage('');
    setStatusMessage('');
  };

  // --- Templates actions ---
  const handleAddTemplate = (event: FormEvent) => {
    event.preventDefault();
    const name = tplName.trim();
    const title = tplTitle.trim();
    if (!name || !title) return;
    const checklist = tplChecklistText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const hours = Number(tplDueHours);
    const next: TaskTemplateDef[] = [
      ...templates,
      {
        id: newId('ttpl').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36),
        name,
        title,
        ...(tplDescription.trim() ? { description: tplDescription.trim() } : {}),
        ...(tplCategoryId ? { categoryId: tplCategoryId } : {}),
        priority: tplPriority,
        recurrenceFrequency: tplRecurrence || undefined,
        ...(Number.isFinite(hours) && hours > 0 ? { dueHours: hours } : {}),
        ...(checklist.length ? { checklist } : {}),
        ...(tplDepartmentId ? { departmentId: tplDepartmentId } : {}),
      },
    ];
    setTemplatesDraft(next);
    setTplName('');
    setTplTitle('');
    setTplDescription('');
    setTplChecklistText('');
    setTplRecurrence('');
    setErrorMessage('');
    setStatusMessage('');
  };

  const defaultsToAdd = DEFAULT_TASK_TEMPLATES.filter(template => !templates.some(existing =>
    existing.id === template.id || existing.name.trim().toLocaleLowerCase() === template.name.toLocaleLowerCase()));
  const addLibraryTemplate = () => {
    const template = defaultsToAdd.find(item => item.id === libraryId);
    if (!template || templates.length >= MAX_TASK_TEMPLATES) return;
    const categoryId = categories.find(category => category.id === template.categoryId && !category.archived)?.id;
    setTemplatesDraft([...templates, { ...template, categoryId }]);
    setLibraryId('');
    setErrorMessage('');
    setStatusMessage('أُضيف القالب إلى المسودة. احفظ القوالب لتطبيقه.');
  };

  const templatesForSave = templates.map(tpl => ({ ...tpl, checklist: tpl.checklist?.map(line => line.trim()).filter(Boolean) }));
  const fieldsForSave = fields.map(field => ({ ...field, options: field.options?.map(option => option.trim()).filter(Boolean) }));

  const removeTemplate = (id: string) => {
    setTemplatesDraft(templates.filter((t) => t.id !== id));
    setErrorMessage('');
    setStatusMessage('');
  };

  // --- Custom fields actions ---
  const handleAddField = (event: FormEvent) => {
    event.preventDefault();
    const label = fldLabel.trim();
    if (!label) return;
    const options = (fldKind === 'select' || fldKind === 'multiSelect')
      ? fldOptionsText.split(/[,،\n]/).map((s) => s.trim()).filter(Boolean)
      : undefined;
    const next: TaskCustomFieldDef[] = [
      ...fields,
      {
        id: newId('tfld').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36),
        label,
        kind: fldKind,
        ...(options ? { options } : {}),
        ...(fldReqCreate ? { requiredOnCreate: true } : {}),
        ...(fldReqComplete ? { requiredOnComplete: true } : {}),
        ...(fldCategoryIds.length ? { categoryIds: fldCategoryIds } : {}),
      },
    ];
    setFieldsDraft(next);
    setFldLabel('');
    setFldOptionsText('');
    setFldReqCreate(false);
    setFldReqComplete(false);
    setFldCategoryIds([]);
    setErrorMessage('');
    setStatusMessage('');
  };

  const removeField = (id: string) => {
    setFieldsDraft(fields.filter((f) => f.id !== id));
    setErrorMessage('');
    setStatusMessage('');
  };

  return (
    <div className="space-y-4 border-t border-slate-200 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-slate-900">تخصيص المهام والتصنيفات والقوالب</h3>
          <p className="text-xs text-slate-600">اضبط تصنيفات المهام، القوالب السريعة، والحقول المخصصة لتناسب فرق التحرير والتشغيل والدعم.</p>
        </div>
        <div role="tablist" aria-label="أقسام تخصيص المهام" className="inline-flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1 text-xs font-bold">
          {([
            { id: 'categories', label: `التصنيفات (${categories.length})`, icon: FolderKanban },
            { id: 'cardKinds', label: 'أنواع الأخبار في التكليفات', icon: Newspaper },
            { id: 'templates', label: `القوالب (${templates.length})`, icon: FileText },
            { id: 'fields', label: `الحقول المخصصة (${fields.length})`, icon: SlidersHorizontal },
          ] as const).map((item, index, list) => (
            <button
              key={item.id}
              id={`task-custom-tab-${item.id}`}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              tabIndex={tab === item.id ? 0 : -1}
              onClick={() => setTab(item.id)}
              onKeyDown={(event) => {
                const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1
                  : event.key === 'ArrowLeft' ? (index + 1) % list.length
                  : event.key === 'ArrowRight' ? (index + list.length - 1) % list.length : undefined;
                if (nextIndex === undefined) return;
                event.preventDefault();
                const next = list[nextIndex].id;
                setTab(next);
                document.getElementById(`task-custom-tab-${next}`)?.focus();
              }}
              className={`inline-flex min-h-11 sm:min-h-9 items-center gap-1.5 rounded-lg px-3 ${tab === item.id ? 'bg-white text-blue-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'}`}
            >
              <item.icon className="size-3.5" aria-hidden="true" />
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {statusMessage && <p role="status" className="text-xs font-semibold text-emerald-700">{statusMessage}</p>}
      {errorMessage && <p role="alert" className="text-xs font-bold text-rose-800">{errorMessage}</p>}

      {tab === 'cardKinds' && (
        <fieldset disabled={saving} className="min-w-0 space-y-3 text-xs">
          <legend className="text-sm font-bold text-slate-900">نوع المادة في التكليفات والقوالب</legend>
          <p className="text-slate-600">تُضاف الأنواع المخصصة إلى خيارات مسار الأخبار. تحفظ الأرشفة أسماء الأنواع في التكليفات السابقة وفلاتر البحث.</p>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold text-slate-600">الأنواع الأساسية</span>
            {CARD_KINDS.map(kind => <span key={kind.id} className="rounded-lg bg-slate-100 px-2 py-1 text-slate-700">{kind.name}</span>)}
          </div>
          <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
            event.preventDefault();
            if (!newKindName.trim()) return;
            const next = [...kinds, { id: newId('ck'), name: newKindName.trim(), track: 'news' as const }];
            const error = customCardKindsError(next);
            if (error) { setErrorMessage(error); return; }
            updateKinds(next);
            setNewKindName('');
          }}>
            <label className="min-w-36 flex-1 space-y-1 font-semibold text-slate-700">اسم نوع الخبر الجديد
              <input maxLength={60} value={newKindName} onChange={event => setNewKindName(event.target.value)}
                disabled={kinds.length >= MAX_CUSTOM_CARD_KINDS} placeholder="مثلًا، متابعة ميدانية"
                className="block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3" />
            </label>
            <button type="submit" disabled={!newKindName.trim() || kinds.length >= MAX_CUSTOM_CARD_KINDS}
              className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 font-bold text-slate-700 disabled:opacity-50">
              <Plus aria-hidden className="size-4" /> إضافة نوع
            </button>
          </form>
          <p className="font-semibold text-slate-600">الأنواع المخصصة ({kinds.length} من {MAX_CUSTOM_CARD_KINDS})</p>
          {kinds.map(kind => {
            const saved = savedKinds.some(item => item.id === kind.id);
            const action = !saved ? 'إزالة' : kind.archived ? 'استعادة' : 'أرشفة';
            const Icon = !saved ? Trash2 : kind.archived ? ArchiveRestore : Archive;
            return <div key={kind.id} className="flex flex-wrap items-center gap-2">
              <input aria-label={'اسم نوع المادة ' + kind.name} maxLength={60} value={kind.name}
                className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-slate-800"
                onChange={event => updateKinds(kinds.map(item => item.id === kind.id ? { ...item, name: event.target.value } : item))} />
              {kind.archived && <span className="text-slate-600">مؤرشف</span>}
              <button type="button" aria-label={action + ' ' + kind.name}
                className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 font-bold text-slate-700 hover:bg-slate-100"
                onClick={() => updateKinds(saved
                  ? kinds.map(item => item.id === kind.id ? { ...item, archived: !item.archived } : item)
                  : kinds.filter(item => item.id !== kind.id))}>
                <Icon className="size-4" aria-hidden /> {action}
              </button>
            </div>;
          })}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={!kindsDraft || !!newKindName.trim()}
              onClick={() => void persistPatch({ cardKinds: kinds.map(kind => ({ ...kind, name: kind.name.trim() })) },
                customCardKindsError(kinds), () => setKindsDraft(null), 'حُفظت أنواع الأخبار في التكليفات')}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-700 px-3.5 font-bold text-white disabled:opacity-50">
              <Save aria-hidden className="size-4" /> حفظ الأنواع
            </button>
            <SettingsDiscardButton disabled={saving || !(kindsDraft || newKindName)} label="إلغاء تغييرات الأنواع"
              onDiscard={() => { updateKinds(null); setNewKindName(''); }} />
          </div>
        </fieldset>
      )}

      {tab === 'categories' && (
        <div className="space-y-3">
          <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
            {categories.map((cat) => (
              <div key={cat.id} className={`flex flex-wrap items-center gap-2 p-2.5 text-xs ${cat.archived ? 'bg-slate-50 opacity-70' : ''}`}>
                <span className={`size-2.5 rounded-full shrink-0 ${COLOR_DOT[cat.color]}`} aria-hidden="true" />
                <input
                  type="text"
                  aria-label={`اسم التصنيف ${cat.name}`}
                  value={cat.name}
                  maxLength={60}
                  onChange={(e) => updateCategoryField(cat.id, 'name', e.target.value)}
                  className="min-h-9 flex-1 min-w-36 rounded-lg border border-slate-200 px-2 font-semibold text-slate-800"
                />
                <select
                  aria-label={`لون التصنيف ${cat.name}`}
                  value={cat.color}
                  onChange={(e) => updateCategoryField(cat.id, 'color', e.target.value as TaskCategoryColor)}
                  className="min-h-9 rounded-lg border border-slate-200 bg-white px-2 text-slate-700"
                >
                  {TASK_CATEGORY_COLORS.map((color) => (
                    <option key={color} value={color}>{COLOR_LABELS[color]}</option>
                  ))}
                </select>
                <label className="inline-flex items-center gap-1 text-slate-600">
                  الوزن
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={cat.weight}
                    onChange={(e) => updateCategoryField(cat.id, 'weight', Math.max(1, Math.min(10, Number(e.target.value) || 1)))}
                    className="min-h-9 w-14 rounded-lg border border-slate-200 px-2 text-center font-mono"
                  />
                </label>
                {departments.length > 0 && (
                  <select
                    aria-label={`قسم التصنيف ${cat.name}`}
                    value={cat.departmentId || ''}
                    onChange={(e) => updateCategoryField(cat.id, 'departmentId', e.target.value || undefined)}
                    className="min-h-9 w-full min-w-0 max-w-full rounded-lg border border-slate-200 bg-white px-2 text-slate-700 sm:w-44"
                  >
                    <option value="">كل الأقسام</option>
                    {departments.map((d) => <option key={d.id} value={d.id}>{labelDepartment(d)}</option>)}
                  </select>
                )}
                <button
                  type="button"
                  onClick={() => toggleArchiveCategory(cat.id)}
                  className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-200 px-2.5 font-semibold text-slate-700 hover:bg-slate-100"
                >
                  {cat.archived ? <><ArchiveRestore className="size-3.5" aria-hidden="true" /> استعادة</> : <><Archive className="size-3.5" aria-hidden="true" /> أرشفة</>}
                </button>
              </div>
            ))}
          </div>

          {categories.length < MAX_TASK_CATEGORIES && (
            <form onSubmit={handleAddCategory} className="grid grid-cols-1 gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-3 sm:grid-cols-5 [&>*]:min-w-0">
              <input
                type="text"
                aria-label="اسم التصنيف الجديد"
                value={catName}
                onChange={(e) => setCatName(e.target.value)}
                placeholder="اسم تصنيف جديد (مثلاً: تصميم)"
                maxLength={60}
                className="min-h-10 rounded-lg border border-slate-300 bg-white px-2.5 text-xs sm:col-span-2"
              />
              <select
                aria-label="لون التصنيف الجديد"
                value={catColor}
                onChange={(e) => setCatColor(e.target.value as TaskCategoryColor)}
                className="min-h-10 rounded-lg border border-slate-300 bg-white px-2 text-xs"
              >
                {TASK_CATEGORY_COLORS.map((color) => <option key={color} value={color}>{COLOR_LABELS[color]}</option>)}
              </select>
              <input
                type="number"
                aria-label="وزن التصنيف الجديد"
                min={1}
                max={10}
                value={catWeight}
                onChange={(e) => setCatWeight(Number(e.target.value) || 1)}
                className="min-h-10 rounded-lg border border-slate-300 bg-white px-2 text-xs font-mono"
              />
              <button
                type="submit"
                disabled={!catName.trim()}
                className="inline-flex min-h-10 items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                <Plus className="size-3.5" aria-hidden="true" /> إضافة تصنيف
              </button>
            </form>
          )}

          <button
            type="button"
            disabled={saving || categoriesDraft === null}
            onClick={() => void persistPatch(
              { taskCategories: categories },
              taskCategoriesError(categories),
              () => setCategoriesDraft(null),
              'حُفظت تصنيفات المهام',
            )}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-700 px-3.5 text-xs font-bold text-white disabled:opacity-50"
          >
            <Save className="size-4" aria-hidden="true" /> حفظ التصنيفات
          </button>
          <SettingsDiscardButton disabled={saving || categoriesDraft === null} label="إلغاء تغييرات الفئات"
            onDiscard={() => { setCategoriesDraft(null); setErrorMessage(''); setStatusMessage(''); }} />
        </div>
      )}

      {tab === 'templates' && (
        <div className="space-y-3">
          {defaultsToAdd.length > 0 && templates.length < MAX_TASK_TEMPLATES && <div className="flex flex-wrap items-end gap-2 rounded-xl border border-slate-200 p-3">
            <label className="grid min-w-0 flex-1 gap-1 text-sm font-semibold">مكتبة القوالب الجاهزة
              <select className="min-h-11 min-w-0 rounded-lg border border-slate-300 bg-white px-2" value={libraryId}
                onChange={event => setLibraryId(event.target.value)}>
                <option value="">اختر قالبًا لإضافته</option>
                {defaultsToAdd.map(template => <option key={template.id} value={template.id}>{template.name}</option>)}
              </select>
            </label>
            <button type="button" onClick={addLibraryTemplate} disabled={!libraryId || saving}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-bold disabled:opacity-50">
              <Plus size={16} aria-hidden="true" /> إضافة إلى المسودة
            </button>
          </div>}
          <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
            {templates.length === 0 && <p className="p-4 text-center text-xs text-slate-500">لا توجد قوالب سريعة حالياً.</p>}
            {templates.map((tpl) => (
              <div key={tpl.id} className="flex flex-wrap items-start justify-between gap-2 p-3 text-xs">
                <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-2">
                  <input aria-label={`اسم القالب ${tpl.name}`} value={tpl.name} maxLength={80} onChange={e => editTemplate(tpl.id, { name: e.target.value })} className="min-h-10 rounded-lg border px-2" />
                  <input aria-label={`عنوان القالب ${tpl.name}`} value={tpl.title} maxLength={200} onChange={e => editTemplate(tpl.id, { title: e.target.value })} className="min-h-10 rounded-lg border px-2" />
                  <textarea aria-label={`وصف القالب ${tpl.name}`} value={tpl.description || ''} maxLength={2000} onChange={e => editTemplate(tpl.id, { description: e.target.value })} className="rounded-lg border p-2" />
                  <textarea aria-label={`قائمة تحقق القالب ${tpl.name}`} value={(tpl.checklist || []).join('\n')} onChange={e => editTemplate(tpl.id, { checklist: e.target.value.split('\n') })} className="rounded-lg border p-2" />
                  <select aria-label={`تصنيف القالب ${tpl.name}`} value={tpl.categoryId || ''} onChange={e => editTemplate(tpl.id, { categoryId: e.target.value || undefined })} className="min-h-10 rounded-lg border px-2"><option value="">بدون تصنيف</option>{categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                  <select aria-label={`أولوية القالب ${tpl.name}`} value={tpl.priority || 'NORMAL'} onChange={e => editTemplate(tpl.id, { priority: e.target.value as TaskTemplatePriority })} className="min-h-10 rounded-lg border px-2">{(['URGENT', 'HIGH', 'NORMAL', 'LOW'] as const).map((priority, index) => <option key={priority} value={priority}>{['عاجل', 'عالٍ', 'عادي', 'منخفض'][index]}</option>)}</select>
                  <label>التكرار الافتراضي<select aria-label={'تكرار القالب ' + tpl.name} value={tpl.recurrenceFrequency || ''}
                    onChange={event => editTemplate(tpl.id, { recurrenceFrequency: (event.target.value || undefined) as TaskRecurrenceFrequency | undefined })}
                    className="min-h-10 w-full rounded-lg border px-2">
                    <option value="">بدون تكرار</option>
                    {Object.entries(TASK_RECURRENCE_LABELS).map(([frequency, label]) => <option key={frequency} value={frequency}>{label}</option>)}
                  </select></label>
                  <label>المهلة بالساعات<input type="number" min={1} aria-label={`مهلة القالب ${tpl.name}`} value={tpl.dueHours ?? ''} onChange={e => editTemplate(tpl.id, { dueHours: e.target.value ? Number(e.target.value) : undefined })} className="min-h-10 w-full rounded-lg border px-2" /></label>
                  <select aria-label={`قسم القالب ${tpl.name}`} value={tpl.departmentId || ''} onChange={e => editTemplate(tpl.id, { departmentId: e.target.value || undefined })} className="min-h-10 w-full min-w-0 max-w-full rounded-lg border px-2"><option value="">كل الأقسام</option>{departments.map(d => <option key={d.id} value={d.id}>{labelDepartment(d)}</option>)}</select>
                </div>
                <button
                  type="button"
                  onClick={() => removeTemplate(tpl.id)}
                  aria-label={`حذف القالب ${tpl.name}`}
                  className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-rose-200 px-2.5 text-rose-700 hover:bg-rose-50"
                >
                  <Trash2 className="size-3.5" aria-hidden="true" /> حذف
                </button>
              </div>
            ))}
          </div>

          {templates.length < MAX_TASK_TEMPLATES && (
            <form onSubmit={handleAddTemplate} className="space-y-2 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  value={tplName}
                  onChange={(e) => setTplName(e.target.value)}
                  placeholder="اسم القالب السريع *"
                  maxLength={80}
                  className="min-h-10 rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                />
                <input
                  type="text"
                  value={tplTitle}
                  onChange={(e) => setTplTitle(e.target.value)}
                  placeholder="العنوان الافتراضي للمهمة *"
                  maxLength={200}
                  className="min-h-10 rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                />
              </div>
              <div className="grid gap-2 sm:grid-cols-4">
                <select
                  aria-label="تصنيف القالب"
                  value={tplCategoryId}
                  onChange={(e) => setTplCategoryId(e.target.value)}
                  className="min-h-10 rounded-lg border border-slate-300 bg-white px-2 text-xs"
                >
                  <option value="">بلا تصنيف</option>
                  {categories.filter((c) => !c.archived).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
                <select
                  aria-label="أولوية القالب"
                  value={tplPriority}
                  onChange={(e) => setTplPriority(e.target.value as TaskTemplatePriority)}
                  className="min-h-10 rounded-lg border border-slate-300 bg-white px-2 text-xs"
                >
                  <option value="URGENT">عاجل</option>
                  <option value="HIGH">عالية</option>
                  <option value="NORMAL">عادية</option>
                  <option value="LOW">منخفضة</option>
                </select>
                <input
                  type="number"
                  aria-label="المهلة بالساعات"
                  min={1}
                  max={8760}
                  value={tplDueHours}
                  onChange={(e) => setTplDueHours(e.target.value)}
                  placeholder="المهلة (ساعات)"
                  className="min-h-10 rounded-lg border border-slate-300 bg-white px-2 text-xs font-mono"
                />
                {departments.length > 0 && (
                  <select
                    aria-label="قسم القالب"
                    value={tplDepartmentId}
                    onChange={(e) => setTplDepartmentId(e.target.value)}
                    className="min-h-10 w-full min-w-0 max-w-full rounded-lg border border-slate-300 bg-white px-2 text-xs"
                  >
                    <option value="">كل الأقسام</option>
                    {departments.map((d) => <option key={d.id} value={d.id}>{labelDepartment(d)}</option>)}
                  </select>
                )}
              </div>
              <label className="grid gap-1 text-xs">التكرار الافتراضي
                <select value={tplRecurrence} onChange={event => setTplRecurrence(event.target.value as TaskRecurrenceFrequency | '')}
                  className="min-h-10 rounded-lg border border-slate-300 bg-white px-2">
                  <option value="">بدون تكرار</option>
                  {Object.entries(TASK_RECURRENCE_LABELS).map(([frequency, label]) => <option key={frequency} value={frequency}>{label}</option>)}
                </select>
              </label>
              <input
                type="text"
                value={tplDescription}
                onChange={(e) => setTplDescription(e.target.value)}
                placeholder="وصف افتراضي اختياري"
                className="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
              />
              <textarea
                rows={2}
                value={tplChecklistText}
                onChange={(e) => setTplChecklistText(e.target.value)}
                placeholder="بنود قائمة التحقق الافتراضية (سطر لكل بند)"
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
              />
              <button
                type="submit"
                disabled={!tplName.trim() || !tplTitle.trim()}
                className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                <Plus className="size-3.5" aria-hidden="true" /> إضافة قالب
              </button>
            </form>
          )}

          <button
            type="button"
            disabled={saving || templatesDraft === null}
            onClick={() => void persistPatch(
              { taskTemplates: templatesForSave },
              taskTemplatesError(templatesForSave),
              () => setTemplatesDraft(null),
              'حُفظت قوالب المهام',
            )}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-700 px-3.5 text-xs font-bold text-white disabled:opacity-50"
          >
            <Save className="size-4" aria-hidden="true" /> حفظ القوالب
          </button>
          <SettingsDiscardButton disabled={saving || templatesDraft === null} label="إلغاء تغييرات القوالب"
            onDiscard={() => { setTemplatesDraft(null); setErrorMessage(''); setStatusMessage(''); }} />
        </div>
      )}

      {tab === 'fields' && (
        <div className="space-y-3">
          <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
            {fields.length === 0 && <p className="p-4 text-center text-xs text-slate-500">لا توجد حقول مخصصة بعد.</p>}
            {fields.map((fld) => (
              <div key={fld.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-xs">
                <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-2">
                  <input aria-label={`اسم الحقل ${fld.label}`} value={fld.label} maxLength={80} onChange={e => editField(fld.id, { label: e.target.value })} className="min-h-10 rounded-lg border px-2" />
                  <select aria-label={`نوع الحقل ${fld.label}`} value={fld.kind} onChange={e => editField(fld.id, { kind: e.target.value as TaskCustomFieldKind, options: e.target.value === 'select' ? fld.options || [] : undefined })} className="min-h-10 rounded-lg border px-2">{TASK_CUSTOM_FIELD_KINDS.map(kind => <option key={kind} value={kind}>{FIELD_KIND_LABELS[kind]}</option>)}</select>
                  {fld.kind === 'select' && <input aria-label={`خيارات الحقل ${fld.label}`} value={(fld.options || []).join('،')} onChange={e => editField(fld.id, { options: e.target.value.split(/[,،\n]/) })} className="min-h-10 rounded-lg border px-2" />}
                  <label><input type="checkbox" checked={!!fld.requiredOnCreate} onChange={e => editField(fld.id, { requiredOnCreate: e.target.checked })} /> مطلوب عند الإنشاء</label>
                  <label><input type="checkbox" checked={!!fld.requiredOnComplete} onChange={e => editField(fld.id, { requiredOnComplete: e.target.checked })} /> مطلوب عند الإكمال/المراجعة</label>
                  {categoryPicker(fld.categoryIds || [], ids => editField(fld.id, { categoryIds: ids.length ? ids : undefined }), `تصنيفات الحقل ${fld.label}`)}
                </div>
                <button
                  type="button"
                  onClick={() => removeField(fld.id)}
                  aria-label={`حذف الحقل ${fld.label}`}
                  className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-rose-200 px-2.5 text-rose-700 hover:bg-rose-50"
                >
                  <Trash2 className="size-3.5" aria-hidden="true" /> حذف
                </button>
              </div>
            ))}
          </div>

          {fields.length < MAX_TASK_CUSTOM_FIELDS && (
            <form onSubmit={handleAddField} className="space-y-2 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-3">
              <div className="grid gap-2 sm:grid-cols-3">
                <input
                  type="text"
                  value={fldLabel}
                  onChange={(e) => setFldLabel(e.target.value)}
                  placeholder="اسم الحقل المخصص *"
                  maxLength={80}
                  className="min-h-10 rounded-lg border border-slate-300 bg-white px-2.5 text-xs sm:col-span-2"
                />
                <select
                  aria-label="نوع الحقل المخصص"
                  value={fldKind}
                  onChange={(e) => setFldKind(e.target.value as TaskCustomFieldKind)}
                  className="min-h-10 rounded-lg border border-slate-300 bg-white px-2 text-xs"
                >
                  {TASK_CUSTOM_FIELD_KINDS.map((kind) => <option key={kind} value={kind}>{FIELD_KIND_LABELS[kind]}</option>)}
                </select>
              </div>
              {(fldKind === 'select' || fldKind === 'multiSelect') && (
                <input
                  type="text"
                  value={fldOptionsText}
                  onChange={(e) => setFldOptionsText(e.target.value)}
                  placeholder="خيارات القائمة مفصولة بفاصلة (مثال: داخلي، خارجي، عاجل)"
                  className="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                />
              )}
              <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700">
                <label className="inline-flex items-center gap-1.5">
                  <input type="checkbox" checked={fldReqCreate} onChange={(e) => setFldReqCreate(e.target.checked)} className="size-4 accent-blue-700" />
                  مطلوب عند الإنشاء
                </label>
                <label className="inline-flex items-center gap-1.5">
                  <input type="checkbox" checked={fldReqComplete} onChange={(e) => setFldReqComplete(e.target.checked)} className="size-4 accent-blue-700" />
                  مطلوب عند الإكمال/المراجعة
                </label>
              </div>
              {categoryPicker(fldCategoryIds, setFldCategoryIds, 'تصنيفات الحقل الجديد')}
              <button
                type="submit"
                disabled={!fldLabel.trim() || ((fldKind === 'select' || fldKind === 'multiSelect') && !fldOptionsText.trim())}
                className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                <Plus className="size-3.5" aria-hidden="true" /> إضافة حقل مخصص
              </button>
            </form>
          )}

          <button
            type="button"
            disabled={saving || fieldsDraft === null}
            onClick={() => void persistPatch(
              { taskCustomFields: fieldsForSave },
              taskCustomFieldsError(fieldsForSave),
              () => setFieldsDraft(null),
              'حُفظت الحقول المخصصة',
            )}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-700 px-3.5 text-xs font-bold text-white disabled:opacity-50"
          >
            <Save className="size-4" aria-hidden="true" /> حفظ الحقول المخصصة
          </button>
          <SettingsDiscardButton disabled={saving || fieldsDraft === null} label="إلغاء تغييرات الحقول"
            onDiscard={() => { setFieldsDraft(null); setErrorMessage(''); setStatusMessage(''); }} />
        </div>
      )}
    </div>
  );
}
