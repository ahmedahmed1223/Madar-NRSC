import { useEffect, useState, type FormEvent } from 'react';
import { Link2 } from 'lucide-react';
import { apiFetch } from '../../services/http';
import { matchesQuery } from '../../shared/search';
import type { WorkFocusList } from '../../shared/workFocus';

const input = 'min-h-11 min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-slate-900';
const action = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-800 disabled:opacity-50';

export function ArchiveFocusLink({ materialId }: { materialId: string }) {
  const [open, setOpen] = useState(false);
  const [catalog, setCatalog] = useState<WorkFocusList>();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const eligible = catalog?.items.filter(item => item.canManage && item.state === 'OPEN') ?? [];
  const rows = eligible.filter(item => item.id === selected || matchesQuery(query, item.title, item.category?.name));
  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    setLoading(true);
    setError('');
    void apiFetch<WorkFocusList>('/api/v1/work-focus', { signal: request.signal, cache: 'no-store' })
      .then(data => { if (!request.signal.aborted) setCatalog(data); })
      .catch(() => { if (!request.signal.aborted) setError('تعذّر تحميل المحددات المتاحة.'); })
      .finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [open]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || !selected || !eligible.some(item => item.id === selected)) return;
    setSaving(true);
    setError('');
    try {
      await apiFetch('/api/v1/media-archive/attachments/workFocus/' + encodeURIComponent(selected),
        { method: 'POST', json: { materialId } });
      setNotice('رُبطت المادة بالمحدد.');
      setOpen(false);
      setSelected('');
    } catch (error) {
      setError(error instanceof Error ? error.message : 'تعذّر ربط المادة بالمحدد.');
    } finally { setSaving(false); }
  }

  return <div className="space-y-2">
    {!open && <button className={action} type="button" onClick={() => { setNotice(''); setOpen(true); }}>
      <Link2 size={16} aria-hidden="true" />ربط بمحدد
    </button>}
    {open && <form className="grid min-w-0 gap-2" onSubmit={submit}>
      {loading && <p role="status" className="text-sm">جارٍ تحميل المحددات…</p>}
      {!!eligible.length && <>
        <label className="grid min-w-0 gap-1 text-sm font-semibold">البحث في المحددات
          <input className={input} type="search" value={query} onChange={event => setQuery(event.target.value)} />
        </label>
        <label className="grid min-w-0 gap-1 text-sm font-semibold">المحدد المرتبط
          <select aria-label="المحدد المرتبط" className={input} value={selected} onChange={event => setSelected(event.target.value)}>
            <option value="">اختر محددًا</option>
            {rows.map(item => <option key={item.id} value={item.id}>{[item.title, item.category?.name].filter(Boolean).join(' · ')}</option>)}
          </select>
        </label>
        {!rows.length && <p role="status" className="text-sm">لا توجد محددات مطابقة للبحث.</p>}
      </>}
      {!loading && !error && catalog && !eligible.length && <p role="status" className="text-sm">لا يوجد محدد مفتوح تملك صلاحية تعديله.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={action} disabled={saving || !selected}>حفظ الربط</button>
        <button type="button" className={action} disabled={saving} onClick={() => setOpen(false)}>إلغاء</button>
      </div>
    </form>}
    {notice && <p role="status" className="text-sm text-emerald-800">{notice}</p>}
    {open && error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
  </div>;
}
