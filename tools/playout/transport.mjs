import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { isIPv4 } from 'node:net';
import { randomUUID } from 'node:crypto';
import { ffmpegPath, inspect, ndiTool } from './ffmpeg.mjs';

export async function capabilities() {
  const exe = await ffmpegPath();
  if (!exe) return { ffmpeg: false, srt: false, ndi: false, devices: [] };
  const [formats, protocols, encoders] = await Promise.all(
    ['-devices', '-protocols', '-encoders'].map((arg) => inspect(exe, [arg])),
  );
  const srt =
    /^\s*srt\s*$/m.test(protocols.split('Output:').pop()) && encoders.includes('libx264') && /\baac\s/.test(encoders);
  const ndi =
    process.platform === 'win32' &&
    (await Promise.all(
      [
        ndiTool,
        join(
          process.env.ProgramFiles || 'C:\\Program Files',
          'NDI',
          'NDI 6 Tools',
          'Runtime',
          'Processing.NDI.Lib.x64.dll',
        ),
      ].map((f) => access(f)),
    ).then(
      () => true,
      () => false,
    ));
  const raw = /E\s+decklink\b/.test(formats) ? await inspect(exe, ['-sinks', 'decklink']) : '';
  const devices = raw
    .split(/\r?\n/)
    .map((line) => /^\s*[* ]?\s*(.+?)\s+\[.*\]/.exec(line)?.[1]?.trim())
    .filter((v) => v && !v.startsWith('-') && v.length < 180 && !/[\u0000-\u001f]/.test(v));
  return { ffmpeg: true, srt, ndi, devices };
}
const ndiOutput = mode => mode === 'ndi' || mode === 'ndiTest';

export function outputArgs(target, caps) {
  const rawPair = ndiOutput(target.mode);
  const input = [
    '-nostdin',
    '-loglevel',
    'quiet',
    '-probesize',
    '2000000',
    '-analyzeduration',
    rawPair ? '50000' : '500000',
    // Only the internal WebM recorder feeds these pipes. Bound decoder
    // lookahead on many-core desks instead of waiting for a large frame pool.
    ...(rawPair ? ['-threads:v', '2'] : []),
    '-f',
    'webm',
    '-i',
    'pipe:0',
  ];
  // MediaRecorder can start the tracks at different timestamps. The NDI
  // pipes lose timestamps and pair by index, so align them before splitting.
  const fps = rawPair ? 'fps=25:start_time=0' : 'fps=25';
  const video = ['-map', '0:v:0', '-vf', fps + ',scale=1920:1080:flags=fast_bilinear,setsar=1'];
  const sound = ['-map', '0:a:0', '-ar', '48000', '-ac', '2'];
  if (target.mode === 'test') return [...input, ...video, ...sound, '-progress', 'pipe:1', '-f', 'null', '-'];
  if (rawPair && caps.ndi)
    return [
      // Keep WebM's zero origin. Rebasing on negative Opus preroll would
      // insert a second encoder delay after the decoder trims the priming.
      '-copyts',
      ...input,
      ...video,
      '-pix_fmt',
      'uyvy422',
      '-c:v',
      'rawvideo',
      '-f',
      'rawvideo',
      'pipe:1',
      ...sound,
      '-af',
      'aresample=48000:async=1:first_pts=0',
      '-c:a',
      'pcm_s16le',
      '-f',
      's16le',
      'pipe:2',
    ];
  if (target.mode === 'decklink' && caps.devices.includes(target.device))
    return [
      ...input,
      ...video,
      ...sound,
      '-pix_fmt',
      'uyvy422',
      '-c:v',
      'wrapped_avframe',
      '-c:a',
      'pcm_s16le',
      '-progress',
      'pipe:1',
      '-f',
      'decklink',
      target.device,
    ];
  if (
    target.mode === 'srt' &&
    caps.srt &&
    isIPv4(target.host) &&
    Number.isInteger(target.port) &&
    target.port > 0 &&
    target.port <= 65535
  ) {
    return [
      ...input,
      ...video,
      ...sound,
      '-c:v',
      'libx264',
      '-threads',
      '4',
      '-preset',
      'veryfast',
      '-tune',
      'zerolatency',
      '-g',
      '25',
      '-b:v',
      '8M',
      '-maxrate',
      '9M',
      '-bufsize',
      '8M',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-progress',
      'pipe:1',
      '-f',
      'mpegts',
      'srt://' + target.host + ':' + target.port + '?mode=caller&transtype=live&latency=250000&pkt_size=1316',
    ];
  }
  throw Error('المخرج أو عنوان الاستقبال غير متاح.');
}

