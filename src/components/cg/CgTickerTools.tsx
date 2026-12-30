import { useState } from 'react';
import { Modal } from '../common/Modal';
import { apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { bridgePath, cgCommand, useCgCommand, useCgQuery } from './cgApi';
import { CgDestination, CgError, CgPager, cgAir, cgButton, cgInput, cgPrimary, cgRow } from './CgControls';
import type { Draft } from './CgTicker';
import { compareTicker } from '../../shared/tickerComparison';

type Tool = 'paste' | 'txt' | 'sheet' | 'sets' | 'backups';
const titles: Record<Tool, string> = {
  paste: 'لصق أخبار', txt: 'استيراد TXT', sheet: 'استيراد الجدول', sets: 'المجموعات المحفوظة', backups: 'النسخ الاحتياطية',
};

interface ImportPreview { review: string; items: string[]; currentItems?: string[]; identical?: boolean; cancelsSchedule?: boolean; duplicates?: number }
interface SavedSets { items: { name: string; count: number; index: number; revision: string; canManage: boolean }[] }
interface BackupState { list?: { items: { id: string; savedAt: number }[]; page: number; pageCount: number }; preview?: ImportPreview }

export function CgTickerTools({ stationId, draft, canAir, canRestore, canPullSheet, onSaved }: {
  stationId: string; draft: Draft; canAir: boolean; canRestore: boolean; canPullSheet: boolean; onSaved: () => Promise<unknown>;
}) {
  const [tool, setTool] = useState<Tool | null>(null);
  const available: Tool[] = ['paste', 'txt', 'sets'];
  if (canRestore) available.push('backups');
  if (canPullSheet) available.push('sheet');
  return <>
    <details className="space-y-2">
      <summary className="min-h-11 cursor-pointer font-semibold">الاستيراد والمجموعات والنسخ</summary>
      <div className={cgRow}>{available.map(item => <button className={cgButton} type="button" key={item} onClick={() => setTool(item)}>{titles[item]}</button>)}</div>
    </details>
    {tool && <CgTickerTool key={tool} tool={tool} stationId={stationId} draft={draft} canAir={canAir} onSaved={onSaved} onClose={() => setTool(null)} />}
  </>;
}

function CgTickerTool({ stationId, tool, draft, canAir, onSaved, onClose }: {
  stationId: string; tool: Tool; draft: Draft; canAir: boolean; onSaved: () => Promise<unknown>; onClose: () => void;
}) {
  const [revision] = useState(draft.revision);
  const [text, setText] = useState('');
  const [file, setFile] = useState<File>();
  const [page, setPage] = useState(0);
  const [target, setTarget] = useState<'draft' | 'air'>('draft');
  const [backupId, setBackupId] = useState('');
  const [preview, setPreview] = useState<ImportPreview>();
  const [name, setName] = useState('');
  const stale = draft.revision !== revision;
  const sets = useCgQuery<SavedSets>(tool === 'sets' ? bridgePath(stationId, '/ticker/sets') : null);
  const backups = useCgQuery<BackupState>(tool === 'backups' ? bridgePath(stationId, '/ticker/backups?page=' + page) : null);
  const command = useCgCommand();
  const current = preview?.currentItems ?? (tool === 'backups' || target === 'air' ? undefined : draft.items);
  const comparison = preview && current ? compareTicker(current, preview.items) : undefined;
  const snapshot = current?.length ? 'data:text/plain;charset=utf-8,' + encodeURIComponent(current.join('\r\n')) : undefined;

  async function importData(confirm: boolean, selectedBackup = backupId): Promise<ImportPreview | undefined> {
    const review = confirm ? preview?.review : undefined;
    if (tool === 'paste') {
      const result = await cgCommand<{ paste?: ImportPreview }>(stationId, '/ticker', { action: confirm ? 'apply_paste' : 'preview_paste', revision, text, review });
      return result?.paste;
    }
    if (tool === 'txt' && file) {
      const query = new URLSearchParams({ action: confirm ? 'apply' : 'preview', revision });
      if (review) query.set('review', review);
      return apiFetch<ImportPreview>(bridgePath(stationId, '/ticker/txt?' + query), {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
      });
    }
    if (tool === 'sheet') return cgCommand<ImportPreview>(stationId, '/ticker/sheet', { action: confirm ? 'apply' : 'preview', target, review });
    if (tool === 'backups') {
      const result = await cgCommand<BackupState>(stationId, '/ticker/backups', { action: confirm ? 'restore' : 'preview', id: selectedBackup, review, page });
      return result?.preview;
    }
    return undefined;
  }
  const importOrApply = (selectedBackup?: string) => command.run(async () => {
    const confirm = Boolean(preview) && !selectedBackup;
    if (confirm && stale) return;
    if (confirm && (tool === 'backups' || tool === 'sheet' && target === 'air') && !canAir) return;
    if (selectedBackup) { setBackupId(selectedBackup); setPreview(undefined); }
    try {
      const result = await importData(confirm, selectedBackup);
      if (confirm) onClose();
      else if (result) setPreview(result);
    } finally {
      if (confirm) await onSaved();
    }
  });
  const setAction = (action: string, item?: SavedSets['items'][number]) => command.run(async () => {
    try {
      await cgCommand(stationId, '/ticker/sets', { action, index: item?.index, revision: item?.revision, draftRevision: draft.revision, name: action === 'save' ? name.trim() : undefined });
      if (action === 'save') setName('');
      if (action === 'load') onClose();
    } finally { await Promise.all([sets.refresh(), onSaved()]); }
  });

  return <Modal isOpen onClose={() => { if (!command.busy) onClose(); }} title={titles[tool]} maxWidth="4xl">
    {(tool === 'backups' || tool === 'sheet' && target === 'air') && <CgDestination />}
    <div className="space-y-3">
      <CgError error={command.error || sets.error || backups.error} />
      {stale && <p role="alert">تغيّرت المسودة. أغلق النافذة وافتح الأداة مرة أخرى.</p>}
      {tool === 'paste' && <label className="grid gap-1">خبر في كل سطر<textarea className={cgInput} rows={6} value={text} onChange={event => { setText(event.target.value); setPreview(undefined); }} /></label>}
      {tool === 'txt' && <label className="grid gap-1">ملف العناوين<input type="file" accept=".txt,text/plain" className={cgInput} onChange={event => { setFile(event.target.files?.[0]); setPreview(undefined); }} /></label>}
      {tool === 'sheet' && <label className="grid gap-1">وجهة الاستيراد<select className={cgInput} value={target} onChange={event => {
        setTarget(event.target.value === 'air' ? 'air' : 'draft'); setPreview(undefined);
      }}><option value="draft">المسودة</option><option value="air" disabled={!canAir}>الشريط المنشور</option></select></label>}
      {tool === 'sets' && <>
        <form className={cgRow} onSubmit={event => { event.preventDefault(); void setAction('save'); }}>
          <input aria-label="اسم المجموعة" className={cgInput + ' sm:max-w-xs'} maxLength={120} required value={name} onChange={event => setName(event.target.value)} />
          <button className={cgPrimary} disabled={command.busy || stale || !draft.items.length || !name.trim()}>حفظ المسودة كمجموعة</button>
        </form>
        {sets.pending && <p role="status">جارٍ تحميل المجموعات…</p>}
        {sets.data?.items.map(item => <div key={item.index} className={cgRow + ' justify-between border-t border-slate-200 py-2'}>
          <p>{item.name} · {item.count} خبر</p><div className={cgRow}>
            <button type="button" className={cgButton} disabled={command.busy || stale} onClick={async () => {
              if (await confirmDialog('استبدال أخبار المسودة بالمجموعة المحفوظة؟')) void setAction('load', item);
            }}>تحميل</button>
            {item.canManage && <>
              <button type="button" className={cgButton} disabled={command.busy || stale || !draft.items.length} onClick={async () => {
                if (await confirmDialog('استبدال محتوى المجموعة بأخبار المسودة الحالية؟')) void setAction('replace', item);
              }}>تحديث من المسودة</button>
              <button type="button" className={cgButton} disabled={command.busy || stale} onClick={async () => {
                if (await confirmDialog('حذف المجموعة المحفوظة؟')) void setAction('delete', item);
              }}>حذف</button>
            </>}
          </div>
        </div>)}
        {sets.data?.items.length === 0 && <p>لا توجد مجموعات محفوظة.</p>}
      </>}
      {tool === 'backups' && <>
        {backups.pending && <p role="status">جارٍ تحميل النسخ…</p>}
        {backups.data?.list?.items.map(item => <div key={item.id} className={cgRow + ' justify-between border-t border-slate-200 py-2'}>
          <p>{new Date(item.savedAt).toLocaleString('ar')}</p>
          <button type="button" className={cgButton} disabled={command.busy} onClick={() => void importOrApply(item.id)}>معاينة النسخة</button>
        </div>)}
        {backups.data?.list && <CgPager page={backups.data.list.page} count={backups.data.list.pageCount} onPage={next => { setPage(next); setPreview(undefined); }} />}
        {backups.data?.list?.items.length === 0 && <p>لا توجد نسخ احتياطية.</p>}
      </>}
      {preview && <div className="grid gap-3 sm:grid-cols-2">
        {current && <ReviewHeadlines title="الأخبار الحالية" items={current} />}
        {comparison ? <div className="min-w-0 rounded-lg border border-slate-200 p-3">
          <h3 className="font-bold">الأخبار المقترحة</h3>
          <ol className="list-inside list-decimal">{comparison.changes.map(row => <li key={row.index} className="break-words py-1">
            {row.duplicate ? <strong className="text-amber-800">مكرّر · </strong> : row.previous !== undefined
              ? <><strong>تعديل · </strong><del>{row.previous}</del> ← </> : row.before === undefined && <strong>إضافة · </strong>}
            <bdi>{row.text}</bdi>
          </li>)}</ol>
          {comparison.removed.length > 0 && <ReviewHeadlines title="خارج القائمة المقترحة" items={comparison.removed}/>}
        </div> : <ReviewHeadlines title="الأخبار المقترحة" items={preview.items} />}
        {snapshot && <a className={cgButton} href={snapshot} download={'ticker-' + stationId + '-' + new Date().toISOString().slice(0, 10) + '.txt'}>
          حفظ نسخة من العناوين الحالية قبل التطبيق
        </a>}
        {preview.duplicates ? <p>{preview.duplicates} عنوان مكرّر</p> : null}
        {preview.cancelsSchedule && <p className="text-amber-900">سيُلغى الموعد المجدول عند تطبيق التغيير.</p>}
      </div>}
      {tool !== 'sets' && (tool !== 'backups' || preview) && <button type="button"
        className={preview && (tool === 'backups' || target === 'air') ? cgAir : cgPrimary}
        disabled={command.busy || stale || tool === 'txt' && !file || tool === 'paste' && !text.trim() ||
          Boolean(preview?.identical) || Boolean(preview && (tool === 'backups' || target === 'air') && !canAir)}
        onClick={() => void importOrApply()}>{preview ? 'تأكيد التطبيق' : 'معاينة الاستيراد'}</button>}
    </div>
  </Modal>;
}

function ReviewHeadlines({ title, items }: { title: string; items: string[] }) {
  return <div className="min-w-0 rounded-lg border border-slate-200 p-3">
    <h3 className="font-bold">{title}</h3>
    <ol className="list-inside list-decimal">{items.map((item, index) => <li key={index} className="break-words py-1"><bdi>{item}</bdi></li>)}</ol>
    {!items.length && <p>لا توجد عناوين.</p>}
  </div>;
}
