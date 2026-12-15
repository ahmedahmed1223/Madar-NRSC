import { useEffect, useState, type ReactNode } from 'react';
import { Undo2 } from 'lucide-react';
import { ProofreadButton } from '../editor/WritingAids';
import { FieldTool } from '../editor/FieldTool';

/** Offline text review. Keep an undo only while its exact correction is still on screen. */
export function TaskWritingField({ label, value, onChange, maxLength, children }: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  maxLength: number;
  children: ReactNode;
}) {
  const [undo, setUndo] = useState<{ before: string; after: string }>();
  const [tooLong, setTooLong] = useState(false);
  useEffect(() => {
    setUndo(previous => previous?.after === value ? previous : undefined);
    setTooLong(false);
  }, [value]);
  return <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-1 [&>input]:min-h-11 [&>input]:min-w-0 [&>textarea]:min-w-0">
    {children}
    <div className="flex items-center gap-1">
      <ProofreadButton fieldLabel={label} value={value} disabled={!value.trim()} onFix={next => {
        if (next.length > maxLength) { setTooLong(true); return; }
        if (next === value) return;
        setUndo({ before: value, after: next });
        onChange(next);
      }} />
      {undo?.after === value && <FieldTool icon={Undo2} dialog={false} label={'تراجع عن تدقيق ' + label} onClick={() => {
        onChange(undo.before);
        setUndo(undefined);
      }} />}
    </div>
    {tooLong && <p role="alert" className="col-span-2 text-xs text-amber-800">يتجاوز التصحيح حدّ الحقل ({maxLength} حرفًا). اختصر النص أو طبّق التصحيحات منفردة.</p>}
  </div>;
}
