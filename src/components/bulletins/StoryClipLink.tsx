import { ExternalLink } from 'lucide-react';
import { validClipUrl } from '../../shared/bulletins';

export function StoryClipLink({ url, slug }: { url?: string; slug: string }) {
  if (!validClipUrl(url)) return null;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" title={url}
      aria-label={`فتح الفيديو الخارجي في تبويب جديد · ${slug}`}
      className="inline-flex min-h-11 items-center gap-1 rounded text-xs font-semibold text-blue-700 hover:underline focus-visible:ring-2 lg:pointer-fine:min-h-8">
      <ExternalLink aria-hidden className="size-4" /> فتح الفيديو الخارجي
    </a>
  );
}
