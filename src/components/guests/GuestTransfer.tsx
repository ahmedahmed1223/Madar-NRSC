import { useEffect, useRef, useState } from 'react';
import { Download, Upload, RefreshCw } from 'lucide-react';
import { Modal } from '../common/Modal';
import { ShowMore, useIncremental } from '../common/ShowMore';
import { SearchableSelect } from '../common/SearchableSelect';
import { apiFetch, ApiError } from '../../services/http';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { readBulletinWorkbook } from '../../services/bulletinWorkbook';
import { downloadCsv } from '../../services/csvExport';
import { downloadWorkbook } from '../../services/workFocusExport';
import { spreadsheetZip, type SpreadsheetSheet } from '../../shared/spreadsheetWorkbook';
import { guestCsvRows, guestExportRows, guestRowLimit, mapGuestSheet, organizationName,
  type GuestProfile, type GuestReview, type GuestRow } from '../../shared/guestTransfer';
import { normalizeArabic } from '../../shared/search';

const input = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900';
const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50';
const primary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50';
type Summary = { total: number; organizations: { name: string; count: number }[] };
type Workbook = Awaited<ReturnType<typeof readBulletinWorkbook>>;
type Props = { mode: 'import' | 'export'; selected: string[]; actorId: string; onClose: (notice?: string) => void };

async function saveExcel(guests: GuestProfile[], contacts: boolean, fileName: string) {
  const sheets: SpreadsheetSheet[] = [];
  for (let start = 0; start < guests.length || start === 0; start += guestRowLimit) {
    sheets.push({ title: 'الضيوف ' + (sheets.length + 1), filter: true, widths: [30, 32, 26, 24, 22, 34, 50],
      rows: guestExportRows(guests.slice(start, start + guestRowLimit), contacts) });
  }
  await downloadWorkbook(spreadsheetZip(sheets), fileName + '.xlsx');
}

