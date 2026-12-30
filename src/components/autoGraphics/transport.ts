import { drawFrame } from './draw';
import type { Project } from './project';

export type Track = { name: string; buffer: AudioBuffer; file: File; library?: import('./libraryAudio').LibraryPin };
export type Tracks = Partial<Record<'voice' | 'music', Track>>;
export const voiceDuration = (p: Project, track: Track) => track.buffer.duration / (p.voiceSpeed ?? 1);
export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  try { a.click(); }
  catch (error) { URL.revokeObjectURL(url); throw error; }
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

// Use exactly the same timeline, fades and ducking for the audible preview and
// the offline mix. A stalled display cannot interrupt the exported soundtrack.
function scheduleAudio(audio: BaseAudioContext, p: Project, tracks: Tracks, start: number) {
  const now = audio.currentTime;
  const narrationAt = p.voiceStart ?? 0;
  const endsAt = tracks.voice ? narrationAt + voiceDuration(p,tracks.voice) : 0;
  for (const key of ['voice', 'music'] as const) {
    const track = tracks[key];
    if (!track || (key === 'voice' && (endsAt <= start || narrationAt >= p.duration))) continue;
    const source = audio.createBufferSource();
    source.buffer = track.buffer;
    source.loop = key === 'music';
    const gain = audio.createGain();
    const volume = key === 'music' ? p.volume / 100 : (p.voiceLevel ?? 100) / 100;
    const remaining = endsAt - start;
    if (key === 'music' && p.duck && remaining > 0 && narrationAt < p.duration && p.voiceLevel !== 0) {
      const delay = Math.max(0, narrationAt - start);
      if (delay > 0) {
        gain.gain.setValueAtTime(volume, now);
        gain.gain.setValueAtTime(volume, now + Math.max(0, delay - 0.15));
        gain.gain.linearRampToValueAtTime(volume * 0.26, now + delay);
      } else gain.gain.setValueAtTime(volume * 0.26, now);
      gain.gain.setValueAtTime(volume * 0.26, now + remaining);
      gain.gain.linearRampToValueAtTime(volume, now + remaining + 0.35);
    } else gain.gain.value = volume;
    const fade = audio.createGain();
    if (key === 'music' && p.fade) {
      const end = now + p.duration - start;
      fade.gain.setValueAtTime(Math.min(1, start, p.duration - start),now);
      if (start < 1) fade.gain.linearRampToValueAtTime(1,now + 1 - start);
      if (end - 1 > now) fade.gain.setValueAtTime(1,end - 1);
      fade.gain.linearRampToValueAtTime(0,end);
    }
    source.connect(gain).connect(fade).connect(audio.destination);
    if (key === 'voice') {
      const delay = Math.max(0, narrationAt - start);
      const rate = p.voiceSpeed ?? 1;
      source.playbackRate.value = rate;
      source.start(now + delay, Math.max(0, start - narrationAt) * rate);
      source.stop(now + p.duration - start);
    } else source.start(now, start % track.buffer.duration, p.duration - start);
  }
}

export function play(canvas: HTMLCanvasElement, p: Project, tracks: Tracks, start: number, fps: 25 | 30 | undefined,
  onFrame: (seconds: number) => void, finish: (error?: string, output?: Blob) => void) {
  const job = new AbortController();
  const { signal } = job;
  let frame = 0;
  let audio: AudioContext | undefined;
  function cancel(message?: string) {
    if (signal.aborted) return;
    job.abort();
    cancelAnimationFrame(frame);
    if (audio) void audio.close();
    if (message) finish(message);
  }
  const hasAudio = tracks.voice || tracks.music;
  function renderMix() {
    const context = new OfflineAudioContext(2, p.duration * 48_000, 48_000);
    scheduleAudio(context, p, tracks, 0);
    return context.startRendering();
  }
  async function run() {
    if (fps) {
      const encoder = await import('./fixedVideo').catch(() => undefined);
      signal.throwIfAborted();
      if (!encoder) return cancel('تعذّر تحميل أداة التصدير. تحقّق من الاتصال واحفظ مشروعك قبل إعادة تحميل الصفحة.');
      const blob = await encoder.fixedVideo(canvas, p.duration, fps, hasAudio ? renderMix : undefined,
        t => drawFrame(canvas, p, t), onFrame, signal);
      if (signal.aborted) return;
      if (!blob) return cancel('لا يدعم هذا المتصفح ترميز المشروع بمعدل ثابت. احفظ المشروع وافتحه في متصفح آخر.');
      finish(undefined, blob);
      return;
    }
    if (hasAudio) {
      audio = new AudioContext();
      await audio.resume();
      if (signal.aborted) return;
      scheduleAudio(audio,p,tracks,start);
    }
    const began = performance.now();
    const tick = () => {
      if (signal.aborted) return;
      const t = Math.min(p.duration, start + (performance.now() - began) / 1000);
      drawFrame(canvas, p, t);
      onFrame(t);
      if (t < p.duration) frame = requestAnimationFrame(tick);
      else { cancel(); finish(); }
    };
    tick();
  }
  void run().catch(() => cancel(fps
    ? 'تعذّر إكمال التصدير بمعدل ثابت. لم تُسلّم نسخة ناقصة. أعد المحاولة أو افتح المشروع في متصفح آخر.'
    : 'تعذّر بدء التشغيل. تحقق من دعم الصوت والفيديو في المتصفح.'));
  return cancel;
}
