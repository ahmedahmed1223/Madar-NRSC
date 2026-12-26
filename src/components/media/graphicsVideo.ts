import type { OgrafTemplateLayer } from '../../shared/ografTemplateDocument';

type ClipMask = {
  start:number; width:number; height:number;
  paint:(canvas:HTMLCanvasElement,input:HTMLVideoElement)=>void;
};

export function clipLength(duration:number,start:number) {
  const ms = Math.floor((duration-start)*1000);
  if (!Number.isFinite(ms) || start<0 || ms < 640) throw Error('اختر إطار بداية يتبقى بعده ٠٫٦٤ ثانية على الأقل.');
  return Math.min(4000,ms);
}

// Decode just 16 local frames. The package contains a bounded PNG, no URL or media decoder.
export async function readGraphicsClip(file: File, signal: AbortSignal,mask?:ClipMask): Promise<Extract<OgrafTemplateLayer,{kind:'logo'}>> {
  if (!['video/webm', 'video/mp4'].includes(file.type) || file.size > 50 * 1024 * 1024) {
    throw new Error('اختر فيديو MP4 أو WebM حتى ٥٠ ميغابايت.');
  }
  const video = document.createElement('video');
  const url = URL.createObjectURL(file);
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  const waitFor = (event: 'loadeddata' | 'seeked', start: () => void) => new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const finish = (ok: boolean) => {
      clearTimeout(timeout);
      video.removeEventListener(event, success);
      video.removeEventListener('error', fail);
      signal.removeEventListener('abort', fail);
      if (ok) resolve();
      else reject(new Error('تعذّرت قراءة اللقطة. اختر ملف فيديو قصيرًا يدعمه المتصفح.'));
    };
    const success = () => finish(true);
    const fail = () => finish(false);
    const timeout = window.setTimeout(fail, 6000);
    video.addEventListener(event, success);
    video.addEventListener('error', fail);
    signal.addEventListener('abort', fail);
    try { start(); } catch { fail(); }
  });
  try {
    await waitFor('loadeddata', () => { video.src = url; });
    if (!Number.isFinite(video.duration) || video.duration < .64 || !video.videoWidth || !video.videoHeight ||
        video.videoWidth * video.videoHeight > 4096 * 2160) throw new Error('اختر مقطعًا مدته ثانية فأكثر بدقة لا تتجاوز 4K.');
    const start = mask?.start ?? 0;
    const clipMs = clipLength(video.duration,start);
    const width=mask?.width ?? video.videoWidth,height=mask?.height ?? video.videoHeight;
    if (![width,height].every(n => Number.isInteger(n) && n>=1 && n<=8192)) throw Error('راجع أبعاد الطبقة.');
    const max = Math.max(width,height);
    const sheet = document.createElement('canvas');
    const w = Math.max(1, Math.round(width * 256 / max));
    const h = Math.max(1, Math.round(height * 256 / max));
    sheet.width = 4 * w;
    sheet.height = 4 * h;
    const context = sheet.getContext('2d')!;
    const frame = document.createElement('canvas');
    frame.width = w; frame.height = h;
    for (let i = 0; i < 16; i++) {
      if (i || start) await waitFor('seeked', () => { video.currentTime = start + i * clipMs / 16000; });
      signal.throwIfAborted();
      if (mask) mask.paint(frame,video);
      context.drawImage(mask ? frame : video, i % 4 * w, Math.floor(i / 4) * h, w, h);
    }
    const output = document.createElement('canvas');
    for (const size of [256, 192, 144, 112, 88, 64]) {
      output.width = Math.max(1, Math.round(w * size / 256)) * 4;
      output.height = Math.max(1, Math.round(h * size / 256)) * 4;
      const ctx = output.getContext('2d')!;
      ctx.drawImage(sheet, 0, 0, output.width, output.height);
      const png = output.toDataURL('image/png').split(',')[1];
      if (png && atob(png).length <= 262144) {
        if (mask && !ctx.getImageData(0,0,output.width,output.height).data.some((v,i)=>i%4===3 && v>0)) {
          throw Error('الخامة شفّافة بالكامل. عدّل حجم النص أو موضع القص.');
        }
        return { id: 'clip-' + crypto.randomUUID(), kind: 'logo', png, clipMs,
          width: w * 2, height: h * 2, x: 80, y: 80, startMs: 0, endMs: 10000 };
      }
    }
    throw new Error('تعذّر ضغط الإطارات. اختر مقطعًا أبسط.');
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}
