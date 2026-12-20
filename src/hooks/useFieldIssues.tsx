import { useEffect, useId, useRef, useState } from 'react';

/** Translate native field constraints without losing native submit blocking or keyboard focus. */
export function useFieldIssues(open: boolean) {
  const prefix = useId();
  const [issues, setIssues] = useState<Record<string, string>>({});
  const first = useRef<HTMLElement | null>(null);
  const issueId = (name: string) => `${prefix}-${name}-error`;
  const reset = () => setIssues({});
  useEffect(() => {
    if (!open) setIssues({});
  }, [open]);

  const report = (name: string, message: string, field: HTMLElement | null) => {
    setIssues(current => ({ ...current, [name]: message }));
    // One submit can fire several invalid events. Reveal only the first failed control.
    if (first.current || !field) return;
    first.current = field;
    requestAnimationFrame(() => {
      first.current = null;
      if (!field.isConnected) return;
      field.focus({ preventScroll: true });
      field.scrollIntoView({ block: 'center', inline: 'nearest' });
    });
  };
  const props = (name: string, message: string) => ({
    'aria-invalid': issues[name] ? true : undefined,
    'aria-describedby': issues[name] ? issueId(name) : undefined,
    onInvalid: (event: React.SyntheticEvent<HTMLElement>) => {
      event.preventDefault();
      report(name, message, event.currentTarget);
    },
    onChangeCapture: () => {
      if (issues[name]) setIssues(current => ({ ...current, [name]: '' }));
    },
  });
  const hint = (name: string) => issues[name] && (
    <span id={issueId(name)} role="alert" className="mt-1 block text-xs font-semibold text-red-700">{issues[name]}</span>
  );
  return { props, hint, report, reset };
}
