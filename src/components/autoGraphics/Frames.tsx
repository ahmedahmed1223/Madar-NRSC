import { useEffect, useRef, useState } from 'react';
import { Images } from 'lucide-react';
import { drawFrame } from './draw';
import { sizes, timeline, type Project } from './project';
import { download } from './transport';

async function png(canvas: HTMLCanvasElement) {
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw Error('تعذّر ترميز الصورة.');
  return blob;
}

export function Frames({ p, time, busy, toggle }: {
  p: Project; time: number; busy: boolean; toggle: (flag: boolean) => void;
}) {
  const [transparent,setTransparent] = useState(true);
  const [notice,setNotice] = useState('');
  const task = useRef<AbortController | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; task.current?.abort(); };
  }, []);
  const shots = timeline(p);
  const selected = shots.find(s => time < s.end) ?? shots[shots.length - 1];
  async function save(sequence: boolean) {
    if (task.current || busy) return;
    const controller = new AbortController();
    task.current = controller;
    toggle(true);
    setNotice('');
    try {
      const canvas = document.createElement('canvas');
      [canvas.width, canvas.height] = sizes[p.aspect ?? '16:9'];
      if (!sequence) {
        drawFrame(canvas,p,time,transparent);
        const frame = await png(canvas);
        if (!controller.signal.aborted) download(frame,p.title+'.png');
        return;
      }
      const Zip = (await import('jszip')).default;
      const archive = new Zip();
      const frames = Math.ceil(selected.shot.seconds * 25);
      let bytes = 0;
      for (let i=0; i<frames; i++) {
        if (controller.signal.aborted) return;
        drawFrame(canvas, p, selected.start + i/25, transparent);
        const frame = await png(canvas);
        bytes += frame.size;
        if (bytes > 128 * 1024 * 1024) throw Error('تجاوز التسلسل ١٢٨ ميغابايت. قصّر المشهد وحاول مجددًا.');
        archive.file('frame-' + String(i+1).padStart(5,'0') + '.png',frame);
        if (alive.current && i % 5 === 0) setNotice('تحضير الإطار ' + (i+1) + ' من ' + frames);
      }
      const blob = await archive.generateAsync({type:'blob'});
      if (!controller.signal.aborted) { download(blob,p.title+'-25fps.zip'); setNotice('اكتمل تنزيل التسلسل.'); }
    } catch (e) {
      if (alive.current) setNotice(e instanceof Error ? e.message : 'تعذّر إنشاء الصور.');
    } finally {
      task.current = null;
      if (alive.current) {
        if (controller.signal.aborted) setNotice('أُلغي التصدير.');
        toggle(false);
      }
    }
  }
  return <details className="ag-options">
    <summary><Images size={16}/>تصدير الصور للمونتاج</summary>
    <div className="ag-body">
      <label className="ag-check"><input type="checkbox" disabled={busy} checked={transparent} onChange={e => setTransparent(e.target.checked)}/>خلفية شفافة للصور</label>
      <div className="ag-row">
        <button type="button" disabled={busy} onClick={() => void save(false)}>الإطار الحالي PNG</button>
        <button type="button" disabled={busy} onClick={() => void save(true)}>تسلسل المشهد · 25 fps</button>
        {task.current && <button type="button" onClick={() => task.current?.abort()}>إلغاء الصور</button>}
      </div>
      {notice && <small role="status">{notice}</small>}
    </div>
  </details>;
}
