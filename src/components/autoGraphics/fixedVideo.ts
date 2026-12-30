import {
  AudioBufferSource, BufferTarget, CanvasSource, Mp4OutputFormat, Output, Quality, WebMOutputFormat,
  canEncodeAudio, canEncodeVideo,
} from 'mediabunny';

const videoQuality = new Quality({ bitrate: 4_000_000 });
const audioQuality = new Quality({ bitrate: 160_000 });
const formats = [
  { video: 'avc', audio: 'aac', mime: 'video/mp4', format: Mp4OutputFormat },
  { video: 'vp9', audio: 'opus', mime: 'video/webm', format: WebMOutputFormat },
  { video: 'vp8', audio: 'opus', mime: 'video/webm', format: WebMOutputFormat },
] as const;

// Encoding must follow project time. Yielding to the UI or a slow encoder may
// lengthen the export but must never remove a frame from the finished file.
export async function fixedVideo(canvas: HTMLCanvasElement, duration: number, fps: 25 | 30,
  mix: (() => Promise<AudioBuffer>) | undefined, draw: (time: number) => void,
  progress: (time: number) => void, signal: AbortSignal) {
  const frameCount = duration * fps;
  const { width, height } = canvas;
  const videoOptions = { width, height, frameRate: fps, quality: videoQuality };
  const audioOptions = { sampleRate: 48_000, numberOfChannels: 2, quality: audioQuality };
  let supported: (typeof formats)[number] | undefined;
  for (const candidate of formats) {
    signal.throwIfAborted();
    if (await canEncodeVideo(candidate.video, videoOptions) &&
      (!mix || await canEncodeAudio(candidate.audio, audioOptions))) {
      supported = candidate;
      break;
    }
  }
  if (!supported) return;
  signal.throwIfAborted();
  const samples = await mix?.();
  await document.fonts.ready;
  signal.throwIfAborted();
  const target = new BufferTarget();
  const output = new Output({ format: new supported.format(), target });
  const cancel = () => { void output.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    // Validate the encoder's output, including reordered frames, before delivery.
    const seen = new Uint8Array(frameCount);
    const video = new CanvasSource(canvas, {
      codec: supported.video, quality: videoQuality, latencyMode: 'quality', keyFrameInterval: 2,
      onEncodedPacket(packet) {
        const index = Math.round(packet.timestamp * fps);
        if (Math.abs(packet.timestamp - index / fps) <= 0.000002) seen[index]++;
      },
    });
    output.addVideoTrack(video, { frameRate: fps });
    const audio = samples ? new AudioBufferSource({ codec: supported.audio, quality: audioQuality }) : undefined;
    if (audio) output.addAudioTrack(audio);
    await output.start();
    async function frames() {
      let lastPaint = performance.now();
      for (let index = 0; index < frameCount; index++) {
        signal.throwIfAborted();
        const time = index / fps;
        draw(time);
        await video.add(time, 1 / fps);
        if (performance.now() - lastPaint >= 80) {
          signal.throwIfAborted();
          progress(time);
          await new Promise(resolve => setTimeout(resolve, 0));
          lastPaint = performance.now();
        }
      }
      video.close();
    }
    await Promise.all([frames(), samples && audio?.add(samples).then(() => audio.close())]);
    signal.throwIfAborted();
    await output.finalize();
    signal.throwIfAborted();
    if (!target.buffer?.byteLength || seen.some(n => n !== 1)) throw Error('Incomplete video');
    progress(duration);
    return new Blob([target.buffer], { type: supported.mime });
  } finally {
    signal.removeEventListener('abort', cancel);
    if (output.state !== 'finalized') await output.cancel();
  }
}
