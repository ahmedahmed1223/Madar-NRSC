import { Bookmark, ChevronDown, Trash2 } from 'lucide-react';
import { WORK_LOG_REFERENCE_LABELS, type WorkLogField } from '../../shared/workLogTemplates';
import { confirmDialog } from '../../services/dialogs';
import { formButton, workLogFieldLabels, workLogLimit } from './WorkLogTemplateEditor';

export function WorkLogFieldLibrary({ fields, onRemove }: { fields: WorkLogField[]; onRemove: (id: string) => void }) {
  return (
    <details className="group min-w-0 rounded-xl border border-slate-200 bg-white">
      <summary className="flex min-h-12 cursor-pointer items-center gap-2 rounded-xl px-4 py-3 font-bold text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600">
        <Bookmark size={16} aria-hidden="true" />مكتبة الحقول في هذا النطاق
        <span className="ms-auto font-mono text-xs text-slate-700">{fields.length} / {workLogLimit}</span>
        <ChevronDown size={16} aria-hidden="true" className="shrink-0 text-slate-700 group-open:rotate-180" />
      </summary>
      <div className="border-t border-slate-200 px-4 py-3">
        <p className="text-slate-700">
          احفظ حقول النموذج هنا لإعادة استخدامها. تصبح الحقول متاحة في نافذة إعادة الاستخدام بعد حفظ إعدادات النطاق.
        </p>
        {fields.length > 0 && <ul className="mt-2 divide-y divide-slate-200" aria-label="الحقول القابلة لإعادة الاستخدام">
          {fields.map(field => <li key={field.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0">
              <p className="break-words font-semibold text-slate-900">{field.label}</p>
              <p className="text-xs text-slate-700">{workLogFieldLabels[field.kind]}
                {field.referenceKind && <> · {WORK_LOG_REFERENCE_LABELS[field.referenceKind]}</>}
                {field.required && ' · إلزامي'}</p>
            </div>
            <button type="button" className={formButton + ' text-rose-700'} aria-label={'حذف ' + field.label + ' من مكتبة الحقول'}
              onClick={async () => {
                if (await confirmDialog({ title: 'حذف حقل محفوظ', message: 'سيُزال «' + field.label + '» من هذه المكتبة عند حفظ الإعدادات.',
                  confirmLabel: 'حذف من المكتبة', danger: true })) onRemove(field.id);
              }}><Trash2 size={16} aria-hidden="true" />حذف من المكتبة</button>
          </li>)}
        </ul>}
      </div>
    </details>
  );
}
