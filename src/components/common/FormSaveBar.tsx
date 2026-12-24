import { AlertCircle, HardDrive, Info, LoaderCircle } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import type { FormDraftStatus } from '../../hooks/useFormDraft';
import { sharedTerminalEnabled } from '../../services/sharedTerminal';

export function FormSaveBar({ children, draft, status, statusLabel, error, saving, docked = true, className = '' }: {
  children: ReactNode;
  draft?: FormDraftStatus;
  status?: string;
  statusLabel?: string;
  error?: string;
  saving?: boolean;
  docked?: boolean;
  className?: string;
}) {
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => setKeyboardOpen(viewport.scale === 1 &&
      window.innerHeight - viewport.height > 100 &&
      !!document.activeElement?.matches('textarea, input:not([type=checkbox]):not([type=radio]), [contenteditable=true]'));
    viewport.addEventListener('resize', update);
    document.addEventListener('focusin', update);
    document.addEventListener('focusout', update);
    update();
    return () => {
      viewport.removeEventListener('resize', update);
      document.removeEventListener('focusin', update);
      document.removeEventListener('focusout', update);
    };
  }, []);

  const feedback = saving ? 'بانتظار تأكيد الخادم…' : error || (draft?.error
    ? 'تعذّر الحفظ على الجهاز'
    : draft?.dirty || draft?.recovered
      ? sharedTerminalEnabled() ? 'مسودة مؤقتة في هذه الصفحة' : 'مسودة محفوظة على هذا الجهاز'
      : status);
  const failed = !saving && Boolean(error || draft?.error);
  const local = !saving && !failed && Boolean(draft?.dirty || draft?.recovered);
  const Indicator = saving ? LoaderCircle : failed ? AlertCircle : local ? HardDrive : Info;
  return (
    <div data-form-save-bar className={`midone-form-save flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-slate-200 bg-white py-2 ${docked && !keyboardOpen ? 'sticky bottom-0 z-20' : ''} ${className}`}>
      {feedback && <p role={failed ? 'alert' : 'status'} aria-label={statusLabel}
        className={'flex min-w-0 items-start gap-1.5 text-xs leading-5 [overflow-wrap:anywhere] ' +
          (failed ? 'font-semibold text-rose-700' : local ? 'text-blue-800' : 'text-slate-700')}>
        <Indicator aria-hidden="true" size={16} className={'mt-0.5 shrink-0 ' + (saving ? 'motion-safe:animate-spin' : '')} />
        <span>{feedback}</span>
      </p>}
      <div className="midone-form-actions ms-auto flex min-w-0 flex-wrap items-center gap-2 [&>button]:min-h-11 [&>button]:max-w-full">{children}</div>
    </div>
  );
}
