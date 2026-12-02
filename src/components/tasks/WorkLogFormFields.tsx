import { workLogDurationValue, workLogFieldVisible, workLogReferenceDepartment, type WorkLogFieldValue } from '../../shared/workLogBatch';
import type { WorkLogTemplate } from '../../shared/workLogTemplates';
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

export function WorkLogFormFields({ template, values, employeeId, entryId, manager = false, offline = false, onChange }: {
  template: WorkLogTemplate;
  values: Record<string, WorkLogFieldValue>;
  employeeId?: string;
  entryId?: string;
  manager?: boolean;
  offline?: boolean;
  onChange: (fieldId: string, value: WorkLogFieldValue) => void;
}) {
  const visible = template.fields.filter(field => Boolean(field.managerOnly) === manager && workLogFieldVisible(field, values));
  const visibleValues = Object.fromEntries(visible.flatMap(field => Object.hasOwn(values, field.id) ? [[field.id, values[field.id]]] : []));
  const groups = new Map<string, typeof visible>();
  for (const field of visible) {
    const section = field.section?.trim() ?? '';
    const existing = groups.get(section);
    if (existing) existing.push(field);
    else groups.set(section, [field]);
  }
  return <div className="grid min-w-0 gap-4">
    {[...groups].map(([section, fields]) => <div className={'grid min-w-0 gap-3' + (section ? ' border-t border-slate-200 pt-3 lg:grid-cols-2' : '')} key={section}>
      {section && <h3 className="font-semibold text-slate-800 lg:col-span-2">{section}</h3>}
      {fields.map(field => <div className={'min-w-0' + (section && ['longText', 'referenceList', 'attachment'].includes(field.kind) ? ' lg:col-span-2' : '')} key={field.id}>
        {offline && ['attachment', 'reference', 'referenceList'].includes(field.kind) ?
          <p className="text-sm text-slate-600">{field.label} · يُستكمل عند الاتصال</p> :
          <WorkLogEntryField field={field} employeeId={employeeId} context={template.profile}
          referenceContext={field.referenceScope === 'visibleStations' ? {
            templateId: template.id, fieldId: field.id, entryId,
            departmentId: workLogReferenceDepartment(template, field, values),
          } : undefined}
          value={field.kind === 'duration' ? workLogDurationValue(field, visibleValues) ?? undefined : values[field.id] ?? (field.kind === 'checkbox' ? false : undefined)}
          onChange={value => onChange(field.id, value)} />}
      </div>)}
    </div>)}
  </div>;
}
