import { useState } from 'react';
import { Modal } from '../common/Modal';
import { apiFetch } from '../../services/http';
import { CgError, CgPager, cgButton, cgInput, cgPrimary, cgRow } from './CgControls';
import { bridgePath, cgCommand, useCgCommand, useCgQuery } from './cgApi';
import type { Bulletin, BulletinRow } from './CgBulletins';

interface ScenePage { page: number; pageCount: number; items: { slot: number; label: string }[]; selection: string }

export function CgBulletinMedia({ stationId, bulletin, row, disabled, refresh }: {
  stationId: string; bulletin: Bulletin; row: BulletinRow; disabled: boolean; refresh: () => Promise<boolean>;
}) {
  const [mode, setMode] = useState<'upload' | 'scene'>();
  const [field, setField] = useState(bulletin.photoFields?.[0] ?? '');
  const [page, setPage] = useState(0);
  const [slot, setSlot] = useState('');
  const [revision, setRevision] = useState(bulletin.revision);
  const command = useCgCommand();
  const prefix = new URLSearchParams({ id: bulletin.id, rowId: row.id, revision: String(revision) });
  const scene = useCgQuery<ScenePage>(mode === 'scene' ? bridgePath(stationId, '/bulletins/scene-images?' + prefix + '&page=' + page) : null);
  const stale = bulletin.revision !== revision;
  const open = (next: typeof mode) => {
    setRevision(bulletin.revision);
    setPage(0);
    setSlot('');
    command.clearError();
    setMode(next);
  };
  return <>
    <div className={cgRow}>
      {bulletin.canUploadPhoto && <button className={cgButton} type="button" disabled={disabled} onClick={() => open('upload')}>رفع صورة</button>}
      <button className={cgButton} type="button" disabled={disabled} onClick={() => open('scene')}>اختيار من المشهد</button>
    </div>
    <Modal isOpen={Boolean(mode)} onClose={() => { if (!command.busy) setMode(undefined); }} title={mode === 'upload' ? 'رفع صورة الصف' : 'اختيار صورة من المشهد'}>
      <div className="space-y-3">
        <CgError error={command.error || scene.error} />
        {stale && <p role="alert">تغيّرت نسخة الموجز. افتح منتقي الصور من جديد.</p>}
        {mode === 'upload' && <form className="space-y-2" onSubmit={event => {
          event.preventDefault();
          const image = new FormData(event.currentTarget).get('image');
          if (!(image instanceof File) || !image.size || stale) return;
          void command.run(async () => {
            try {
              prefix.set('field', field);
              await apiFetch(bridgePath(stationId, '/bulletins/photo?' + prefix), { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: image });
              setMode(undefined);
            } finally { await refresh(); }
          });
        }}>
          <label className="grid gap-1">حقل الصورة<select className={cgInput} required value={field} onChange={event => setField(event.target.value)}>
            {bulletin.photoFields?.map(name => <option key={name} value={name}>{bulletin.fields.find(item => item.name === name)?.label ?? name}</option>)}
          </select></label>
          <label className="grid gap-1">الصورة<input type="file" name="image" className={cgInput} accept="image/png,image/jpeg,image/webp,image/gif" required /></label>
          <button className={cgPrimary} disabled={command.busy || stale}>رفع الصورة</button>
        </form>}
        {scene.pending && <p role="status">جارٍ تحميل صور المشهد…</p>}
        {scene.data && <>
          {scene.data.items.length === 0 && <p>لا توجد صور متاحة.</p>}
          {scene.data.items.map(item => <label className="flex min-h-11 items-center gap-2" key={item.slot}>
            <input type="radio" name="cg-scene-photo" value={item.slot} checked={slot === String(item.slot)} onChange={event => setSlot(event.target.value)} /> <bdi>{item.label}</bdi>
          </label>)}
          <CgPager page={scene.data.page} count={scene.data.pageCount} onPage={next => { setPage(next); setSlot(''); }} />
          <button type="button" className={cgPrimary} disabled={command.busy || stale || !slot || Boolean(scene.error)} onClick={() => void command.run(async () => {
            try {
              await cgCommand(stationId, '/bulletins/scene-images', { id: bulletin.id, rowId: row.id, revision, selection: scene.data?.selection, slot: Number(slot) });
              setMode(undefined);
            } finally { await refresh(); }
          })}>حفظ الصورة</button>
        </>}
      </div>
    </Modal>
  </>;
}
