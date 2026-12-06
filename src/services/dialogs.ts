/**
 * In-app replacements for window.confirm / alert / prompt: styled, accessible, RTL, and
 * testable. Each call returns a promise; <DialogHost /> (mounted once) shows them in order.
 */

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  focusCancel?: boolean;
  /** Red confirm button for destructive actions (delete, end broadcast…). */
  danger?: boolean;
}

export interface PromptOptions {
  title?: string;
  message?: string;
  label?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  /** Refuse an empty answer. */
  required?: boolean;
  multiline?: boolean;
  /** Show a value to copy (e.g. a temporary password): no cancel, a copy button instead. */
  copyOnly?: boolean;
}

export type DialogRequest =
  | { id: number; kind: 'confirm'; options: ConfirmOptions; resolve: (v: boolean) => void }
  | { id: number; kind: 'alert'; options: ConfirmOptions; resolve: (v: void) => void }
  | { id: number; kind: 'prompt'; options: PromptOptions; resolve: (v: string | null) => void };

type Listener = (queue: DialogRequest[]) => void;
let queue: DialogRequest[] = [];
let seq = 0;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l(queue));

export function onDialogs(l: Listener): () => void {
  listeners.add(l);
  l(queue);
  return () => listeners.delete(l);
}

/** Called by the host when the user answers the front dialog. */
export function settleDialog(id: number, value: unknown) {
  const req = queue.find((r) => r.id === id);
  if (!req) return;
  queue = queue.filter((r) => r.id !== id);
  emit();
  (req.resolve as (v: unknown) => void)(value);
}

/** Destructive wording gets a red confirm button unless the caller says otherwise. */
const DANGER = /حذف|إنهاء|إلغاء|إعادة تهيئة|استعادة|استبدال|تولي|نهائي/;
const asOptions = (o: string | ConfirmOptions): ConfirmOptions => (typeof o === 'string' ? { message: o, danger: DANGER.test(o) } : o);

/** Resolves true when confirmed, false when cancelled (Esc, backdrop, «إلغاء»). */
export function confirmDialog(options: string | ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    queue = [...queue, { id: ++seq, kind: 'confirm', options: asOptions(options), resolve }];
    emit();
  });
}

/** Confirm named changes together so an edit that renames and moves asks only once. */
export function confirmNamedChanges(changes: readonly string[], danger = false): Promise<boolean> {
  if (!changes.length) return Promise.resolve(true);
  return confirmDialog({
    title: 'تأكيد التغييرات',
    message: changes.join('\n'),
    confirmLabel: 'تأكيد التغييرات',
    cancelLabel: 'إلغاء',
    focusCancel: true,
    danger,
  });
}

/** Summarize the changes that can affect how a saved list is used across the app. */
export function describeNamedRows(
  before: readonly { id: string; name: string; archived?: boolean }[],
  after: readonly { id: string; name: string; archived?: boolean }[],
  entity: string,
  ordered = false,
) {
  const afterById = new Map(after.map(item => [item.id, item]));
  const beforeById = new Map(before.map(item => [item.id, item]));
  const changes: string[] = [];
  let destructive = false;
  for (const old of before) {
    const next = afterById.get(old.id);
    if (!next) {
      changes.push('حذف ' + entity + ' «' + old.name + '».');
      destructive = true;
      continue;
    }
    if (old.name !== next.name) changes.push('إعادة تسمية ' + entity + ' «' + old.name + '» إلى «' + next.name + '».');
    if (Boolean(old.archived) !== Boolean(next.archived)) {
      changes.push((next.archived ? 'أرشفة ' : 'إعادة تفعيل ') + entity + ' «' + next.name + '».');
    }
  }
  if (ordered) {
    const retained = before.filter(item => afterById.has(item.id));
    if (after.filter(item => beforeById.has(item.id)).some((item, index) => item.id !== retained[index].id)) {
      changes.push('اعتماد ترتيب العرض الجديد.');
    }
  }
  return { changes, destructive };
}

/** A message that needs acknowledging (use notify() for ordinary errors). */
export function alertDialog(options: string | ConfirmOptions): Promise<void> {
  return new Promise((resolve) => {
    queue = [...queue, { id: ++seq, kind: 'alert', options: asOptions(options), resolve }];
    emit();
  });
}

/** Resolves the typed text, or null when cancelled. */
export function promptDialog(options: PromptOptions): Promise<string | null> {
  return new Promise((resolve) => {
    queue = [...queue, { id: ++seq, kind: 'prompt', options, resolve }];
    emit();
  });
}
