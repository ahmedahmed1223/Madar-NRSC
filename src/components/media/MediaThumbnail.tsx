import { useState, type ReactNode } from 'react';
import { FileAudio, FileImage, FileText, Film } from 'lucide-react';
import type { MediaAsset } from '../../types';
import { mediaUploadId } from './MediaStorageControls';

interface Props {
  asset: MediaAsset & { thumbnailUrl?: string; posterUrl?: string };
  className?: string;
  icon?: ReactNode;
  alt?: string;
}

const icons = { IMAGE: FileImage, AUDIO: FileAudio, VIDEO: Film, PDF: FileText, DOCUMENT: FileText };

/** Keep the original type visible when a preview is pending, unsupported or unavailable. */
export function MediaThumbnail({ asset, className = 'h-full w-full object-cover', icon, alt = '' }: Props) {
  const upload = mediaUploadId(asset);
  const original = asset.mediaType === 'IMAGE' ? asset.fileUrl || asset.url : undefined;
  // Uploaded assets always pass through the protected endpoint. Never download their
  // original videos, audio or PDFs on a grid redraw, including on preview failure.
  const src = upload ? '/api/v1/media/files/' + upload + '/thumbnail' : asset.thumbnailUrl || asset.posterUrl || original;
  const fallback = upload && asset.mediaType === 'IMAGE' && (asset.fileSizeBytes ?? asset.fileSize ?? Infinity) <= 512 * 1024
    ? original : undefined;
  return <Frame key={JSON.stringify([asset.id, src, fallback])} src={src} fallback={fallback}
    Icon={icons[asset.mediaType] || FileText} className={className} icon={icon} alt={alt} />;
}

function Frame({ src, fallback, className, icon, alt, Icon }: Omit<Props, 'asset'> & { src?: string; fallback?: string; Icon: typeof FileText }) {
  const [url, setUrl] = useState(src);
  const [ready, setReady] = useState(false);
  return <>
    {!ready && <span data-media-thumbnail-placeholder aria-hidden="true" className={`absolute inset-0 flex items-center justify-center text-slate-500 dark:text-slate-300 ${url ? 'motion-safe:animate-pulse bg-slate-100 dark:bg-slate-800' : ''}`}>
      {icon ?? <Icon className="size-1/2 max-h-10 max-w-10" />}
    </span>}
    {url && <img src={url} alt={alt} loading="lazy" decoding="async" referrerPolicy="no-referrer"
      onLoad={() => setReady(true)} onError={() => setUrl(url === fallback ? undefined : fallback)}
      className={`${className} motion-safe:transition-opacity ${ready ? '' : 'opacity-0'}`} />}
  </>;
}
