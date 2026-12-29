// Main process only. Each request resolves an opaque media ID again. FFmpeg
// receives only the library's validated local path, never a renderer URL.
import { execFile, spawn } from 'node:child_process';
import { extname } from 'node:path';
import { promisify } from 'node:util';
import { ffmpegPath } from './ffmpeg.mjs';

const execute = promisify(execFile);
const route = /^madar-playout:\/\/app\/avi\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\/(info|stream)(.*)$/;
const headers = {
  'Cache-Control': 'no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
};
const reject = status => new Response(null, { status, headers });
const input = [
  '-hide_banner', '-nostdin', '-nostats', '-threads', '2',
  '-protocol_whitelist', 'file', '-format_whitelist', 'avi', '-f', 'avi',
];
const map = ['-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', '-1', '-map_chapters', '-1'];
let slots = 0;
const maxSlots = 5;

async function describe(exe, file, signal) {
  // Stream-copy zero seconds to a null muxer to inspect the streams without
  // requiring ffprobe or decoding the whole source. Never return diagnostics.
  const { stderr } = await execute(exe, [
    ...input, '-i', file, ...map, '-t', '0', '-c', 'copy', '-f', 'null', '-',
  ], { signal, windowsHide: true, timeout: 8000, maxBuffer: 256 * 1024 });
  const summary = stderr.split(/^Output #/m, 1)[0];
  const time = /^  Duration: (\d+):(\d{2}):(\d{2}(?:\.\d+)?),/m.exec(summary);
  if (!time) return;
  const duration = Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]);
  if (!Number.isFinite(duration) || duration <= 0) return;
  const audio = /^  Stream #0:\d+(?:\[[^\]]+\])?(?:\([^)]+\))?: Audio:/m.test(summary);
  return { duration, audio };
}

function fragments(exe, file, start, signal) {
  const args = [
    '-loglevel', 'error', '-filter_threads', '1', ...input, '-ss', start.toFixed(3), '-i', file, ...map,
    '-vf', "bwdif=mode=send_frame:deint=interlaced,fps=25,scale=w='min(1920,iw)':h='min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2:out_range=tv",
    '-c:v', 'libx264', '-threads:v', '2', '-profile:v', 'baseline', '-level:v', '4.0',
    '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-tune', 'zerolatency', '-crf', '19',
    '-g', '10', '-sc_threshold', '0',
    // The AAC encoder starts one packet before zero. Don't let the MP4
    // muxer shift video timestamps by this priming delay at every seek.
    '-af', 'asetpts=PTS-STARTPTS', '-c:a', 'aac', '-threads:a', '1', '-b:a', '192k',
    '-ar', '48000', '-ac', '2', '-bsf:a', 'noise=drop=lt(pts\\,0)',
    '-movflags', '+empty_moov+default_base_moof+frag_keyframe', '-frag_duration', '400000',
    '-flush_packets', '1', '-f', 'mp4', 'pipe:1',
  ];
  const child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  let controller, stopped = false;
  const closed = new Promise(resolve => {
    child.once('close', code => {
      signal.removeEventListener('abort', abort);
      slots--;
      resolve();
      if (stopped) return;
      stopped = true;
      if (code === 0) controller.close();
      else controller.error(Error('تعذّرت قراءة ملف الفيديو.'));
    });
  });
  function stop(error) {
    if (!stopped) {
      stopped = true;
      child.stdout.destroy();
      child.kill();
      if (error) controller.error(error);
    }
    return closed;
  }
  function abort() { return stop(new DOMException('أُلغي طلب الفيديو.', 'AbortError')); }
  function failed() { return stop(Error('تعذّر تشغيل محوّل الفيديو.')); }
  return new ReadableStream({
    start(target) {
      controller = target;
      child.once('error', failed);
      child.stdout.once('error', failed);
      child.stdout.on('data', chunk => {
        if (stopped) return;
        target.enqueue(chunk);
        if (target.desiredSize <= 0) child.stdout.pause();
      });
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    },
    pull() { if (!stopped) child.stdout.resume(); },
    cancel() { return stop(); },
  }, new ByteLengthQueuingStrategy({highWaterMark: 256 * 1024}));
}

export async function aviReply(request, library) {
  if (request.method !== 'GET') return reject(405);
  const match = route.exec(request.url);
  if (!match) return reject(404);
  const [, id, operation, query] = match;
  const stream = operation === 'stream';
  const offset = /^\?start=(\d{1,9}(?:\.\d{1,3})?)$/.exec(query);
  if (stream ? !offset : query !== '') return reject(400);
  const { signal } = request;
  if (signal.aborted) return reject(499);
  if (slots >= maxSlots) return reject(429);
  slots++;
  let streaming = false;
  try {
    const file = await library.checkedPath('madar-playout://app/media/' + id);
    if (!file || extname(file).toLowerCase() !== '.avi') return reject(404);
    const exe = await ffmpegPath();
    if (!exe) return reject(503);
    signal.throwIfAborted();
    const info = await describe(exe, file, signal);
    signal.throwIfAborted();
    if (!info) return reject(422);
    if (!stream) return Response.json(info, {headers});
    const start = Number(offset[1]);
    if (start >= info.duration) return reject(416);
    const body = fragments(exe, file, start, signal);
    streaming = true; // child.close now owns the slot, even on cancellation.
    return new Response(body, {headers: {...headers, 'Content-Type':'video/mp4'}});
  } catch (error) {
    if (signal.aborted) return reject(499);
    if (error.code === 'ENOENT' || error.code === 'EACCES') return reject(503);
    return reject(error.killed ? 504 : 422);
  } finally {
    if (!streaming) slots--;
  }
}
