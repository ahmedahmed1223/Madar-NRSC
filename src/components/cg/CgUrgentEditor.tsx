import { useState } from 'react';
import { CgEditorForm, CgError, CgFields, cgButton, cgPrimary, cgRow } from './CgControls';
import type { CgField } from './cgApi';

export function CgUrgentEditor({ title, fields, values, enabled, busy, blocked, stale, error, onValues, onEnabled, onSave, onCancel }: {
  title: string;
  fields: CgField[];
  values: Record<string, string>;
  enabled: boolean;
  busy: boolean;
  blocked: boolean;
  stale: boolean;
  error?: string;
  onValues: (values: Record<string, string>) => void;
  onEnabled: (value: boolean) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const [original] = useState({ values, enabled });
  const dirty = original.values !== values || original.enabled !== enabled;
  return <CgEditorForm title={title} onSubmit={event => { event.preventDefault(); if (!busy && !blocked && !stale) onSave(); }}>
    <fieldset disabled={busy} className="min-w-0 space-y-2">
      <CgFields fields={fields} values={values} onChange={onValues} expanded />
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={enabled} onChange={event => onEnabled(event.target.checked)} /> تفعيل العاجل
      </label>
    </fieldset>
    <CgError error={error} />
    {stale && <p role="status" className="text-sm text-amber-900">تغيّر جدول العواجل. يمكنك نسخ النص هنا ثم فتح الصف مجددًا للمراجعة.</p>}
    <div className={cgRow}>
      <button type="submit" className={cgPrimary} disabled={busy || blocked || stale}>{busy ? 'جارٍ الحفظ…' : 'حفظ العاجل'}</button>
      <button type="button" className={cgButton} disabled={busy} data-dismiss-inline={dirty ? 'dirty' : 'clean'} onClick={onCancel}>إلغاء</button>
    </div>
  </CgEditorForm>;
}
