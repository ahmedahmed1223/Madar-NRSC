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
export function outputArgs(target, caps) {
  const input = [
    '-nostdin',
    '-loglevel',
    'quiet',
    '-probesize',
    '2000000',
    '-analyzeduration',
    '500000',
    '-f',
    'webm',
    '-i',
    'pipe:0',
  ];
  const video = ['-map', '0:v:0', '-vf', 'fps=25,scale=1920:1080:flags=fast_bilinear,setsar=1'];
  const sound = ['-map', '0:a:0', '-ar', '48000', '-ac', '2'];
  if (target.mode === 'test') return [...input, ...video, ...sound, '-progress', 'pipe:1', '-f', 'null', '-'];
  if (target.mode === 'ndi' && caps.ndi)
    return [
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

function ndiFrames(proc, sink, alive, progress) {
  let count = 0;
  const pipes = [proc.stdout, proc.stderr];
  for (const [stream, size, label] of [
    [proc.stdout, 1920 * 1080 * 2, 118],
    [proc.stderr, 1920 * 4, 97],
  ]) {
    let frame = Buffer.allocUnsafe(size + 5),
      used = 0;
    stream.on('data', (chunk) => {
      for (let offset = 0; alive() && offset < chunk.length; ) {
        const bytes = chunk.copy(frame, 5 + used, offset, offset + size - used);
        used += bytes;
        offset += bytes;
        if (used !== size) continue;
        frame[0] = label;
        frame.writeUInt32LE(size, 1);
        if (!sink.stdin.write(frame)) {
          pipes.forEach((p) => p.pause());
          sink.stdin.once('drain', () => pipes.forEach((p) => p.resume()));
        }
        if (label === 118) progress(++count);
        frame = Buffer.allocUnsafe(size + 5);
        used = 0;
      }
    });
  }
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
      if (p.mode === 'ndi') {
        session.ndi = spawn(ndiTool, [], options);
        bind(session.ndi);
        session.ndi.stderr.resume();
        session.ndi.stdout.resume();
        ndiFrames(proc, session.ndi, active, progress);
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
      if ((await send({ type: 'stream', value: true, session: session.id })) === false) fail();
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
