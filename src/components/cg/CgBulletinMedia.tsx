import { Image, ImagePlus, Images } from 'lucide-react';
import { useState } from 'react';
import { Modal } from '../common/Modal';
import { apiFetch } from '../../services/http';
import { CgError, CgPager, cgButton, cgInput, cgPrimary, cgRow } from './CgControls';
import { bridgePath, cgCommand, type CgField, useCgCommand, useCgQuery } from './cgApi';
import { bulletinMediaError, bulletinPhotoAccept, checkBulletinPhoto } from './cgBulletinPhoto';
import { CgBulletinPhotoPreview } from './CgBulletinPhotoPreview';
import type { Bulletin, BulletinRow } from './CgBulletins';

interface ScenePage { page: number; pageCount: number; items: { slot: number; label: string }[]; selection: string }
interface Preview { revision: number; stamp: string; rows: { id: string; imageFields?: string[] }[] }
type Mode = 'upload' | 'scene' | 'preview';

export function CgBulletinMedia({ stationId, bulletin, row, field, disabled, canEdit, onSaved, refresh }: {
  stationId: string; bulletin: Bulletin; row: BulletinRow; field: CgField; disabled: boolean; canEdit: boolean;
  onSaved: (bulletin: Bulletin) => void; refresh: () => Promise<boolean>;
}) {
  const [mode, setMode] = useState<Mode>();
  const [page, setPage] = useState(0);
  const [slot, setSlot] = useState('');
  const [revision, setRevision] = useState(bulletin.revision);
  const command = useCgCommand();
  const rowQuery = { id: bulletin.id, rowId: row.id, revision: String(revision) };
  const scene = useCgQuery<ScenePage>(mode === 'scene' ? bridgePath(stationId, '/bulletins/scene-images?'
    + new URLSearchParams({ ...rowQuery, page: String(page) })) : null);
  const preview = useCgQuery<Preview>(mode === 'preview' ? bridgePath(stationId, '/bulletins/preview?'
    + new URLSearchParams({ id: bulletin.id, revision: String(bulletin.revision), page: String(bulletin.page) })) : null);
  const stale = bulletin.revision !== revision;
  const currentImage = preview.data?.rows.find(item => item.id === row.id)?.imageFields?.includes(field.name);
  const attached = row.media?.includes(field.name);
  const mainField = bulletin.imageField === field.name;
  const uploadAllowed = canEdit && bulletin.canUploadPhoto && bulletin.photoFields?.includes(field.name);
  const sceneAllowed = canEdit && mainField;
  const open = (next: Mode) => {
    setRevision(bulletin.revision);
    setPage(0);
    setSlot('');
    command.clearError();
    setMode(next);
  };
  async function saveImage(operation: () => Promise<Bulletin>) {
    await command.run(async () => {
      if (stale || disabled || !canEdit) return;
      try {
        const updated = await operation();
        onSaved(updated);
        setMode(undefined);
      } catch (error) {
        await refresh();
        throw new Error(bulletinMediaError(error));
      }
    });
  }
  const title = mode === 'upload' ? 'رفع صورة الصف' : mode === 'scene' ? 'اختيار صورة من المشهد' : 'معاينة صورة الصف';
  if (!attached && !mainField && !uploadAllowed) return null;
  return <>
    <div className={cgRow + ' mt-2'}>
      {(attached || mainField) && <button type="button" className={cgButton + ' inline-flex items-center gap-2'}
        onClick={() => open('preview')} aria-label={'معاينة صورة ' + field.label}>
        <Image size={16} aria-hidden="true" />معاينة الصورة
      </button>}
      {uploadAllowed && <button type="button" className={cgButton + ' inline-flex items-center gap-2'}
        disabled={disabled} onClick={() => open('upload')} aria-label={(attached ? 'استبدال صورة ' : 'رفع صورة ') + field.label}>
        <ImagePlus size={16} aria-hidden="true" />{attached ? 'استبدال الصورة' : 'رفع صورة'}
      </button>}
      {sceneAllowed && <button type="button" className={cgButton + ' inline-flex items-center gap-2'}
        disabled={disabled} onClick={() => open('scene')}>
        <Images size={16} aria-hidden="true" />اختيار من المشهد
      </button>}
    </div>
    <Modal isOpen={Boolean(mode)} onClose={() => { if (!command.busy) setMode(undefined); }} title={title} subtitle={field.label}>
      <div className="space-y-3">
        <CgError error={command.error || scene.error || preview.error} />
        {command.busy && <p role="status">جارٍ حفظ الصورة…</p>}
        {stale && mode !== 'preview' && <div className="space-y-2">
          <p role="alert">تغيّرت نسخة الموجز. راجع الصف ثم استخدم النسخة الأحدث قبل حفظ الصورة.</p>
          <button type="button" className={cgButton} disabled={command.busy || disabled} onClick={() => {
            setRevision(bulletin.revision); setSlot(''); command.clearError();
          }}>استخدام النسخة الأحدث</button>
        </div>}
        {mode === 'preview' && <>
          {preview.pending && <p role="status">جارٍ تحميل معاينة الصف…</p>}
          {preview.data && (currentImage ? <CgBulletinPhotoPreview key={preview.data.stamp} stationId={stationId} label={'صورة ' + field.label}
            photo={{ id: bulletin.id, rowId: row.id, field: field.name, revision: preview.data.revision, stamp: preview.data.stamp }} />
            : <p className="text-sm text-slate-700">لم يعرض الجسر صورة لهذا الحقل في الصف المحدد.</p>)}
        </>}
        {mode === 'upload' && <form className="space-y-2" onSubmit={event => {
          event.preventDefault();
          const image = new FormData(event.currentTarget).get('image');
          if (!(image instanceof File)) return;
          void saveImage(async () => {
            await checkBulletinPhoto(image);
            const query = new URLSearchParams({ ...rowQuery, field: field.name });
            return apiFetch<Bulletin>(bridgePath(stationId, '/bulletins/photo?' + query),
              { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: image });
          });
        }}>
          <label className="grid gap-1">الصورة
            <input type="file" name="image" className={cgInput} accept={bulletinPhotoAccept} disabled={command.busy} required />
          </label>
          <button className={cgPrimary} disabled={command.busy || stale || disabled}>حفظ الصورة</button>
        </form>}
        {scene.pending && <p role="status">جارٍ تحميل صور المشهد…</p>}
        {scene.data && <>
          {scene.data.items.length === 0 && <p>لا توجد صور متاحة.</p>}
          <fieldset disabled={command.busy || stale || disabled}>
            <legend className="sr-only">صورة المشهد</legend>
            {scene.data.items.map(item => <label className="flex min-h-11 items-center gap-2" key={item.slot}>
              <input type="radio" name="cg-scene-photo" value={item.slot} checked={slot === String(item.slot)}
                onChange={event => setSlot(event.target.value)} /> <bdi>{item.label}</bdi>
            </label>)}
          </fieldset>
          <CgPager page={scene.data.page} count={scene.data.pageCount} onPage={next => {
            if (command.busy) return;
            setPage(next); setSlot(''); command.clearError();
          }} />
          {command.error && !stale && <button type="button" className={cgButton} disabled={command.busy}
            onClick={() => { setSlot(''); command.clearError(); void scene.refresh(); }}>تحديث صور المشهد</button>}
          <button type="button" className={cgPrimary}
            disabled={command.busy || stale || disabled || !slot || Boolean(scene.error || command.error) || !scene.data.selection}
            onClick={() => void saveImage(() => cgCommand<Bulletin>(stationId, '/bulletins/scene-images',
              { id: bulletin.id, rowId: row.id, revision, selection: scene.data?.selection, slot: Number(slot) }))}>حفظ الصورة</button>
        </>}
      </div>
    </Modal>
  </>;
}
