const feedPrefix = 'https://www.youtube.com/feeds/videos.xml?channel_id=';

export function youtubeChannelFeed(input: string): { channelId: string; feedUrl: string } | null {
  const value = input.trim();
  let channelId = value;
  if (value.startsWith(feedPrefix)) {
    channelId = value.slice(feedPrefix.length);
  } else if (!value.startsWith('UC')) {
    let url: URL;
    try { url = new URL(value); } catch { return null; }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port ||
        !['www.youtube.com', 'youtube.com', 'm.youtube.com'].includes(url.hostname)) return null;
    channelId = /^\/channel\/([^/]+)\/?$/.exec(url.pathname)?.[1] ?? '';
  }
  return /^UC[\w-]{22}$/.test(channelId) ? { channelId, feedUrl: feedPrefix + channelId } : null;
}
