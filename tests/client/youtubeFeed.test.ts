import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SourceFeedEditor } from '../../src/components/settings/SourceFeedEditor';
import { parseFeed } from '../../src/server/wires';
import { youtubeChannelFeed } from '../../src/shared/youtubeFeed';

vi.mock('../../src/services/api', () => ({ apiService: { getUsers: () => [], getSettings: () => ({}) } }));

const channelId = 'UCabcdefghij_1234567890-';
const feedUrl = 'https://www.youtube.com/feeds/videos.xml?channel_id=UCabcdefghij_1234567890-';

describe('YouTube channel monitoring', () => {
  it.each([channelId, ` https://www.youtube.com/channel/${channelId}/?view=1 `, feedUrl])(
    'maps %s to the same canonical feed', input => {
      expect(youtubeChannelFeed(input)).toEqual({ channelId, feedUrl });
    });

  it.each(['@example', 'https://www.youtube.com/@example', 'UCshort',
    `https://youtube.com.example/channel/${channelId}`, `https://www.youtube.com/watch?v=${channelId}`])(
    'rejects unsupported channel input %s', input => {
      expect(youtubeChannelFeed(input)).toBeNull();
    });

  it('reopens a saved Atom channel in YouTube mode with its ID', () => {
    const html = renderToStaticMarkup(createElement(SourceFeedEditor, {
      source: { id: 'yt', name: 'اختبار', type: 'SOCIAL_MEDIA', reliabilityScore: 3, monitorTransport: 'feed', feedUrl },
      onSave: () => true, onClose: () => {},
    }));
    expect(html).toMatch(/<option value="youtube" selected/);
    expect(html).toContain(`value="${channelId}"`);
  });

  it('reads the public video link, stable identifier and original publication time through the Atom reader', () => {
    const parsed = parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015">
      <title>قناة الاختبار</title><yt:channelId>${channelId}</yt:channelId>
      <entry><id>yt:video:video123456</id><yt:videoId>video123456</yt:videoId>
        <title>نشرة الظهيرة</title>
        <link rel="alternate" href="https://www.youtube.com/watch?v=video123456"/>
        <published>2026-12-14T10:00:00+00:00</published><updated>2026-12-14T10:20:00+00:00</updated>
      </entry></feed>`);
    expect(parsed.items).toMatchObject([{ guid: 'yt:video:video123456', title: 'نشرة الظهيرة',
      link: 'https://www.youtube.com/watch?v=video123456', publishedAt: '2026-12-14T10:00:00.000Z' }]);
  });
});