export function GuestTransfer({ mode, selected, actorId, onClose }: Props) {
  const importing = mode === 'import';
  const [summary, setSummary] = useState<Summary>();
  const [scope, setScope] = useState(selected.length ? 'selected' : 'all');
  const [group, setGroup] = useState('');
  const [contacts, setContacts] = useState(false);
  const [format, setFormat] = useState('xlsx');
  const [book, setBook] = useState<Workbook>();
  const [sheet, setSheet] = useState(0);
  const [rows, setRows] = useState<GuestRow[]>([]);
  const [review, setReview] = useState<GuestReview[]>([]);
  const [checked, setChecked] = useState(new Set<number>());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const current = useRef<AbortController | null>(null);
  const [retry, setRetry] = useState(0);

  async function request<T>(path: string, body: object, signal: AbortSignal) {
    const response = await apiFetch<{ data: T }>('/api/v1/guests/transfer/' + path, {
      method: 'POST', json: { actorId, ...body }, signal, cache: 'no-store',
    });
    if (signal.aborted || apiService.getCurrentUser().id !== actorId) throw new Error('تغيّر الحساب. أعد فتح دليل الضيوف.');
    return response.data;
  }
  async function run(job: (signal: AbortSignal) => Promise<void>) {
    if (current.current) return;
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setError('');
    try { await job(controller.signal); }
    catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof ApiError && err.status === 403) { setReview([]); setRows([]); setSummary(undefined); }
      setError(err instanceof Error ? err.message : 'تعذّر إتمام العملية. أعد المحاولة.');
    } finally {
      if (current.current === controller) { current.current = null; setBusy(false); }
    }
  }

  useEffect(() => {
    if (!importing) void run(async signal => setSummary(await request<Summary>('summary', {}, signal)));
    return () => { current.current?.abort(); current.current = null; };
  }, [retry]);

  async function preview(items: GuestRow[], signal: AbortSignal) {
    setReview([]);
    setRows(items);
    setGroup('');
    if (new Blob([JSON.stringify(items)]).size > 4_900_000) throw new Error('حجم البيانات كبير. قسّم الورقة ثم أعد المحاولة.');
    const results = await request<GuestReview[]>('preview', { rows: items }, signal);
    setChecked(new Set(results.filter(item => item.status === 'ready').map(item => item.row)));
    setReview(results);
  }
  function openFile(file: File) {
    void run(async signal => {
      setBook(undefined); setSheet(0); setReview([]); setRows([]);
      if (/\.xlsx$/i.test(file.name)) {
        const workbook = await readBulletinWorkbook(file);
        setBook(workbook);
        await preview(mapGuestSheet(await workbook.readSheet(0)), signal);
      } else if (/\.csv$/i.test(file.name) && file.size <= 8 * 1024 * 1024) {
        const csv = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
        await preview(mapGuestSheet(guestCsvRows(csv)), signal);
      } else throw new Error('اختر ملف Excel بصيغة XLSX أو CSV بترميز UTF-8 حتى 8 ميغابايت.');
    });
  }

  const grouped = new Map<string, string>();
  for (const item of review) {
    const name = organizationName(item.guest.organization);
    grouped.set(normalizeArabic(name), name);
  }
  const visible = group ? review.filter(item => normalizeArabic(item.guest.organization) === group) : review;
  const ready = visible.filter(item => item.status === 'ready');
  const invalid = visible.filter(item => item.status === 'invalid').length;
  const picked = ready.filter(item => checked.has(item.row));
  const page = useIncremental(visible, 30, group + ':' + sheet);
  const count = scope === 'selected' ? selected.length : scope === 'organization'
    ? summary?.organizations.find(item => item.name === group)?.count ?? 0 : summary?.total ?? 0;

  function confirmImport() {
    void run(async signal => {
      try {
        const result = await request<{ count: number }>('import', { rows: picked.map(({ row, guest }) => ({ row, guest })) }, signal);
        await dataStore.pull();
        onClose('اكتمل الاستيراد. أُضيف ' + result.count + ' من الضيوف إلى المكتبة.');
      } catch (err) {
        setReview([]);
        if (err instanceof ApiError) throw err;
        throw new Error('تعذّر تأكيد نتيجة الحفظ. أعد المعاينة للتحقق من الضيوف الموجودين قبل المحاولة مجددًا.');
      }
    });
  }
  function download() {
    void run(async signal => {
      const guests = await request<GuestProfile[]>('export', { scope, includeContacts: contacts,
        ...(scope === 'selected' && { ids: selected }), ...(scope === 'organization' && { organization: group }) }, signal);
      const name = 'مدار-الضيوف-' + new Date().toISOString().slice(0, 10);
      if (format === 'xlsx') await saveExcel(guests, contacts, name);
      else downloadCsv(name, guestExportRows(guests, contacts));
      onClose('أُعدّ ملف يضم ' + guests.length + ' من الضيوف.');
    });
  }

  return <Modal isOpen onClose={() => { if (!busy) onClose(); }}
    title={importing ? 'استيراد الضيوف' : 'تصدير الضيوف'} maxWidth={importing ? '4xl' : 'lg'}>
    <fieldset className="min-w-0 space-y-3 text-sm text-slate-800" disabled={busy}>
      {importing ? <>
        <p>اختر ملف Excel أو CSV بترميز UTF-8. ابدأ بصف العناوين ثم أضف حتى 1999 ضيفًا. الاسم الكامل مطلوب. نسّق عمود الهاتف كنص للحفاظ على الأصفار.</p>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid min-w-0 grow basis-52 gap-1 font-semibold">ملف الضيوف
            <input type="file" accept=".xlsx,.csv" className={input + ' py-2'} onChange={e => {
              const file = e.target.files?.[0]; if (file) openFile(file);
            }} />
          </label>
          <button type="button" className={button} onClick={() => void run(() => saveExcel([], true, 'نموذج-الضيوف'))}>
            <Download size={16} aria-hidden /> تنزيل نموذج Excel
          </button>
        </div>
        {book && book.names.length > 1 && <label className="grid gap-1">ورقة العمل
          <select className={input} value={sheet} onChange={e => {
            const index = Number(e.target.value);
            setSheet(index); setRows([]); setReview([]);
            void run(async signal => preview(mapGuestSheet(await book.readSheet(index)), signal));
          }}>
            {book.names.map((name, i) => <option key={i} value={i}>{name}</option>)}
          </select>
        </label>}
        {review.length > 0 && <>
          <label className="grid gap-1">جهة الاستيراد
            <select className={input} value={group} onChange={e => setGroup(e.target.value)}>
              <option value="">جميع الجهات</option>
              {[...grouped].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <p role="status" className="font-semibold">جاهز للإضافة {ready.length} · مكرر {visible.length - ready.length - invalid} · غير صالح {invalid}</p>
          <p className="text-xs text-slate-600">تُستبعد المطابقات بالاسم والجهة معًا، أو بالهاتف أو البريد. تبقى سجلات المكتبة كما هي.</p>
          <div className="flex flex-wrap gap-2">
            <button className={button} type="button" onClick={() => setChecked(new Set([...checked, ...ready.map(item => item.row)]))}>تحديد كل الجاهزين</button>
            <button className={button} type="button" onClick={() => setChecked(new Set())}>إلغاء التحديد</button>
          </div>
          <ul className="max-h-72 divide-y divide-slate-200 overflow-y-auto rounded-lg border border-slate-200 px-2">
            {page.visible.map(({ row, guest, status, issue }) => <li key={row}>
              <label className="flex min-h-11 flex-wrap items-center gap-2 py-2">
                <input type="checkbox" className="size-5 shrink-0" aria-label={'استيراد الصف ' + row}
                  disabled={status !== 'ready'} checked={checked.has(row) && status === 'ready'} onChange={e => {
                    const next = new Set(checked);
                    if (e.target.checked) next.add(row); else next.delete(row);
                    setChecked(next);
                  }} />
                <div className="min-w-0 grow basis-52 [overflow-wrap:anywhere]">
                  <span className="font-bold">{row} · {guest.fullName || 'اسم مفقود'}</span>
                  <p className="text-xs text-slate-600">{[guest.organization, guest.jobTitle, guest.specialty].filter(Boolean).join(' · ')}</p>
                  <p className="text-xs text-slate-600"><bdi>{guest.phone}</bdi> <bdi>{guest.email}</bdi></p>
                  {guest.notes && <p className="line-clamp-2 text-xs text-slate-600">{guest.notes}</p>}
                </div>
                <span className={status === 'ready' ? 'text-emerald-800' : 'text-amber-800'}>{issue || 'جاهز'}</span>
              </label>
            </li>)}
          </ul>
          <ShowMore remaining={page.remaining} onMore={page.showMore} noun="صف" />
        </>}
        {!!rows.length && !review.length && !busy && <button type="button" className={button} onClick={() => void run(signal => preview(rows, signal))}>
          <RefreshCw size={16} aria-hidden /> إعادة المعاينة
        </button>}
      </> : <>
        {summary ? <>
          <label className="grid gap-1">نطاق التصدير
            <select className={input} value={scope} onChange={e => setScope(e.target.value)}>
              <option value="all">المكتبة كاملة ({summary.total})</option>
              <option value="selected" disabled={!selected.length}>الضيوف المحددون ({selected.length})</option>
              <option value="organization">جهة محددة</option>
            </select>
          </label>
          {scope === 'organization' && <SearchableSelect label="جهة التصدير" aria-label="جهة التصدير" className={input}
            value={group} onChange={setGroup} options={[{ value: '', label: 'اختر الجهة', fixed: true },
              ...summary.organizations.map(item => ({ value: item.name, label: item.name + ' (' + item.count + ')' }))]} />}
          <label className="grid gap-1">صيغة الملف
            <select className={input} value={format} onChange={e => setFormat(e.target.value)}>
              <option value="xlsx">Excel (.xlsx)</option><option value="csv">CSV (UTF-8)</option>
            </select>
          </label>
          <p>يشمل الملف الاسم والجهة والمسمى الوظيفي والتخصص.</p>
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" className="size-5" checked={contacts} onChange={e => setContacts(e.target.checked)} />
            تضمين الهاتف والبريد الإلكتروني والملاحظات
          </label>
        </> : !busy && <button type="button" className={button} onClick={() => setRetry(n => n + 1)}>إعادة تحميل الدليل</button>}
      </>}
      {busy && <p role="status">جارٍ معالجة البيانات…</p>}
      {error && <p role="alert" className="text-rose-800">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 pt-3">
        <button className={button} type="button" onClick={() => onClose()}>إلغاء</button>
        {importing ? <button className={primary} type="button" disabled={!picked.length} onClick={confirmImport}>
          <Upload size={16} aria-hidden /> تأكيد استيراد المحدّد ({picked.length})
        </button> : <button className={primary} type="button" disabled={!summary || !count} onClick={download}>
          <Download size={16} aria-hidden /> تنزيل الملف ({count})
        </button>}
      </div>
    </fieldset>
  </Modal>;
}
