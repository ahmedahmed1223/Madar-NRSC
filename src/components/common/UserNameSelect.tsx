import {
  forwardRef,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Check, Search, X } from 'lucide-react';
import { matchesQuery } from '../../shared/search';

/** Use the same authorized native options, including optgroups and disabled or historical selections. */
export const UserNameSelect = forwardRef<
  HTMLSelectElement,
  ComponentPropsWithoutRef<'select'> & { searchLabel?: string; caption?: ReactNode; onExit?: () => void }
>(function UserNameSelect({ searchLabel = 'بحث بالاسم', caption, onExit, ...props }, ref) {
  const select = useRef<HTMLSelectElement>(null),
    dialog = useRef<HTMLDialogElement>(null);
  const [query, change] = useState('');
  const [open, show] = useState(false);
  const label = useId();
  const selectId = props.id ?? (caption == null ? undefined : label + '-select');
  useEffect(() => {
    if (open) {
      dialog.current?.showModal();
      dialog.current?.querySelector('input')?.focus();
    }
  }, [open]);
  useImperativeHandle(ref, () => select.current!, []);
  const matches = open
    ? Array.from(select.current?.options ?? []).filter(
        (o) =>
          o.value &&
          !o.disabled &&
          !o.closest('optgroup')?.disabled &&
          matchesQuery(query, o.label, o.closest('optgroup')?.label),
      )
    : [];
  const choose = (option: HTMLOptionElement) => {
    const field = select.current;
    if (!field || field.disabled || !field.contains(option) || option.disabled || option.closest('optgroup')?.disabled)
      return;
    if (field.multiple) option.selected = !option.selected;
    else field.selectedIndex = option.index;
    field.dispatchEvent(new Event('change', { bubbles: true }));
    dialog.current?.close();
  };
  return (
    <>
      {caption != null && <label htmlFor={selectId}>{caption}</label>}
      <span
        className="flex min-w-0 max-w-full items-center gap-1 [&>select]:min-w-0 [&>select]:flex-1"
        onBlur={
          onExit
            ? (e) => {
                if (!open && !e.currentTarget.contains(e.relatedTarget)) onExit();
              }
            : undefined
        }
      >
        <select {...props} id={selectId} ref={select} />
        {!props.disabled && (
          <button
            type="button"
            aria-label={searchLabel}
            title={searchLabel}
            aria-haspopup="dialog"
            onMouseDown={event => {
              // WebKit may blur the quick-add field with no relatedTarget before click.
              if (onExit) event.preventDefault();
            }}
            onClick={(e) => {
              e.stopPropagation();
              e.preventDefault();
              change('');
              show(true);
            }}
            className="inline-grid size-11 shrink-0 place-items-center rounded-lg border border-slate-300 bg-white text-teal-800 hover:bg-teal-50 lg:size-9"
          >
            <Search size={16} aria-hidden />
          </button>
        )}
        {open &&
          createPortal(
            <dialog
              ref={dialog}
              aria-labelledby={label}
              dir="rtl"
              className="m-auto w-[min(28rem,94vw)] rounded-xl border border-slate-200 bg-white p-3 text-slate-900 shadow-xl backdrop:bg-slate-950/40"
              onClose={() => {
                show(false);
                select.current?.focus({ preventScroll: true });
              }}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Escape') {
                  e.preventDefault();
                  dialog.current?.close();
                  return;
                }
                if (e.key === 'Enter' && e.target instanceof HTMLInputElement && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (matches.length === 1) choose(matches[0]);
                }
              }}
            >
              <div className="mb-2 flex items-center gap-2">
                <strong id={label} className="flex-1">
                  {searchLabel}
                </strong>
                <button
                  type="button"
                  className="grid size-10 place-items-center"
                  aria-label="إغلاق البحث"
                  onClick={() => dialog.current?.close()}
                >
                  <X size={18} />
                </button>
              </div>
              <input
                type="search"
                value={query}
                placeholder="اكتب جزءًا من الاسم"
                aria-label={searchLabel}
                onChange={(e) => change(e.target.value)}
                className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
              />
              <div className="mt-2 grid max-h-[50dvh] overflow-auto">
                {!matches.length && (
                  <p role="status" className="p-3 text-sm">
                    لا يوجد اسم مطابق.
                  </p>
                )}
                {matches.slice(0, 100).map((o) => (
                  <button
                    type="button"
                    key={o.index}
                    className="flex min-h-11 items-center gap-2 rounded-lg p-2 text-start text-sm hover:bg-slate-100"
                    onClick={() => choose(o)}
                  >
                    <span className="flex-1">{o.label}</span>
                    {o.closest('optgroup')?.label && <small>{o.closest('optgroup')?.label}</small>}
                    {o.selected && <Check size={16} />}
                  </button>
                ))}
                {matches.length > 100 && (
                  <p className="p-2 text-xs">أول ١٠٠ نتيجة. اكتب جزءًا أطول من الاسم لتضييق البحث.</p>
                )}
              </div>
            </dialog>,
            document.body,
          )}
      </span>
    </>
  );
});
