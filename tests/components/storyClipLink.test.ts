import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { StoryClipLink } from '../../src/components/bulletins/StoryClipLink';

const render = (url?: string) => renderToStaticMarkup(createElement(StoryClipLink, { url, slug: 'تقرير محلي' }));

it('offers an isolated link to the exact external clip without loading third-party media', () => {
  const markup = render('https://video.example.org/watch?v=1&start=3');
  expect(markup).toContain('href="https://video.example.org/watch?v=1&amp;start=3"');
  expect(markup).toContain('rel="noopener noreferrer"');
  expect(markup).toContain('target="_blank"');
  expect(markup).toContain('فتح الفيديو الخارجي في تبويب جديد · تقرير محلي');
  expect(markup).not.toMatch(/<(video|iframe|img)\b/);
});

it('renders nothing for missing or unsafe links, including malformed local drafts', () => {
  for (const url of [undefined, '', 'javascript:alert(1)', '//other.test/video', 'https://host\\path', 'https://user:pass@host']) {
    expect(render(url)).toBe('');
  }
});
