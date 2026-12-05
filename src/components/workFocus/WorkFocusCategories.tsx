import { useState, type FormEvent } from 'react';
import { Archive, ArchiveRestore, Pencil, Plus } from 'lucide-react';
import { apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import type { WorkFocusCategory } from '../../shared/workFocus';

const api = '/api/v1/work-focus/categories';
const input = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-slate-900 focus-visible:outline-blue-600';
const action = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50';

export function WorkFocusCategories({ categories, reload }: { categories: WorkFocusCategory[]; reload: () => void }) {
  const [draft, setDraft] = useState<{ id?: string; revision?: number; name: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function update(category?: WorkFocusCategory, changes?: { archived: boolean }) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const id = category?.id ?? draft?.id;
      const payload = changes ? { ...changes, revision: category?.revision } : {
        name: draft?.name?.trim(), ...(id && { revision: draft?.revision }),
      };
      await apiFetch<WorkFocusCategory>(id ? api + '/' + encodeURIComponent(id) : api,
        { method: id ? 'PATCH' : 'POST', json: payload });
      setDraft(undefined);
      setNotice(changes ? changes.archived ? 'أُرشف التصنيف.' : 'أُعيد تفعيل التصنيف.' : 'حُفظ التصنيف.');
      reload();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'تعذّر حفظ التصنيف.');
    } finally { setBusy(false); }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (draft?.name.trim()) void update();
  }

  return <section aria-label="إدارة التصنيفات" className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-bold text-slate-900">إدارة التصنيفات</h2>
      {!draft && <button className={action} type="button" disabled={busy} onClick={() => setDraft({ name: '' })}>
        <Plus size={16} aria-hidden="true" />إضافة تصنيف
      </button>}
    </header>
    {draft && <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
      <label className="grid min-w-0 grow gap-1 text-sm font-semibold">اسم التصنيف
        <input className={input} required maxLength={90} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} />
      </label>
      <button className={action + ' bg-blue-700 text-white hover:bg-blue-800'} type="submit" disabled={busy}>حفظ التصنيف</button>
      <button className={action} type="button" disabled={busy} onClick={() => { setDraft(undefined); setError(''); }}>إلغاء</button>
    </form>}
    {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
    {notice && <p role="status" className="text-sm text-emerald-800">{notice}</p>}
    <ul aria-label="تصنيفات المحددات" className="divide-y divide-slate-200">
      {categories.map(category => <li key={category.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2">
        <div className="min-w-0">
          <bdi className="break-words font-semibold">{category.name}</bdi>
          {category.archived && <span className="ms-2 text-sm text-slate-700">مؤرشف</span>}
        </div>
        <div className="flex flex-wrap gap-2">
          <button className={action} type="button" disabled={busy || !!draft}
            aria-label={'تعديل تصنيف ' + category.name} onClick={() => setDraft({ ...category })}>
            <Pencil size={15} aria-hidden="true" />تعديل
          </button>
          <button className={action} type="button" disabled={busy || !!draft}
            aria-label={(category.archived ? 'إعادة تفعيل تصنيف ' : 'أرشفة تصنيف ') + category.name} onClick={async () => {
              if (category.archived || await confirmDialog({
                title: 'أرشفة التصنيف', message: 'تبقى المحددات المرتبطة به قابلة للتصفية، ويتوقف اختياره للمحددات الجديدة.',
                confirmLabel: 'أرشفة التصنيف',
              })) void update(category, { archived: !category.archived });
            }}>
            {category.archived ? <ArchiveRestore size={15} aria-hidden="true" /> : <Archive size={15} aria-hidden="true" />}
            {category.archived ? 'إعادة تفعيل' : 'أرشفة'}
          </button>
        </div>
      </li>)}
    </ul>
  </section>;
}
