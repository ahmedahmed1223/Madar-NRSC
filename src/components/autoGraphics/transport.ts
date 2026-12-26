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
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
export function format() {
  if (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) return undefined;
  return ['video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm']
    .find(mime => MediaRecorder.isTypeSupported(mime));
}

export function play(canvas: HTMLCanvasElement, p: Project, tracks: Tracks, start: number, exporting: boolean,
  onFrame: (seconds: number) => void, finish: (error?: string, output?: Blob) => void) {
  let stopped = false;
  let frame = 0;
  let audio: AudioContext | undefined;
  let stream: MediaStream | undefined;
  let recorder: MediaRecorder | undefined;
  const chunks: Blob[] = [];
  function dispose() {
    cancelAnimationFrame(frame);
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    stream?.getTracks().forEach(t => t.stop());
    if (audio) void audio.close();
  }
  function cancel(message?: string) {
    if (stopped) return;
    stopped = true;
    dispose();
    if (message) finish(message);
  }
  async function run() {
    const mime = format();
    if (exporting && !mime) throw Error('التصدير غير مدعوم في هذا المتصفح.');
    if (tracks.voice || tracks.music) {
      audio = new AudioContext();
      await audio.resume();
    }
    if (stopped) return;
    const output = exporting ? audio?.createMediaStreamDestination() : undefined;
    drawFrame(canvas, p, start);
    if (exporting) {
      stream = canvas.captureStream(25);
      output?.stream.getAudioTracks().forEach(t => stream!.addTrack(t));
      recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 4_000_000 });
      recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      recorder.onerror = () => cancel('تعذّر ترميز الفيديو على هذا الجهاز.');
      recorder.onstop = () => {
        if (stopped) return;
        stopped = true;
        dispose();
        if (!chunks.length) finish('لم يسجّل الجهاز إطارات. أعد التصدير.');
        else finish(undefined, new Blob(chunks, { type: mime!.split(';')[0] }));
      };
      recorder.start(500);
    }
    if (audio) {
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
        source.connect(gain).connect(fade).connect(output ?? audio.destination);
        if (key === 'voice') {
          const delay = Math.max(0, narrationAt - start);
          const rate = p.voiceSpeed ?? 1;
          source.playbackRate.value = rate;
          source.start(now + delay, Math.max(0, start - narrationAt) * rate);
          source.stop(now + p.duration - start);
        } else source.start(now, start % track.buffer.duration, p.duration - start);
      }
    }
    const began = performance.now();
    const tick = () => {
      if (stopped) return;
      const t = Math.min(p.duration, start + (performance.now() - began) / 1000);
      drawFrame(canvas, p, t);
      onFrame(t);
      if (t < p.duration) frame = requestAnimationFrame(tick);
      else if (recorder) recorder.stop();
      else { stopped = true; dispose(); finish(); }
    };
    tick();
  }
  void run().catch(() => cancel('تعذّر بدء التشغيل. تحقق من دعم الصوت والفيديو في المتصفح.'));
  return cancel;
}
