import { useId } from 'react';
import { DraftTextInsertion } from '../editor/DraftTextInsertion';
import { WORK_LOG_LONG_TEXT_MAX, workLogDurationValue, workLogFieldVisible, workLogReferenceDepartment, type WorkLogFieldValue } from '../../shared/workLogBatch';
import { isWorkLogTitleField, type OfflineWorkLogReferences, type WorkLogField, type WorkLogTemplate } from '../../shared/workLogTemplates';
import { OfflineWorkLogReferenceField } from './OfflineWorkLogReferenceField';
import { WorkLogEntryField, type WorkLogSourcePrefill } from './WorkLogFields';

export function prefillWorkLogFields(
  template: WorkLogTemplate, values: Record<string, WorkLogFieldValue>, prefill: WorkLogSourcePrefill | undefined,
) {
  if (template.profile !== 'photography' || !prefill) return values;
  const candidates = { subject: prefill.title, description: prefill.description, priority: prefill.priority, requester: prefill.requester };
  const next = { ...values };
  for (const field of template.fields) {
    if (!Object.hasOwn(candidates, field.id) || field.managerOnly || (typeof next[field.id] === 'string' && String(next[field.id]).trim())) continue;
    const value = candidates[field.id as keyof typeof candidates];
    if (value && (field.kind === 'text' || field.kind === 'longText' || field.kind === 'choice' && field.options?.includes(value))) next[field.id] = value;
  }
  return next;
}

export function WorkLogFormFields({ template, values, employeeId, entryId, workDate, today, manager = false, offline = false, offlineReferences, draftLabel, onChange }: {
  template: WorkLogTemplate;
  values: Record<string, WorkLogFieldValue>;
  employeeId?: string;
  entryId?: string;
  workDate?: string;
  today?: string;
  manager?: boolean;
  offline?: boolean;
  draftLabel?: string;
  offlineReferences?: OfflineWorkLogReferences;
  onChange: (fieldId: string, value: WorkLogFieldValue) => void;
}) {
  const prefix = useId();
  const visible = template.fields.filter(field => Boolean(field.managerOnly) === manager && workLogFieldVisible(field, values));
  const visibleValues = Object.fromEntries(visible.flatMap(field => Object.hasOwn(values, field.id) ? [[field.id, values[field.id]]] : []));
  const titleField = visible.find(field => field.id === template.titleFieldId && isWorkLogTitleField(field));
  const groups = new Map<string, typeof visible>();
  for (const field of visible) {
    if (field === titleField) continue;
    const section = field.section?.trim() ?? '';
    const existing = groups.get(section);
    if (existing) existing.push(field);
    else groups.set(section, [field]);
  }
  const renderField = (field: WorkLogField) => {
    const departmentId = workLogReferenceDepartment(template, field, values);
    const cacheIndex = offlineReferences?.fields[template.id]?.[field.id];
    const cached = cacheIndex === undefined ? undefined : offlineReferences?.lists[cacheIndex];
    if (offline && cached) return <OfflineWorkLogReferenceField field={field} value={values[field.id]} workDate={workDate} today={today}
      rows={departmentId ? cached.filter(row => row.departmentId === departmentId) : cached}
      onChange={value => onChange(field.id, value)} />;
    if (offline && ['attachment', 'reference', 'referenceList'].includes(field.kind)) {
      return <p className="text-sm text-slate-600">{field.label} · يُستكمل عند الاتصال</p>;
    }
    const draftText = draftLabel && !manager && !offline && !employeeId && !entryId && field !== titleField &&
      (field.kind === 'text' || field.kind === 'longText');
    const fieldId = prefix + '-' + field.id;
    return <><WorkLogEntryField field={field} controlId={draftText ? fieldId : undefined} employeeId={employeeId} context={template.profile}
      referenceContext={field.referenceScope || field.referenceKind === 'workFocus'
        ? { templateId: template.id, fieldId: field.id, entryId, departmentId, workDate } : undefined}
      value={field.kind === 'duration' ? workLogDurationValue(field, visibleValues) ?? undefined : values[field.id] ?? (field.kind === 'checkbox' ? false : undefined)}
      onChange={value => onChange(field.id, value)} />
      {draftText && <DraftTextInsertion key={fieldId + workDate} fieldId={fieldId} screen="work-log"
        label={field.label} subtitle={draftLabel} value={String(values[field.id] ?? '')}
        maxLength={field.kind === 'text' ? 4000 : WORK_LOG_LONG_TEXT_MAX}
        onChange={value => onChange(field.id, value)} />}
    </>;
  };
  return <div className="grid min-w-0 gap-4">
    {titleField && <section aria-label="عنوان الإنجاز" className="grid min-w-0 gap-1 border-b border-slate-200 pb-3">
      {renderField(titleField)}
      <p className="text-xs text-slate-600">تظهر هذه القيمة عنوانًا في سجل العمل.</p>
    </section>}
    {[...groups].map(([section, fields]) => <div className={'grid min-w-0 gap-3' + (section ? ' border-t border-slate-200 pt-3 lg:grid-cols-2' : '')} key={section}>
      {section && <h3 className="font-semibold text-slate-800 lg:col-span-2">{section}</h3>}
      {fields.map(field => <div className={'min-w-0' + (section && ['longText', 'referenceList', 'attachment'].includes(field.kind) ? ' lg:col-span-2' : '')} key={field.id}>
        {renderField(field)}
      </div>)}
    </div>)}
  </div>;
}
