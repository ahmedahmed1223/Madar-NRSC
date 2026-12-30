import { useLayoutEffect, useState } from 'react';

/** A receipt only animates its matching, visible label in the confirmation commit. */
export function statusReceipt(id: string, previous: string, next: string, ok: boolean | void) {
  if (ok !== true || !id || !next || previous === next) return null;
  let target: HTMLElement | null = null;
  let consumed = false;
  const attach = (node: HTMLElement | null) => { target = node; };
  return {
    ref: (key: string, value: string) => key === id && value === next ? attach : undefined,
    play() {
      if (consumed) return;
      consumed = true;
      const el = target;
      if (!el || document.documentElement.classList.contains('reduce-motion') ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches || el.closest('[data-layout="broadcast"]')) return;
      const clear = () => {
        el.classList.remove('madar-count-changed');
        el.removeEventListener('animationend', clear);
        el.removeEventListener('animationcancel', clear);
      };
      el.classList.add('madar-count-changed');
      el.addEventListener('animationend', clear);
      el.addEventListener('animationcancel', clear);
      return clear;
    },
  };
}

export function useConfirmedStatusMotion() {
  const [receipt, setReceipt] = useState<ReturnType<typeof statusReceipt>>(null);
  useLayoutEffect(() => receipt?.play(), [receipt]);
  return {
    confirmStatus(id: string, previous: string, next: string, ok: boolean | void) {
      setReceipt(statusReceipt(id, previous, next, ok));
    },
    statusRef: (id: string, value: string) => receipt?.ref(id, value),
  };
}
