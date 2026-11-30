import { useState } from 'react';
import type { WorkLogConfig, WorkLogField, WorkLogTemplate } from '../../shared/workLogTemplates';
import { Modal } from '../common/Modal';
import { GENERAL_INPUT as input } from './SettingsNav';
import { formButton, formLabel, workLogFieldLabels } from './WorkLogTemplateEditor';

export type WorkLogReuseMode = 'field' | 'template';
export type WorkLogConfigScope = WorkLogConfig & { name: string };

interface Props {
  mode: WorkLogReuseMode;
  scopes: WorkLogConfigScope[];
  currentScope: string;
  destination: string;
  onClose: () => void;
  onUseField: (field: WorkLogField) => void;
  onCloneTemplate: (template: WorkLogTemplate) => void;
}

export function WorkLogReuseDialog({ mode, scopes, currentScope, destination, onClose, onUseField, onCloneTemplate }: Props) {
  const [scopeId, setScopeId] = useState(currentScope);
  const [selected, setSelected] = useState('');
  const source = scopes.find(scope => scope.departmentId === scopeId);
  const fieldGroups = [
    { name: 'مكتبة الحقول', fields: source?.fieldPresets ?? [] },
    ...(source?.templates.map(template => ({ name: template.title, fields: template.fields })) ?? []),
  ];
  const fieldMatches = fieldGroups.flatMap((group, index) => group.fields.map(field => ({ value: index + '/' + field.id, field })));
  const field = fieldMatches.find(match => match.value === selected)?.field;
  const template = source?.templates.find(item => item.id === selected);
  const reusingField = mode === 'field';
  const available = reusingField ? fieldMatches.length > 0 : !!source?.templates.length;

  return <Modal isOpen onClose={onClose} title={reusingField ? 'إعادة استخدام حقل' : 'نسخ نموذج محفوظ'} maxWidth="lg">
    <div className="grid gap-4 text-sm">
      <p className="text-slate-700">تُضاف نسخة قابلة للتعديل إلى «{destination}». احفظ الإعدادات لتطبيقها.</p>
      <label className={formLabel}>النطاق المصدر
        <select className={input} value={scopeId} onChange={event => { setScopeId(event.target.value); setSelected(''); }}>
          {scopes.map(scope => <option key={scope.departmentId} value={scope.departmentId}>{scope.name}</option>)}
        </select>
      </label>
      {available ? reusingField ? (
        <label className={formLabel}>الحقل المصدر
          <select className={input} value={selected} onChange={event => setSelected(event.target.value)}>
            <option value="">اختر حقلًا</option>
            {fieldGroups.map((group, index) => group.fields.length > 0 && <optgroup key={index} label={group.name}>
              {group.fields.map(item => <option key={item.id} value={index + '/' + item.id}>{item.label} · {workLogFieldLabels[item.kind]}</option>)}
            </optgroup>)}
          </select>
        </label>
      ) : (
        <label className={formLabel}>النموذج المصدر
          <select className={input} value={selected} onChange={event => setSelected(event.target.value)}>
            <option value="">اختر نموذجًا</option>
            {source?.templates.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
        </label>
      ) : <p role="status" className="text-slate-700">لا توجد عناصر محفوظة في هذا النطاق.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={reusingField ? !field : !template}
          className="min-h-11 rounded-lg bg-blue-600 px-4 font-bold text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50"
          onClick={() => {
            if (reusingField && field) onUseField(field);
            if (!reusingField && template) onCloneTemplate(template);
          }}>
          {reusingField ? 'إضافة نسخة من الحقل' : 'نسخ النموذج إلى النطاق'}
        </button>
        <button type="button" className={formButton} onClick={onClose}>إلغاء</button>
      </div>
    </div>
  </Modal>;
}
