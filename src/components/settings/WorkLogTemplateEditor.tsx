import { ArrowDown, ArrowUp, BookmarkPlus, CopyPlus, Plus, Trash2 } from 'lucide-react';
import { WORK_LOG_MAX_FIELDS } from '../../shared/workLogBatch';
import { isWorkLogTitleField, WORK_LOG_REFERENCE_LABELS, type WorkLogField, type WorkLogTemplate } from '../../shared/workLogTemplates';
import { GENERAL_INPUT as input } from './SettingsNav';
import { confirmDialog } from '../../services/dialogs';
import { moveInArray } from '../dnd/Sortable';
import { WorkLogReferenceScopeEditor } from './WorkLogReferenceScopeEditor';

export const workLogLimit = 30;
export const formButton = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50';
export const formLabel = 'grid min-w-0 gap-1 text-sm font-semibold text-slate-800';
const toolButton = formButton + ' w-11 shrink-0 p-0';
export const workLogFieldLabels: Record<WorkLogField['kind'], string> = {
  text: 'نص قصير', longText: 'نص طويل', number: 'رقم', date: 'تاريخ', choice: 'قائمة منسدلة',
  multiChoice: 'اختيار متعدد', checkbox: 'مربع تحديد', attachment: 'مرفق من مكتبة الوسائط',
  reference: 'ربط بسجل في مدار', referenceList: 'ربط بعدة سجلات', tags: 'وسوم متعددة',
  time: 'وقت', dateTime: 'تاريخ ووقت', duration: 'مدة محسوبة',
};

export const hasOptions = (field: WorkLogField) => field.kind === 'choice' || field.kind === 'multiChoice';
export const cleanOptions = (field: WorkLogField) => (field.options ?? []).map(value => value.trim()).filter(Boolean);
export const editCaption = (text: string, fallback: string) => text.trim() || fallback;

export function OrderButtons({ label, position, total, onMove }: {
  label: string; position: number; total: number; onMove: (position: number) => void;
}) {
  return <div className="flex shrink-0 gap-1" role="group" aria-label={'ترتيب ' + label}>
    <button type="button" className={toolButton} aria-label={'نقل ' + label + ' لأعلى'} title="نقل لأعلى"
      disabled={position === 0} onClick={() => onMove(position - 1)}><ArrowUp size={16} aria-hidden="true" /></button>
    <button type="button" className={toolButton} aria-label={'نقل ' + label + ' لأسفل'} title="نقل لأسفل"
      disabled={position >= total - 1} onClick={() => onMove(position + 1)}><ArrowDown size={16} aria-hidden="true" /></button>
  </div>;
}

