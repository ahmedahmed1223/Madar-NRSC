import { z } from 'zod';
import { projectSchema, type Project } from './project';
import type { Track, Tracks } from './transport';
import { restoreMap } from './mapImage';
import { restorePhoto } from './photo';

const maxAudio = 16_000_000;
const maxHeader = 196_608;
const maxPhotoHeader = 8*1024*1024;

function checkSize(project:Project,length:number) {
  const images = project.shots?.reduce((n,s) => n+(s.photo?.image.jpeg.length ?? 0),0) ?? 0;
  if (length > maxPhotoHeader || length-images > maxHeader) throw Error('ملف كبير');
}
async function restoreImages(project:Project) {
  await restoreMap(project.map);
  for (const shot of project.shots ?? []) if (shot.photo) await restorePhoto(shot.photo.image);
}
const magic = 'MADARAV1';
const trackNames = ['voice', 'music'] as const;
const audioExtension = /\.(?:aac|aif|aiff|flac|m4a|mp3|ogg|oga|opus|wav|webm|audio)$/i;
function safeAudioName(name: string) {
  const clean = name.replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, '-').slice(-245);
  return audioExtension.test(clean) ? clean : (clean || 'track') + '.audio';
}
const attachment = z.object({
  name: z.string().min(1).max(255).regex(/^[^\\/:*?"<>|\p{Cc}\p{Cf}]+$/u),
  size: z.number().int().positive().max(maxAudio),
  type: z.string().max(128).regex(/^audio\/[a-z0-9+.-]+$/i),
}).strict();
const manifest = z.object({ project: projectSchema, voice: attachment.optional(), music: attachment.optional() }).strict();

export async function decodeTrack(file: File): Promise<Track> {
  if (!file.size || file.size > maxAudio) throw Error('حجم الصوت غير صالح');
  const audio = new OfflineAudioContext(2, 1, 44100);
  const buffer = await audio.decodeAudioData(await file.arrayBuffer());
  if (!buffer.duration || buffer.duration > 300) throw Error('مدة الصوت غير صالحة');
  return { buffer, file, name: safeAudioName(file.name) };
}

// Length-prefixed JSON, then the original voice and music bytes in that order.
// No decompression, unpacking to disk, executable filenames or network references.
export function audioProject(project: Project, tracks: Tracks) {
  const files: File[] = [];
  const header: Record<string, unknown> = { project };
  for (const key of trackNames) {
    if (tracks[key]?.library) throw Error('يتطلب تسجيل المكتبة إعادة التحقق من حقوق الاستخدام.');
    const file = tracks[key]?.file;
    if (!file) continue;
    files.push(file);
    const type = file.type.split(';')[0];
    header[key] = { size: file.size, type: /^audio\/[a-z0-9+.-]+$/i.test(type) ? type : 'audio/octet-stream',
      name: safeAudioName(file.name) };
  }
  const body = new TextEncoder().encode(JSON.stringify(manifest.parse(header)));
  checkSize(project,body.length);
  if (!files.length) throw Error('تعذّر تجميع المشروع');
  const length = new ArrayBuffer(4);
  new DataView(length).setUint32(0, body.length);
  return new Blob([magic, length, body, ...files], { type: 'application/octet-stream' });
}

export async function readProject(file: Blob, decode = decodeTrack) {
  const tracks: Tracks = {};
  if (await file.slice(0, magic.length).text() !== magic) {
    if (file.size > maxPhotoHeader) throw Error('ملف كبير');
    const project = projectSchema.parse(JSON.parse(await file.text()));
    checkSize(project,file.size);
    await restoreImages(project);
    return { project, tracks };
  }
  const start = magic.length + 4;
  const length = new DataView(await file.slice(magic.length, start).arrayBuffer()).getUint32(0);
  if (!length || length > maxPhotoHeader || start + length >= file.size) throw Error('بيانات ناقصة');
  let offset = start + length;
  const header = manifest.parse(JSON.parse(await file.slice(start, offset).text()));
  checkSize(header.project,length);
  if (offset + (header.voice?.size ?? 0) + (header.music?.size ?? 0) !== file.size) throw Error('حجم غير مطابق');
  for (const key of trackNames) {
    const info = header[key];
    if (!info) continue;
    const audio = new File([file.slice(offset, offset + info.size)], safeAudioName(info.name), { type: info.type });
    tracks[key] = await decode(audio);
    offset += info.size;
  }
  await restoreImages(header.project);
  return { project: header.project, tracks };
}