export function ndiFrames(proc, sink, alive, progress, fail) {
  const out = sink.stdin;
  const pictureBytes = 1920 * 1080 * 2, soundBytes = (48000 / 25) * 4;
  const video = [], audio = [];
  function header(tag, size) {
    const bytes = Buffer.alloc(5, tag);
    bytes.writeUInt32LE(size, 1);
    return bytes;
  }
  const v = header('v', pictureBytes), a = header('a', soundBytes);
  let count = 0, failed = false;
  function abort() {
    if (failed || !alive()) return;
    failed = true;
    fail();
  }
  function pump() {
    try {
      // Pull both pipes. Blocking only the leading pipe could prevent FFmpeg from
      // writing the other one. Stop on excessive skew rather than dropping media.
      while (!failed && alive() && !out.writableNeedDrain) {
        const pixels = proc.stdout.read(pictureBytes);
        const pcm = proc.stderr.read(soundBytes);
        if (!pixels && !pcm) return;
        if ((pixels && pixels.length !== pictureBytes) || (pcm && pcm.length !== soundBytes)) return abort();
        if (pixels) video.push(pixels);
        if (pcm) audio.push(pcm);
        if (video.length && audio.length) {
          if (!out.writable) return abort();
          // One ordered write batch per clock tick, without a second 4 MB copy.
          out.cork();
          out.write(v);
          out.write(video.shift());
          out.write(a);
          out.write(audio.shift());
          out.uncork();
          progress(++count);
        }
        // 480 ms of video or 1.28 s of PCM. Includes room for recorder bursts.
        if (video.length > 12 || audio.length > 32) return abort();
      }
    } catch { abort(); }
  }
  for (const input of [proc.stdout, proc.stderr]) {
    input.on('readable', pump);
    input.on('error', abort);
    input.once('end', abort);
    input.once('close', abort);
  }
  out.on('drain', pump);
  out.on('error', abort);
  out.once('close', abort);
}
export function createTransport({ send, notify }) {
  let run,
    starting = false,
    last = { state: 'off' },
    generation = 0;
  const push = (s) => {
    last = s;
    notify(last);
    return last;
  };
  function stop(reason = '') {
    generation++;
    const old = run;
    run = undefined;
    if (old) {
      clearInterval(old.guard);
      clearTimeout(old.expiry);
      try {
        Promise.resolve(send({ type: 'stream', session: old.id, value: false })).catch(() => {});
      } catch {}
      old.proc.kill();
      old.ndi?.kill();
    }
    return push({ state: reason ? 'error' : 'off', message: reason });
  }
  async function request(p) {
    if (!p || p.action === 'status') return last;
    if (p.action === 'stop') return stop();
    if (p.action === 'inspect') return capabilities();
    if (p.action !== 'start' || starting || run || p.confirm !== true) return last;
    starting = true;
    const version = ++generation;
    try {
      const caps = await capabilities(),
        exe = await ffmpegPath();
      if (version !== generation) return last;
      if (!exe || !caps.ffmpeg) return push({ state: 'error', message: 'افحص تثبيت FFmpeg.' });
      const args = outputArgs(p, caps);
      const options = { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] };
      const proc = spawn(exe, args, options);
      const session = (run = { id: randomUUID(), mode: p.mode, proc, updated: Date.now() });
      const active = () => run === session;
      const fail = () => {
        if (active()) stop('توقّف المخرج. افحص المستقبل والترميز والصوت قبل إعادة المحاولة.');
      };
      function bind(child) {
        child.on('error', fail);
        child.on('exit', fail);
        child.stdin.on('error', fail);
      }
      bind(proc);
      let frame = 0,
        posted = 0;
      const progress = (n) => {
        if (!active() || n <= frame) return;
        frame = n;
        session.updated = Date.now();
        if (session.updated - posted >= 500) {
          posted = session.updated;
          push({ mode: p.mode, state: 'sending', frames: frame });
        }
      };
      if (ndiOutput(p.mode)) {
        const exercise = p.mode === 'ndiTest';
        session.ndi = spawn(ndiTool, exercise ? ['--test-105'] : [], options);
        if (exercise) session.expiry=setTimeout(()=>{if(active())stop();}, 235000);
        bind(session.ndi);
        session.ndi.stderr.resume();
        let acknowledged=false;
        session.ndi.stdout.once('data',bytes=>{
          if(active() && bytes.toString('ascii').trim()==='ready')acknowledged=true;
          else fail();
        });
        ndiFrames(proc, session.ndi, active, count=>{if(acknowledged)progress(count);}, fail);
      } else {
        proc.stderr.resume();
        proc.stdout.on('data', (b) => {
          const match = /\bframe=(\d+)/.exec(String(b));
          if (match) progress(Number(match[1]));
        });
      }
      session.guard = setInterval(() => {
        if (Date.now() - session.updated > (frame ? 5000 : 12000)) fail();
      }, 1000);
      push({ mode: p.mode, state: 'starting' });
      if ((await send({ type: 'stream', value: true, session: session.id, lowLatency: ndiOutput(p.mode) })) === false) fail();
      return last;
    } catch {
      if (version !== generation) return last;
      return stop('تعذّر فتح المخرج. تحقق من إعداداته ومتطلباته.');
    } finally {
      starting = false;
    }
  }
  async function packet(id, chunk) {
    const current = run;
    if (!current || id !== current.id || !(chunk instanceof Uint8Array) || !chunk.length || chunk.length > 16777216)
      return false;
    const out = current.proc.stdin;
    if (out.destroyed || out.writableLength > 4194304) {
      stop('تأخّر ترميز الخرج. أوقفنا الإرسال لحماية التشغيل المحلي.');
      return false;
    }
    return new Promise((done) => out.write(chunk, (error) => done(!error && run === current)));
  }
  return { request, packet, stop };
}