export function WorkLogTemplateEditor({ template, configurationId, onChange, onAnnounce, onReuseField, onSaveField, libraryFull }: {
  template: WorkLogTemplate;
  configurationId: string;
  onChange: (value: WorkLogTemplate) => void;
  onAnnounce: (message: string) => void;
  onReuseField: () => void;
  onSaveField: (field: WorkLogField) => void;
  libraryFull: boolean;
}) {
  const updateFields = (fields: WorkLogField[]) => {
    const selected = fields.find(field => field.id === template.titleFieldId);
    const titleFieldId = isWorkLogTitleField(selected) ? selected.id : undefined;
    if (template.titleFieldId && !titleFieldId) onAnnounce('لم يعد الحقل المختار مناسبًا لعنوان الإنجاز. عاد النموذج إلى العنوان التلقائي.');
    onChange({ ...template, fields, titleFieldId });
  };
  const patchField = (id: string, value: Partial<WorkLogField>) =>
    updateFields(template.fields.map(field => field.id === id ? { ...field, ...value } : field));
  const addField = () => {
    const id = crypto.randomUUID();
    onChange({ ...template, fields: [...template.fields, { id, kind: 'text', label: '' }] });
    requestAnimationFrame(() => document.getElementById('work-log-field-' + id)?.focus());
  };
  return <section className="min-w-0 bg-white p-4 sm:p-5" aria-labelledby="work-log-editor-title">
    <header className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
      <h2 id="work-log-editor-title" className="text-lg font-bold">تحرير النموذج</h2>
      <span className="text-sm tabular-nums text-slate-600">{template.fields.length} من {WORK_LOG_MAX_FIELDS} حقلًا</span>
    </header>
    <label className={formLabel}>اسم النموذج
      <input id="work-log-template-title" className={input} required maxLength={120} value={template.title} onChange={event => onChange({ ...template, title: event.target.value })} />
    </label>
    <div className="mt-3 grid gap-1">
      <label className={formLabel} htmlFor="work-log-title-field">عنوان الإنجاز في السجل</label>
      <select id="work-log-title-field" className={input} value={template.titleFieldId ?? ''} aria-describedby="work-log-title-field-hint"
        onChange={event => onChange({ ...template, titleFieldId: event.target.value || undefined })}>
        <option value="">تلقائي</option>
        {template.fields.filter(isWorkLogTitleField).map(field => (
          <option key={field.id} value={field.id}>{editCaption(field.label, 'حقل بلا اسم')}</option>
        ))}
      </select>
      <p id="work-log-title-field-hint" className="text-xs leading-relaxed text-slate-600">
        يظهر محتوى الحقل في السجل والتقارير بعد التسجيل. إذا تُرك الحقل فارغًا، يظهر العنوان التلقائي.
      </p>
    </div>
    <label className="mt-1 flex min-h-11 items-center gap-2 text-sm font-semibold">
      <input type="checkbox" checked={template.reviewRequired} onChange={event => onChange({ ...template, reviewRequired: event.target.checked })} />يتطلب اعتماد الإنجاز
    </label>
    <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-4">
      <h3 className="font-bold">حقول النموذج</h3>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={formButton} disabled={template.fields.length >= WORK_LOG_MAX_FIELDS} onClick={addField}>
          <Plus size={16} aria-hidden="true" />إضافة حقل
        </button>
        <button type="button" className={formButton} disabled={template.fields.length >= WORK_LOG_MAX_FIELDS} onClick={onReuseField}>
          <CopyPlus size={16} aria-hidden="true" />إعادة استخدام حقل
        </button>
      </div>
    </div>
    <ol aria-label="حقول النموذج بالترتيب" className="mt-2 divide-y divide-slate-200">
      {template.fields.map((field, index) => {
        const label = editCaption(field.label, 'الحقل ' + (index + 1));
        return <li key={field.id} className="grid min-w-0 gap-2 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="min-w-0 break-words text-sm font-semibold"><span className="me-2 tabular-nums text-slate-600">{index + 1}</span>{label}</h4>
            <div className="flex flex-wrap gap-1">
              <OrderButtons label={label} position={index} total={template.fields.length} onMove={position => {
                onChange({ ...template, fields: moveInArray(template.fields, index, position) });
                onAnnounce('انتقل «' + label + '» إلى الموضع ' + (position + 1));
              }} />
              <button type="button" className={toolButton + ' text-rose-700'} aria-label={'حذف ' + label} title="حذف الحقل" disabled={template.fields.length <= 1} onClick={async () => {
                if (!await confirmDialog({ title: 'حذف حقل', message: 'سيُحذف «' + label + '» من النموذج عند حفظ الإعدادات. تبقى الإنجازات المسجّلة محفوظة.', confirmLabel: 'حذف الحقل', danger: true })) return;
                updateFields(template.fields.filter(item => item.id !== field.id));
              }}><Trash2 size={16} aria-hidden="true" /></button>
            </div>
          </div>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <label className={formLabel}>اسم الحقل
              <input id={'work-log-field-' + field.id} className={input} required maxLength={120} value={field.label} onChange={event => patchField(field.id, { label: event.target.value })} />
            </label>
            <label className={formLabel}>نوع الحقل
              <select className={input} value={field.kind} onChange={event => patchField(field.id, { kind: event.target.value as WorkLogField['kind'] })}>
                {Object.entries(workLogFieldLabels).map(([kind, name]) => <option key={kind} value={kind}>{name}</option>)}
              </select>
            </label>
            {(field.kind === 'reference' || field.kind === 'referenceList') && <label className={formLabel + ' sm:col-span-2'}>نوع السجل المرتبط
              <select className={input} required value={field.referenceKind ?? ''}
                onChange={event => patchField(field.id, { referenceKind: event.target.value as WorkLogField['referenceKind'],
                  referenceScope: event.target.value === 'workFocus' ? 'sameStation' : undefined,
                  managerOnly: event.target.value === 'workFocus' ? undefined : field.managerOnly, referenceDepartmentField: undefined,
                  referenceDepartmentIds: undefined, referenceEmployeeIds: undefined })}>
                <option value="">اختر نوع السجل</option>
                {Object.entries(WORK_LOG_REFERENCE_LABELS).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
              </select>
            </label>}
            {field.kind === 'reference' && <label className="flex min-h-11 items-center gap-2 text-sm sm:col-span-2">
              <input type="checkbox" checked={Boolean(field.allowNoReference)}
                onChange={event => patchField(field.id, { allowNoReference: event.target.checked })} />
              إتاحة خيار «بدون»
            </label>}
            {(field.kind === 'reference' || field.kind === 'referenceList') &&
              (field.referenceKind === 'employee' || field.referenceKind === 'department' || field.referenceKind === 'workFocus') &&
              <WorkLogReferenceScopeEditor field={field} fields={template.fields} configurationId={configurationId}
                onChange={value => patchField(field.id, value)} />}
            {hasOptions(field) && <div className="grid min-w-0 gap-2 sm:col-span-2">
              <label className={formLabel}>الخيارات
              <span className="font-normal text-slate-600">خيار واحد في كل سطر. الحد الأقصى {workLogLimit} خيارًا.</span>
              <textarea className={input} rows={3} maxLength={3630} required
                value={(field.options ?? []).join('\n')} onChange={event => patchField(field.id, { options: event.target.value.split(/\r?\n/) })} />
              </label>
              {field.kind === 'choice' && !cleanOptions(field).length && <button type="button" className={formButton + ' justify-self-start'}
                onClick={() => patchField(field.id, { label: field.label.trim() || 'الحالة', options: ['لم يبدأ', 'قيد التنفيذ', 'متوقف', 'مكتمل'] })}>
                إضافة خيارات حالة جاهزة
              </button>}
            </div>}
          </div>
          <WorkLogFieldAdvanced field={field} fields={template.fields} patch={value => patchField(field.id, value)} />
          <div className="flex flex-wrap items-center justify-between gap-x-3">
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" checked={Boolean(field.required)} onChange={event => patchField(field.id, { required: event.target.checked })} />إجابة إلزامية
            </label>
            <button type="button" className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-blue-600 disabled:opacity-50"
              aria-label={'حفظ ' + label + ' في مكتبة الحقول'} disabled={libraryFull || field.kind === 'duration'} onClick={() => onSaveField(field)}>
              <BookmarkPlus size={16} aria-hidden="true" />حفظ في مكتبة الحقول
            </button>
          </div>
        </li>;
      })}
    </ol>
  </section>;
}

function WorkLogFieldAdvanced({ field, fields, patch }: {
  field: WorkLogField; fields: WorkLogField[]; patch: (value: Partial<WorkLogField>) => void;
}) {
  const controls = fields.filter(item => item.id !== field.id && !item.visibleWhen && (item.kind === 'checkbox' || hasOptions(item)) && (!item.managerOnly || field.managerOnly));
  const controlling = controls.find(item => item.id === field.visibleWhen?.fieldId);
  const timeFields = fields.filter(item => item.kind === 'time' && Boolean(item.managerOnly) === Boolean(field.managerOnly));
  return <details className="min-w-0">
    <summary className="min-h-11 cursor-pointer py-2 font-semibold text-blue-800 focus-visible:outline-2 focus-visible:outline-blue-600">عرض إعدادات الحقل المتقدمة</summary>
    <div className="grid min-w-0 gap-3 border-s border-slate-200 ps-3 sm:grid-cols-2">
      <label className={formLabel}>مجموعة الحقل
        <input className={input} value={field.section ?? ''} maxLength={80} onChange={event => patch({ section: event.target.value })} />
      </label>
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={Boolean(field.managerOnly)} disabled={field.referenceKind === 'workFocus'} onChange={event => patch({ managerOnly: event.target.checked })} />يعبّئه المشرف عند المراجعة
      </label>
      {field.kind === 'number' && <>
        <label className={formLabel}>الحد الأدنى<input className={input} type="number" step="any" value={field.min ?? ''}
          onChange={event => patch({ min: event.target.value === '' ? undefined : event.target.valueAsNumber })} /></label>
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={Boolean(field.whole)}
          onChange={event => patch({ whole: event.target.checked })} />أعداد صحيحة فقط</label>
      </>}
      {field.kind === 'duration' && <>
        <label className={formLabel}>حقل وقت البدء<select className={input} value={field.durationFrom ?? ''}
          onChange={event => patch({ durationFrom: event.target.value || undefined })}>
          <option value="">اختر وقت البدء</option>{timeFields.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>
        <label className={formLabel}>حقل وقت الانتهاء<select className={input} value={field.durationTo ?? ''}
          onChange={event => patch({ durationTo: event.target.value || undefined })}>
          <option value="">اختر وقت الانتهاء</option>{timeFields.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>
      </>}
      {(controls.length > 0 || field.visibleWhen) && <label className={formLabel + ' sm:col-span-2'}>إظهار الحقل حسب إجابة
        <select className={input} value={field.visibleWhen?.fieldId ?? ''} onChange={event => {
          const controller = controls.find(item => item.id === event.target.value);
          patch({ visibleWhen: controller ? { fieldId: controller.id, values: controller.kind === 'checkbox' ? ['true'] : [] } : undefined });
        }}>
          <option value="">يظهر دائمًا</option>{field.visibleWhen && !controlling && <option value={field.visibleWhen.fieldId}>الحقل السابق غير متاح</option>}
          {controls.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>}
      {controlling?.kind === 'checkbox' && <p className="text-xs text-slate-700 sm:col-span-2">يظهر الحقل عند تحديد «{controlling.label}».</p>}
      {controlling && controlling.kind !== 'checkbox' && field.visibleWhen && <fieldset className="sm:col-span-2">
        <legend className="font-semibold">الإجابات التي تُظهر الحقل</legend>
        {cleanOptions(controlling).map((value, index) => <label key={value + '/' + index} className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={field.visibleWhen?.values.includes(value)} onChange={event => {
            const selected = field.visibleWhen!.values;
            patch({ visibleWhen: { fieldId: controlling.id, values: event.target.checked ? [...selected, value] : selected.filter(item => item !== value) } });
          }} />{value}
        </label>)}
      </fieldset>}
    </div>
  </details>;
}
