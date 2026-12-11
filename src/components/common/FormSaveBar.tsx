import { useEffect, useState, type ReactNode } from 'react';
import type { FormDraftStatus } from '../../hooks/useFormDraft';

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
    : draft?.dirty || draft?.recovered ? 'مسودة محفوظة على هذا الجهاز' : status);
  return (
    <div data-form-save-bar className={`flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-slate-200 bg-white py-2 ${docked && !keyboardOpen ? 'sticky bottom-0 z-20' : ''} ${className}`}>
      {feedback && <p role={!saving && (error || draft?.error) ? 'alert' : 'status'} aria-label={statusLabel}
        className={'min-w-0 text-xs [overflow-wrap:anywhere] ' + (!saving && (error || draft?.error) ? 'font-semibold text-rose-700' : 'text-slate-700')}>{feedback}</p>}
      <div className="ms-auto flex min-w-0 flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}
