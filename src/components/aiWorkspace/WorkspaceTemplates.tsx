import { useEffect, useRef, useState } from 'react';
import { BookOpen } from 'lucide-react';
import { apiFetch } from '../../services/http';
import { aiWorkspaceMemoryStateSchema, type AiWorkspaceMemoryItem } from '../../shared/aiWorkspaceMemory';

export function WorkspaceTemplates({ available, insert }: { available: number; insert: (text: string) => void }) {
  const [items, setItems] = useState<AiWorkspaceMemoryItem[]>();
  const [error, setError] = useState(false);
  const [selected, setSelected] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const load = async (open: boolean) => {
    request.current?.abort();
    setItems(undefined);
    setError(false);
    setSelected('');
    if (!open) return;
    const current = new AbortController();
    request.current = current;
    try {
      const result = await apiFetch<{ data: unknown }>('/api/v1/ai-workspace/memory', { signal: current.signal });
      if (!current.signal.aborted) setItems(aiWorkspaceMemoryStateSchema.parse(result.data).items.filter(row => row.template && row.enabled));
    } catch { if (!current.signal.aborted) setError(true); }
  };
  const row = items?.find(item => item.id === selected);
  const panel = useRef<HTMLDetailsElement>(null);
  return <details ref={panel} onToggle={event => void load(event.currentTarget.open)} className="aiw-template-library">
    <summary><BookOpen size={15} aria-hidden="true" />قوالب الطلبات</summary>
    {error ? <p role="alert">تعذّر تحميل القوالب. أعد فتح القائمة.</p> :
      !items ? <span>جارٍ التحميل…</span> :
      !items.length ? <p>أنشئ قالبًا من «ذاكرتي» باختيار «قالب طلب».</p> :
      <div className="grid min-w-0 gap-2 py-2">
        <select aria-label="اختر قالب طلب" value={selected} onChange={event => setSelected(event.target.value)}>
          <option value="">اختيار قالب</option>
          {items.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select>
        {row && <>
          <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">{row.text}</p>
          {row.text.length > available ? <p role="alert">لا توجد مساحة كافية لإضافة القالب إلى نصك.</p>
            : <button type="button" onClick={() => { insert(row.text); if (panel.current) panel.current.open = false; }}>
              إضافة إلى الرسالة
            </button>}
        </>}
      </div>}
  </details>;
}
