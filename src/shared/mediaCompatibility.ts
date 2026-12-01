import type { MediaAsset, NewsItem } from '../types';
import { videosOf } from './newsVideos';

/** Canonical media payload used for new writes; historical fileUrl remains readable. */
export function canonicalMediaAsset<T extends Partial<MediaAsset>>(asset: T): T & { url?: string } {
  const { fileUrl, ...rest } = asset as T & { fileUrl?: string };
  return { ...rest, ...(rest.url || !fileUrl ? {} : { url: fileUrl }) } as T & { url?: string };
}

/** Canonical news payload used for new writes; historical videoUrl remains readable. */
export function canonicalNewsItem<T extends Partial<NewsItem>>(item: T): T & { videos?: NonNullable<NewsItem['videos']> } {
  const { videoUrl, videos, ...rest } = item as T & { videoUrl?: string };
  if (Array.isArray(videos)) return { ...rest, videos } as T & { videos?: NonNullable<NewsItem['videos']> };
  const clips = videosOf({ videos, videoUrl });
  return { ...rest, ...(clips.length ? { videos: clips } : {}) } as T & { videos?: NonNullable<NewsItem['videos']> };
}
