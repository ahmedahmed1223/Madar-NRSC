import { useState } from 'react';
import { Fragment } from 'react';
import { ListPlus, Pencil, Plus, RefreshCw, SkipForward, Trash2, Undo2 } from 'lucide-react';
import { Modal } from '../common/Modal';
import { apiFetch } from '../../services/http';
import { CgBulkSelection, cgPartialDeletion, confirmCgDeletion, readCgSelectionPages, updateCgSelection, useCgRowSelection } from './CgBulkSelection';
import { SelectionCheckbox } from '../common/SelectionCheckbox';
import { bridgePath, cgCommand, cgPagePath, type CgField, type CgPage, type CgPanelProps, useCgCommand, useCgQuery } from './cgApi';
import { CgEditorForm, CgError, CgFields, CgIconButton, CgPager, CgReorderButtons, CgTitle, cgButton, cgInput, cgPanel, cgPrimary, cgRow } from './CgControls';
import { CgBulletinActions } from './CgBulletinActions';
import { CgBulletinMedia } from './CgBulletinMedia';
import { bulletinMediaError, bulletinPhotoAccept, checkBulletinPhoto } from './cgBulletinPhoto';

export interface BulletinRow { id: string; values: Record<string, string>; media: string[]; skipped: boolean }
export interface Bulletin {
  id: string; name: string; design: string; revision: number; page: number; pageCount: number; total: number; onAir: boolean;
  fields: CgField[]; rows: BulletinRow[]; canInsert?: boolean; canInsertPhoto?: boolean; playbackSupported: boolean; headlinePaste: boolean; canUploadPhoto: boolean; photoFields?: string[]; imageField?: string | null;
  timing?: { delayFrames: number; introExtraFrames: number; lastRowFrames: number; syncToLoop: boolean };
}
type Designs = { designs: { key: string; label: string }[] };
type RowEdit = { revision: number; rowId?: string; beforeRowId?: string; beforeRank?: number; values: Record<string, string> };
type NameMode = 'create' | 'copy' | 'rename' | 'design';
const iconAction = ' inline-flex items-center justify-center gap-1.5';

