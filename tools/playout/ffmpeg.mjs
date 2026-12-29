import { access } from 'node:fs/promises';
import { dirname, join, delimiter, isAbsolute } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
export const ndiTool = join(dirname(process.execPath), 'tools', 'MadarPlayoutNDI.exe');
export async function ffmpegPath() {
  const dirs = [join(dirname(process.execPath), 'tools'), ...(process.env.PATH || '').split(delimiter)];
  for (const dir of dirs) {
    if (!isAbsolute(dir) || dir.startsWith('\\\\')) continue;
    const exe = join(dir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
    try {
      await access(exe);
      return exe;
    } catch {}
  }
}
export async function inspect(exe, args) {
  try {
    const { stdout, stderr } = await promisify(execFile)(exe, ['-hide_banner', ...args], {
      timeout: 6000,
      windowsHide: true,
      maxBuffer: 512000,
    });
    return stdout + '\n' + stderr;
  } catch {
    return '';
  }
}
export async function transcode(file, dest, audio, signal, progress) {
  const exe = await ffmpegPath();
  if (!exe) throw Error('يلزم تثبيت FFmpeg لتهيئة هذا الملف.');
  const formats =
    'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,asf,mxf,mpegts,mpeg,mpegvideo,flv,dv,wav,flac,ogg,aac,mp3,ac3,aiff';
  const args = [
    '-nostdin',
    '-nostats',
    '-loglevel',
    'error',
    '-xerror',
    '-n',
    '-threads',
    '2',
    '-protocol_whitelist',
    'file',
    '-format_whitelist',
    formats,
    '-i',
    file,
    '-map_metadata',
    '-1',
    '-map_chapters',
    '-1',
    '-progress',
    'pipe:1',
    ...(audio
      ? ['-map', '0:a:0', '-c:a', 'pcm_s16le', '-f', 'wav']
      : [
          '-map',
          '0:v:0',
          '-map',
          '0:a:0?',
          '-vf',
          'bwdif=mode=send_frame:deint=interlaced,scale=trunc(iw/2)*2:trunc(ih/2)*2',
          '-c:v',
          'libx264',
          '-threads',
          '2',
          '-preset',
          'veryfast',
          '-crf',
          '17',
          '-g',
          '25',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          '-b:a',
          '192k',
          '-movflags',
          '+faststart',
          '-f',
          'mp4',
        ]),
    '-ar',
    '48000',
    '-ac',
    '2',
    dest,
  ];
  await new Promise((ok, no) => {
    const proc = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], signal });
    proc.stdout.on('data', (data) => {
      const v = /out_time_us=(\d+)/.exec(String(data));
      if (v) progress(Number(v[1]) / 1e6);
    });
    proc.on('error', no);
    proc.on('close', (code) =>
      code === 0 ? ok() : no(Error('تعذّرت التهيئة. راجع الملف ودعم الترميز والمساحة المتاحة.')),
    );
  });
}
