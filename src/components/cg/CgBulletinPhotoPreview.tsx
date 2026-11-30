import { useState } from 'react';
import { bridgePath } from './cgApi';

export interface BulletinPhotoReference {
  id: string;
  rowId: string;
  field: string;
  revision: number;
  stamp: string;
}

export function CgBulletinPhotoPreview({ stationId, photo, label }: { stationId: string; photo: BulletinPhotoReference; label: string }) {
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const query = new URLSearchParams({ ...photo, revision: String(photo.revision) });
  if (state === 'error') return <p role="status" className="text-sm text-amber-800">تعذّر عرض الصورة. أعد فتح المعاينة لتحديثها.</p>;
  return <div className="min-w-0 space-y-2">
    {state === 'loading' && <p role="status" className="text-sm text-slate-700">جارٍ تحميل الصورة…</p>}
    <img src={bridgePath(stationId, '/bulletins/preview-image?' + query)} alt={label}
      className={'max-h-64 max-w-full rounded-lg object-contain' + (state === 'loading' ? ' invisible' : '')}
      onLoad={() => setState('ready')} onError={() => setState('error')} />
  </div>;
}