export function CgBulletins(props: CgPanelProps) {
  const { station, canEdit } = props;
  const [term, setTerm] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [id, setId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const list = useCgQuery<CgPage>(id ? null : bridgePath(station.id, cgPagePath('/bulletins', page, search)), 0, props.onConnection);
  const open = (next: Bulletin) => { setCreating(false); setId(next.id); };
  if (id) return <CgBulletinEditor key={id} {...props} id={id} onSelect={setId} />;
  return <section className={cgPanel}>
    <CgTitle title="مكتبة الموجز" note={list.data && list.data.total + ' موجز في القائمة'}>
      <button type="button" className={cgButton + iconAction} onClick={() => void list.refresh()}><RefreshCw size={16} aria-hidden="true" />تحديث</button>
      {canEdit && <button type="button" className={cgPrimary + iconAction} onClick={() => setCreating(true)}><Plus size={16} aria-hidden="true" />إنشاء موجز</button>}
    </CgTitle>
    <form className="flex min-w-0 items-center gap-1.5" onSubmit={event => { event.preventDefault(); setSearch(term); setPage(0); }}>
      <input aria-label="بحث الموجز" type="search" className={cgInput + ' flex-1 sm:max-w-sm'} placeholder="ابحث باسم الموجز" value={term} onChange={event => setTerm(event.target.value)} />
      <button className={cgButton}>بحث</button>
    </form>
    <CgError error={list.error} />
    {list.pending && <p role="status">جارٍ تحميل الموجزات…</p>}
    {list.data?.items.length === 0 && <p>لا توجد موجزات محفوظة.</p>}
    <ul className="divide-y divide-slate-200">{list.data?.items.map((item, index) => <li key={item.id ?? index} className="flex min-w-0 items-center justify-between gap-2 py-2">
      <div className="min-w-0"><p dir="auto" className="break-words font-semibold">{item.title}</p><p className="text-xs text-slate-600">{item.rows ?? 0} صف · {item.state === 'on_air' ? 'على الهواء' : 'محفوظ'}</p></div>
      {item.id && <button type="button" className={cgButton} aria-label={'فتح ' + item.title} onClick={() => setId(item.id!)}>فتح</button>}
    </li>)}</ul>
    {list.data && <CgPager page={list.data.page} count={list.data.pageCount} onPage={setPage} />}
    {creating && <CgBulletinName stationId={station.id} mode="create" onClose={() => setCreating(false)} onSaved={open} />}
  </section>;
}

function CgBulletinEditor({ station, canEdit, canAir, onConnection, id, onSelect }: CgPanelProps & { id: string; onSelect: (id: string | null) => void }) {
  const [page, setPage] = useState(0);
  const record = useCgQuery<Bulletin>(bridgePath(station.id, cgPagePath('/bulletins/' + encodeURIComponent(id) + '/editor', page)), 0, onConnection);
  const [rowEdit, setRowEdit] = useState<RowEdit | null>(null);
  const [photoField, setPhotoField] = useState('');
  const [nameMode, setNameMode] = useState<NameMode | null>(null);
  const command = useCgCommand();
  const bulletin = record.data;
  const edit = (body: object, after?: () => void) => command.run(async () => {
    try { await cgCommand(station.id, '/bulletins/editor', { id, page, ...body }); after?.(); }
    finally { await record.refresh(); }
  });
  const adoptBulletin = (saved: Bulletin) => {
    if (saved?.id !== id || !Array.isArray(saved.rows) || !Number.isInteger(saved.revision)) {
      throw new Error('تعذّر تأكيد حفظ الصورة. حدّث الموجز للتحقق من صفوفه.');
    }
    record.adopt(saved);
    if (saved.page !== page) setPage(saved.page);
  };
  const confirmInsertion = (saved: Bulletin, revision: number, previousTotal: number) => {
    if (!Number.isInteger(saved?.revision) || saved.revision <= revision || saved.total !== previousTotal + 1) {
      throw new Error('تعذّر تأكيد موضع الصف. حدّث الموجز وتحقّق من صفوفه قبل إعادة المحاولة.');
    }
  };
  const pendingEdit = Boolean(rowEdit || nameMode);
  const rowSelection = useCgRowSelection<string>(bulletin?.revision);
  const [deleteNotice, setDeleteNotice] = useState('');
  const rowsBlocked = Boolean(pendingEdit || command.busy || record.error || bulletin?.onAir);
  const allSelected = Boolean(bulletin && rowSelection.selected.length && rowSelection.selected.length === bulletin.total);
  const editorPath = '/bulletins/' + encodeURIComponent(id) + '/editor';
  const readBulletin = (number: number) => apiFetch<Bulletin>(bridgePath(station.id, cgPagePath(editorPath, number)), { cache: 'no-store' });
  const selectAllRows = () => command.run(async () => {
    if (!canEdit || rowsBlocked || !bulletin) return;
    try {
      const keys = await readCgSelectionPages(bulletin.revision, async number => {
        const current = await readBulletin(number);
        if (current.id !== id || current.onAir) throw new Error('تعذّر تحديد صفوف هذا الموجز. حدّثه أولًا.');
        return current;
      }, rows => rows.map(row => row.id));
      rowSelection.setSelected(keys);
    } catch (error) { await record.refresh(); throw error; }
  });
  const removeRows = (ids: string[], clear = false) => command.run(async () => {
    if (!canEdit || rowsBlocked || !bulletin || !ids.length || clear && !canAir) return;
    const count = ids.length;
    const title = 'حذف صفوف من «' + bulletin.name + '»؟';
    let confirmed = 0;
    setDeleteNotice('');
    try {
      if (clear) {
        const path = '/bulletins/management';
        const plan = await cgCommand<{ review: string; rowCount: number; pendingCount: number }>(station.id, path + '/review',
          { id, revision: bulletin.revision, operation: 'clear' });
        if (plan.rowCount !== count || !plan.review) throw new Error('تغيّرت صفوف الموجز. حدّثه وأعد التحديد.');
        const note = plan.pendingCount ? 'مواعيد مرتبطة: ' + plan.pendingCount + '. راجع الجدول قبل موعد العرض.' : '';
        if (!await confirmCgDeletion(title, station.name, count, note)) return;
        const result = await cgCommand<{ id: string; revision: number; operation: string }>(station.id, path + '/confirm', { review: plan.review });
        if (result.id !== id || result.operation !== 'clear' || !Number.isInteger(result.revision) || result.revision <= bulletin.revision) throw new Error('تعذّر تأكيد الإفراغ. راجع حالة الموجز.');
        confirmed = count;
      } else {
        const schedule = await apiFetch<{ items?: { status: string }[] }>(
          bridgePath(station.id, '/bulletins/' + encodeURIComponent(id) + '/schedule?page=0'), { cache: 'no-store' });
        const scheduled = schedule.items?.some(item => item.status === 'scheduled' || item.status === 'queued');
        if (!await confirmCgDeletion(title, station.name, count, scheduled ? 'توجد مواعيد عرض لهذا الموجز. راجع صفوفه قبل موعد العرض.' : '')) return;
        let version = bulletin.revision;
        let total = bulletin.total;
        for (const rowId of ids) {
          const latest = await readBulletin(0);
          if (latest.id !== id || latest.onAir || latest.revision !== version) throw new Error('تغيّر الموجز أو بدأ عرضه. راجع صفوفه قبل الحذف.');
          const saved = await cgCommand<Bulletin>(station.id, '/bulletins/editor', { action: 'remove', id, rowId, revision: version, page: 0 });
          if (saved.id !== id || !Number.isInteger(saved.revision) || saved.revision <= version || saved.total !== total - 1) {
            throw new Error('لم يؤكد الجسر حذف الصف. راجع حالة الموجز.');
          }
          version = saved.revision;
          total = saved.total;
          confirmed++;
        }
      }
      setDeleteNotice('تم حذف ' + confirmed + ' من صفوف الموجز.');
    } catch (error) {
      throw cgPartialDeletion(error, confirmed, count);
    } finally {
      if (confirmed) { rowSelection.setSelected([]); setPage(0); }
      await record.refresh();
    }
  });
  const openRow = (before?: { id: string; rank: number }) => {
    if (!bulletin) return;
    setPhotoField(bulletin.photoFields?.[0] ?? '');
    command.clearError();
    setRowEdit({ revision: bulletin.revision, values: {}, beforeRowId: before?.id, beforeRank: before?.rank });
  };
  const anchorVisible = Boolean(rowEdit?.beforeRowId && bulletin?.rows.some(row => row.id === rowEdit.beforeRowId));
  const closeRow = () => { setRowEdit(null); command.clearError(); };
  const editor = bulletin && rowEdit && <CgEditorForm title={rowEdit.rowId ? 'تعديل صف الموجز' : rowEdit.beforeRowId ? 'إدراج قبل صف الموجز ' + rowEdit.beforeRank : 'إضافة صف للموجز'} onSubmit={event => {
        event.preventDefault();
        if (!canEdit || bulletin.onAir || record.error || rowEdit.revision !== bulletin.revision || command.busy ||
          (rowEdit.beforeRowId && (!bulletin.canInsert || !anchorVisible))) return;
        const image = new FormData(event.currentTarget).get('bulletin-image');
        if (!rowEdit.rowId && image instanceof File && image.name) {
          void command.run(async () => {
            try {
              if (!photoField || !bulletin.photoFields?.includes(photoField)) throw new Error('اختر حقل الصورة في الصف.');
              await checkBulletinPhoto(image);
              const body = new FormData();
              body.set('image', image);
              body.set('values', JSON.stringify(rowEdit.values));
              const query = new URLSearchParams({ id, revision: String(rowEdit.revision), field: photoField });
              if (rowEdit.beforeRowId) {
                if (!bulletin.canInsertPhoto) throw new Error('حدّث الجسر لإدراج صف مصوّر في هذا الموضع.');
                query.set('beforeRowId', rowEdit.beforeRowId);
              }
              const path = rowEdit.beforeRowId ? '/bulletins/photo-row/insert?' : '/bulletins/photo-row?';
              const saved = await cgCommand<Bulletin>(station.id, path + query, body);
              if (rowEdit.beforeRowId) confirmInsertion(saved, rowEdit.revision, bulletin.total);
              adoptBulletin(saved);
              setRowEdit(null);
            } catch (error) {
              await record.refresh();
              throw new Error(bulletinMediaError(error));
            }
          });
        } else {
          if (rowEdit.beforeRowId) {
            void command.run(async () => {
              try {
                const saved = await cgCommand<Bulletin>(station.id, '/bulletins/editor', { action: 'insert', id, page,
                  rowId: rowEdit.beforeRowId, values: rowEdit.values, revision: rowEdit.revision });
                confirmInsertion(saved, rowEdit.revision, bulletin.total);
                adoptBulletin(saved);
                setRowEdit(null);
              } catch (error) { await record.refresh(); throw error; }
            });
          } else void edit({ action: rowEdit.rowId ? 'update' : 'add', rowId: rowEdit.rowId, values: rowEdit.values, revision: rowEdit.revision }, () => setRowEdit(null));
        }
      }}>
        <fieldset disabled={command.busy}>
          <CgFields bulletin fields={bulletin.fields.filter(field => field.kind !== 'media')} values={rowEdit.values} onChange={values => setRowEdit({ ...rowEdit, values })} />
        </fieldset>
        {!rowEdit.rowId && (!rowEdit.beforeRowId || bulletin.canInsertPhoto) && bulletin.canUploadPhoto && !!bulletin.photoFields?.length && <fieldset className="grid gap-2 border-t border-slate-200 pt-3" disabled={command.busy}>
          <label className="grid gap-1">الصورة (اختياري)<input type="file" className={cgInput} name="bulletin-image" accept={bulletinPhotoAccept} /></label>
          {bulletin.photoFields.length > 1 && <label className="grid gap-1">حقل الصورة
            <select className={cgInput} value={photoField} onChange={event => setPhotoField(event.target.value)}>
              {bulletin.photoFields.map(name => <option value={name} key={name}>{bulletin.fields.find(field => field.name === name)?.label ?? name}</option>)}
            </select>
          </label>}
        </fieldset>}
        <CgError error={command.error} />
        {rowEdit.revision !== bulletin.revision && <div className="space-y-2">
          <p role="alert">تغيّر الموجز. راجع نسخته الحالية قبل الحفظ.</p>
          {!rowEdit.rowId && !rowEdit.beforeRowId && <button type="button" className={cgButton} disabled={command.busy} onClick={() => {
            command.clearError();
            setRowEdit({ ...rowEdit, revision: bulletin.revision });
          }}>استخدام النسخة الأحدث مع الاحتفاظ بالنص</button>}
        </div>}
        {command.busy && <p role="status">جارٍ حفظ الصف…</p>}
        <div className={cgRow}>
          <button type="submit" className={cgPrimary} disabled={!canEdit || bulletin.onAir || Boolean(record.error) || command.busy || rowEdit.revision !== bulletin.revision || Boolean(rowEdit.beforeRowId && (!bulletin.canInsert || !anchorVisible))}>حفظ الصف</button>
          <button type="button" className={cgButton} disabled={command.busy} onClick={closeRow}>إلغاء</button>
        </div>
  </CgEditorForm>;
  return <div className="space-y-3">
    <section className={cgPanel}>
      <CgTitle title={bulletin?.name ?? 'محرر الموجز'} note={bulletin && [bulletin.design, bulletin.total + ' صف', 'النسخة ' + bulletin.revision, bulletin.onAir ? 'على الهواء' : 'محفوظ'].join(' · ')}>
        <button type="button" className={cgButton} disabled={pendingEdit || command.busy} onClick={() => onSelect(null)}>مكتبة الموجز</button>
        <button type="button" className={cgButton} onClick={() => void record.refresh()}>تحديث</button>
      </CgTitle>
      <CgError error={record.error} />
      {record.pending && <p role="status">جارٍ تحميل الموجز…</p>}
      {bulletin && <CgBulletinActions stationId={station.id} bulletin={bulletin} canAir={canAir && !record.error && !command.busy}
        canEdit={canEdit && !rowsBlocked} refresh={record.refresh} onDeleted={() => onSelect(null)} />}
      {bulletin && canEdit && <div className={cgRow}>
        {([['rename', 'إعادة تسمية'], ['copy', 'نسخ'], ['design', 'تغيير التصميم']] as const).map(([mode, label]) => <button type="button" key={mode} className={cgButton} disabled={pendingEdit || command.busy || Boolean(record.error) || mode === 'design' && bulletin.onAir} onClick={() => setNameMode(mode)}>{label}</button>)}
      </div>}
    </section>
    {bulletin && <section className={cgPanel}>
      <CgTitle title="صفوف الموجز">
        {canEdit && <button type="button" className={cgPrimary} disabled={pendingEdit || command.busy || Boolean(record.error) || bulletin.onAir} onClick={() => openRow()}>إضافة صف</button>}
      </CgTitle>
      {!rowEdit && <CgError error={command.error} />}
      {deleteNotice && <p role="status">{deleteNotice}</p>}
      {canEdit && bulletin.total > 0 && <CgBulkSelection pageKeys={bulletin.rows.map(row => row.id)}
        selected={rowSelection.selected} onSelect={rowSelection.setSelected} disabled={rowsBlocked} busy={command.busy}
        reason={bulletin.onAir ? 'يتاح الحذف عند انتهاء عرض هذا الموجز.' : allSelected && !canAir ? 'إفراغ الموجز كاملًا يتطلّب صلاحية إدارته على الجسر.' : undefined}
        deleteDisabled={allSelected && !canAir}
        selectAll={bulletin.pageCount > 1 ? { label: 'تحديد كل صفوف الموجز (' + bulletin.total + ')', run: () => void selectAllRows() } : undefined}
        onDelete={() => void removeRows(rowSelection.selected, allSelected)} />}
      {rowEdit && !rowEdit.rowId && (!rowEdit.beforeRowId || !anchorVisible) && editor}
      {bulletin.rows.length === 0 && <p>لا توجد صفوف في الموجز.</p>}
      {bulletin.rows.map((row, index) => {
        const rank = bulletin.page * 20 + index + 1;
        const disabled = rowsBlocked;
        const chosen = rowSelection.selected.includes(row.id);
        const write = (action: string) => void edit({ action, rowId: row.id, revision: bulletin.revision });
        return <Fragment key={row.id}>
        {rowEdit?.beforeRowId === row.id && editor}
        <article className={'space-y-1.5 border-t border-slate-200 py-2' + (chosen ? ' bg-blue-50/60' : '')}>
        <div className={cgRow + ' justify-between lg:flex-nowrap'}>
          <div className={cgRow}>
            {canEdit && <SelectionCheckbox label={'تحديد صف الموجز ' + rank} checked={chosen} disabled={disabled}
              onChange={checked => rowSelection.setSelected(updateCgSelection(rowSelection.selected, [row.id], checked))} />}
            <h3 className="font-bold">الصف {rank} · {row.skipped ? 'مستبعد من العرض' : 'ضمن العرض'}</h3>
          </div>
          {canEdit && <div role="group" aria-label={'إجراءات الصف ' + rank} className={cgRow}>
            <CgIconButton icon={Pencil} label="تعديل الصف" disabled={disabled}
              aria-expanded={rowEdit?.rowId === row.id} onClick={() => { command.clearError(); setRowEdit({ revision: bulletin.revision, rowId: row.id, values: row.values }); }} />
            {bulletin.canInsert && <CgIconButton icon={ListPlus} label={'إدراج قبل صف الموجز ' + rank}
              tooltip="إدراج صف قبله" disabled={disabled} aria-expanded={rowEdit?.beforeRowId === row.id}
              onClick={() => openRow({ id: row.id, rank })} />}
            <CgReorderButtons label={'الصف ' + rank} canUp={rank > 1} canDown={rank < bulletin.total} disabled={disabled} onMove={write} />
            <CgIconButton icon={row.skipped ? Undo2 : SkipForward} label={row.skipped ? 'إعادة للعرض' : 'تخطّي الصف'}
              disabled={disabled} onClick={() => write('skip')} />
            <CgIconButton icon={Trash2} label="إزالة الصف" tone="danger" disabled={disabled}
              onClick={() => void removeRows([row.id])} />
          </div>}
        </div>
        <dl className="grid min-w-0 gap-x-4 gap-y-2 rounded-md bg-slate-50 p-2 sm:grid-cols-2">{bulletin.fields.map(field => <div className="min-w-0 text-sm [overflow-wrap:anywhere]" key={field.name}>
          <dt className="font-semibold">{field.label}</dt>
          <dd dir="auto">{field.kind === 'media' ? (row.media?.includes(field.name) ? 'مرفق' : '—') : row.values[field.name] || '—'}</dd>
          {field.kind === 'media' && <dd><CgBulletinMedia stationId={station.id} bulletin={bulletin} row={row} field={field}
            disabled={disabled} canEdit={canEdit} refresh={record.refresh} onSaved={adoptBulletin} /></dd>}
        </div>)}</dl>
        {rowEdit?.rowId === row.id && editor}
      </article></Fragment>;
      })}
      <CgPager page={bulletin.page} count={bulletin.pageCount} disabled={pendingEdit || command.busy} onPage={setPage} />
    </section>}
    {bulletin && nameMode && <CgBulletinName stationId={station.id} mode={nameMode} bulletin={bulletin} onClose={() => setNameMode(null)} onSaved={saved => {
      setNameMode(null);
      if (saved.id !== id) onSelect(saved.id);
      else void record.refresh();
    }} />}
  </div>;
}

function CgBulletinName({ stationId, mode, bulletin, onClose, onSaved }: {
  stationId: string; mode: NameMode; bulletin?: Bulletin; onClose: () => void; onSaved: (bulletin: Bulletin) => void;
}) {
  const titles = { create: 'إنشاء موجز', copy: 'نسخ الموجز', rename: 'تسمية الموجز', design: 'تغيير تصميم الموجز' };
  const [name, setName] = useState(mode === 'copy' ? 'نسخة من ' + (bulletin?.name ?? '') : bulletin?.name ?? '');
  const [design, setDesign] = useState('');
  const designs = useCgQuery<Designs>(mode === 'create' || mode === 'design' ? bridgePath(stationId, '/bulletins/designs') : null);
  const command = useCgCommand();
  return <Modal isOpen onClose={() => { if (!command.busy) onClose(); }} title={titles[mode]}>
    <form className="space-y-3" onSubmit={event => {
      event.preventDefault();
      void command.run(async () => {
        const result = await cgCommand<Bulletin>(stationId, '/bulletins/editor', { action: mode, id: bulletin?.id, revision: bulletin?.revision, page: bulletin?.page, name: name.trim(), design: design || designs.data?.designs[0]?.key });
        onSaved(result);
      });
    }}>
      {mode !== 'design' && <label className="grid gap-1">الاسم<input className={cgInput} value={name} required maxLength={120} onChange={event => setName(event.target.value)} /></label>}
      {designs.data && <label className="grid gap-1">التصميم<select className={cgInput} value={design || designs.data.designs[0]?.key || ''} onChange={event => setDesign(event.target.value)}>
        {designs.data.designs.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
      </select></label>}
      <CgError error={command.error || designs.error} />
      <button className={cgPrimary} disabled={command.busy || designs.pending || Boolean(designs.error) || mode === 'design' && !designs.data?.designs.length}>{titles[mode]}</button>
    </form>
  </Modal>;
}
