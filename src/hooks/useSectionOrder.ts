import { useEffect, useState } from 'react';
import { mergeSectionOrder, sectionOrderFor, type NavSectionId } from '../shared/navigation';
import type { User } from '../types';

const changeEvent = 'madar:section-order';
export function useSectionOrder(user?: User | null) {
  const defaults = sectionOrderFor(user);
  const key = 'madar:section-order:' + user?.id;
  const [local, setLocal] = useState<{ key: string; order: NavSectionId[] }>();
  const [temporary, setTemporary] = useState(false);
  const read = () => {
    try { return mergeSectionOrder(defaults, JSON.parse(localStorage.getItem(key) || 'null')); }
    catch { return defaults; }
  };
  const order = local?.key === key ? local.order : read();
  useEffect(() => {
    const reset = () => setLocal(undefined);
    window.addEventListener(changeEvent, reset);
    window.addEventListener('storage', reset);
    return () => {
      window.removeEventListener(changeEvent, reset);
      window.removeEventListener('storage', reset);
    };
  }, []);
  const save = (next?: NavSectionId[]) => {
    if (!user) return;
    try {
      if (next) localStorage.setItem(key, JSON.stringify(next));
      else localStorage.removeItem(key);
      window.dispatchEvent(new Event(changeEvent));
      setTemporary(false);
    } catch { setTemporary(true); }
    setLocal({ key, order: next ?? defaults });
  };
  return { order, save, temporary };
}
