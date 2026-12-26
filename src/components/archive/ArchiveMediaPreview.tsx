import { useState } from 'react';
import { File, Film, Image, Music2 } from 'lucide-react';

export type ArchiveMediaKind = 'video' | 'audio' | 'image' | 'other';

export interface ArchiveMedia {
  mediaKind?: ArchiveMediaKind;
  canThumbnail?: boolean;
  contentType?: string;
}

export function archiveMediaKind(item: ArchiveMedia, name: string): ArchiveMediaKind {
  if (item.mediaKind) return item.mediaKind;
  const content = item.contentType?.split('/')[0];
  if (content === 'audio' || content === 'video' || content === 'image') return content;
  if (/\.(mp3|wav|m4a|ogg|aac|flac)$/i.test(name)) return 'audio';
  if (/\.(jpe?g|png|gif|webp|avif|heic|heif|tiff?|bmp)$/i.test(name)) return 'image';
  if (/\.(mp4|webm|mov|m4v|mkv|avi|mxf|mpeg|mpg|ts)$/i.test(name)) return 'video';
  return 'other';
}

const mediaIcons = { video: Film, audio: Music2, image: Image, other: File };

export function ArchiveThumbnail({ src, kind, eager }: { src?: string; kind: ArchiveMediaKind; eager?: boolean }) {
  const [failed, setFailed] = useState(false);
  const Icon = mediaIcons[kind];
  return <span className="relative grid h-12 w-20 shrink-0 place-items-center overflow-hidden rounded-md bg-slate-100 text-slate-500" aria-hidden="true">
    <Icon size={18} />
    {src && !failed && <img src={src} className="absolute inset-0 size-full object-cover" alt="" loading={eager ? 'eager' : 'lazy'}
      decoding="async" onError={() => setFailed(true)} />}
  </span>;
}

export function ArchiveImagePreview({ src, title }: { src: string; title: string }) {
  const [failed, setFailed] = useState(false);
  return failed
    ? <p role="status" className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">لا تتوفر معاينة لهذه الصورة من مصدر التخزين.</p>
    : <img src={src} alt={title} className="max-h-[45vh] w-full rounded-lg bg-slate-100 object-contain" onError={() => setFailed(true)} />;
}
