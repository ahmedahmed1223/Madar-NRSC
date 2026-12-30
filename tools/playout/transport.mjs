import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer, isIPv4 } from 'node:net';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { ffmpegPath, inspect, ndiTool } from './ffmpeg.mjs';

export async function capabilities() {
  const exe = await ffmpegPath();
  if (!exe) return { ffmpeg: false, srt: false, rtmp: false, rtmps: false, ndi: false, devices: [] };
  const [formats, protocols, encoders] = await Promise.all(
    ['-devices', '-protocols', '-encoders'].map((arg) => inspect(exe, [arg])),
  );
  const av = encoders.includes('libx264') && /\baac\s/.test(encoders);
  const outputs = new Set(protocols.split('Output:').pop().split(/\s+/));
  const srt = av && outputs.has('srt');
  const rtmp = av && process.platform==='win32' && outputs.has('rtmp');
  const rtmps = av && process.platform==='win32' && outputs.has('rtmps') && outputs.has('tls');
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
  return { ffmpeg: true, srt, rtmp, rtmps, ndi, devices };
}
const ndiOutput = mode => mode === 'ndi' || mode === 'ndiTest';

const rtmpOutput = mode => mode === 'rtmp' || mode === 'rtmps';
function networkPreset(target) {
  if (rtmpOutput(target.mode)) {
    if (typeof target.streamKey!=='string'||!/^[a-zA-Z0-9_.~%:/=+?&@-]{1,768}$/.test(target.streamKey))
      throw Error('Invalid publishing key');
    return 'rtmp_playpath='+target.streamKey+'\n';
  }
  if (target.mode==='srt' && (target.encrypted===true || target.passphrase!==undefined && target.passphrase!=='')) {
    if (typeof target.passphrase!=='string'||!/^[\x21-\x7e]{10,79}$/.test(target.passphrase))
      throw Error('Invalid SRT passphrase');
    return 'passphrase='+target.passphrase+'\n';
  }
  return '';
}
function publishServer(target) {
  const raw=target.server;
  if (typeof raw!=='string' || raw.length>380 ||
      !/^rtmps?:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?\/[A-Za-z0-9_-]{1,96}\/?$/.test(raw))throw Error('Invalid endpoint');
  const url=new URL(raw);
  if (url.protocol!==target.mode+':' || url.port==='0' || url.hostname==='0.0.0.0')throw Error('Invalid endpoint');
  return raw.replace(/\/$/,'');
}
// FFmpeg reads its credential at startup from a one-use, local named pipe.
// No key material appears in argv, preset files, engine state, events or logs.
async function presetPipe(text) {
  if (!text) return;
  if (process.platform!=='win32') throw Error('Protected output requires Windows');
  const path='\\\\.\\pipe\\MadarPlayout-'+randomUUID();
  const server=createServer(socket=>{
    server.close();
    socket.on('error',()=>{});
    socket.setTimeout(3000,()=>socket.destroy());
    socket.end(text);
    text='';
  });
  server.maxConnections=1;
  server.listen({path,exclusive:true,readableAll:false,writableAll:false});
  await once(server,'listening');
  function close(){text='';if(server.listening)server.close()}
  server.on('error',close);
  return {path,close};
}

export function outputArgs(target, caps, preset, outputLatencyMs) {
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
  // Electron stamps WebAudio at its output clock while the canvas is sampled
  // on the renderer clock. Move video PTS onto the measured clock *before*
  // quantizing to 25 Hz. Never trim a PCM sample or change the rates. Keep
  // the existing timeline if the sink cannot supply a sane low-latency
  // reading (maximum two NDI ticks). Do not accept an offset from the desk.
  const lead = rawPair && Number.isFinite(outputLatencyMs) && outputLatencyMs > 0 && outputLatencyMs <= 80
    ? Math.round(outputLatencyMs) : 0;
  const align = lead ? 'setpts=PTS+' + lead + '/1000/TB,' : '';
  const fps = rawPair ? align + 'fps=25:start_time=0' : 'fps=25';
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
  const rtmp=rtmpOutput(target.mode) && caps[target.mode];
  const latency=target.latency===undefined?250:target.latency;
  if (rtmp || (
    target.mode === 'srt' &&
    caps.srt &&
    isIPv4(target.host) &&
    Number.isInteger(target.port) &&
    target.port > 0 &&
    target.port <= 65535 &&
    Number.isInteger(latency) && latency>=20 && latency<=5000
  )) {
    const secret=!!networkPreset(target);
    if(secret && !/^\\\\\.\\pipe\\MadarPlayout-[a-f0-9-]{36}$/.test(preset||''))throw Error('Missing protected preset');
    const url=rtmp?publishServer(target):'srt://'+target.host+':'+target.port+
      '?mode=caller&transtype=live&latency='+(latency*1000)+'&pkt_size=1316'+(secret?'&pbkeylen=32&enforced_encryption=1':'');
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
      ...(secret?['-fpre',preset]:[]),
      ...(target.mode==='rtmps'?['-tls_verify','1','-verifyhost',new URL(url).hostname]:[]),
      ...(rtmp?['-flvflags','no_duration_filesize']:[]),
      '-f',
      rtmp?'flv':'mpegts',
      url,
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
export function createTransport({ send, notify, readOutputLatency }) {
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
      old.pipe?.close();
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
    let pipe;
    try {
      const caps = await capabilities(),
        exe = await ffmpegPath();
      if (version !== generation) return last;
      if (!exe || !caps.ffmpeg) return push({ state: 'error', message: 'افحص تثبيت FFmpeg.' });
      const mode=p.mode;
      const outputLatencyMs = ndiOutput(mode) && caps.ndi ? await readOutputLatency?.() : undefined;
      if (version !== generation) return last;
      pipe = await presetPipe(networkPreset(p));
      if (version !== generation) {pipe?.close();return last}
      const args = outputArgs(p, caps, pipe?.path, outputLatencyMs);
      const env={...process.env};
      for (const key of Object.keys(env)) if(key.toUpperCase()==='FFREPORT')delete env[key];
      const options = { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env };
      const proc = spawn(exe, args, options);
      const session = (run = { id: randomUUID(), mode, proc, pipe, updated: Date.now() });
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
          push({ mode, state: 'sending', frames: frame });
        }
      };
      if (ndiOutput(mode)) {
        const exercise = mode === 'ndiTest';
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
      push({ mode, state: 'starting' });
      if ((await send({ type: 'stream', value: true, session: session.id, lowLatency: ndiOutput(mode) })) === false) fail();
      return last;
    } catch {
      pipe?.close();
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
