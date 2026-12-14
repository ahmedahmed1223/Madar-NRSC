import type { NewsSource } from '../types';
import { youtubeChannelFeed } from './youtubeFeed';

export const socialLabels = { x: 'X', telegram: 'تيليجرام', whatsapp: 'واتساب' } as const;
export type SocialChannel = keyof typeof socialLabels;
export const isSocialChannel = (value: unknown): value is SocialChannel =>
  value === 'x' || value === 'telegram' || value === 'whatsapp';

export function channelOf(source: NewsSource) {
  if (!source.feedUrl) return;
  if (isSocialChannel(source.monitorTransport)) {
    const href = socialChannelUrl(source.monitorTransport, source.feedUrl);
    if (href) return { href, label: socialLabels[source.monitorTransport] };
  }
  if (source.monitorTransport && source.monitorTransport !== 'feed') return;
  const youtube = youtubeChannelFeed(source.feedUrl);
  if (youtube) return { href: 'https://www.youtube.com/channel/' + youtube.channelId, label: 'يوتيوب' };
}

export function monitoringLabel(source: NewsSource) {
  const channel = channelOf(source);
  if (channel) return [channel.label, source.channelOwner === 'organization' ? 'المؤسسة' : 'مصدر عام',
    source.feedEnabled ? 'جلب تلقائي' : 'رصد يدوي'].join(' · ');
  const kind = source.monitorTransport === 'web' ? 'صفحة ويب' : 'خلاصة RSS';
  return kind + (source.feedEnabled ? ' مفعّلة' : ' متوقفة');
}

/** Public channel profiles only. Never save invite codes, credentials or tracking queries. */
export function socialChannelUrl(platform: SocialChannel, raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !/^https:\/\//i.test(raw.trim()) || raw.length > 512) return;
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || raw.includes('\\')) return;
  const host = url.hostname.replace(/^www\./, '');
  if (platform === 'x' && (host === 'x.com' || host === 'twitter.com')) {
    const handle = /^\/([a-zA-Z0-9_]{1,15})\/?$/.exec(url.pathname)?.[1];
    if (handle && !/^(home|explore|intent|messages|search|settings|notifications|i|share|compose)$/i.test(handle)) return 'https://x.com/' + handle;
  }
  if (platform === 'telegram' && host === 't.me') {
    const handle = /^\/(?:s\/)?([a-zA-Z][a-zA-Z0-9_]{3,31})\/?$/.exec(url.pathname)?.[1];
    if (handle && !/^(share|joinchat|proxy|socks|addstickers|login|contact|settings|iv)$/i.test(handle)) return 'https://t.me/' + handle;
  }
  if (platform === 'whatsapp' && host === 'whatsapp.com') {
    const channel = /^\/channel\/([a-zA-Z0-9_-]{8,100})\/?$/.exec(url.pathname)?.[1];
    if (channel) return 'https://whatsapp.com/channel/' + channel;
  }
}
