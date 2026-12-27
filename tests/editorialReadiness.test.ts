import { expect, it } from 'vitest';
import { editorialDefaults, editorialDefaultsError } from '../src/shared/editorialDefaults';
import { newsReadiness, readinessProfiles, storyReadiness } from '../src/shared/editorialReadiness';
import { spokenReadTime } from '../src/shared/readTime';

const defaults = editorialDefaults();
const content = 'افتتحت البلدية مركز الخدمات الجديد صباح اليوم بعد انتهاء الأعمال الميدانية';
const news = { title: 'افتتاح مركز خدمات', sourceId: 'source', sourceName: 'البلدية', content, keywords: ['الخدمات'] };
const story = { slug: 'افتتاح', script: content, reads: true, clip: false, timing: { read: 6, total: 6 }, videoReady: false };

it('uses exactly the editor spoken time (lead and visible body) for news without changing rundown timing', () => {
  const body = '<p>واحد اثنان ثلاثة أربعة خمسة ستة سبعة ثمانية تسعة عشرة</p><p>أحد عشر اثنا عشر ثلاثة عشر أربعة عشر</p>';
  expect(newsReadiness({ content: body }, defaults).seconds).toBe(8);
  for (const [summary, content] of [['مقدمة من كلمتين', body], ['عنوان فرعي', '<p>&nbsp;</p>'], ['', ''], ['أول', '<i>ثانٍ</i>']]) {
    expect(newsReadiness({ title: 'عنوان غير منطوق', summary, content }, defaults).seconds)
      .toBe(spokenReadTime(summary, content).seconds);
  }
});

it('sums only visible weights exactly, including when graphics, video or a linked source are absent', () => {
  for (const profile of Object.keys(readinessProfiles) as (keyof typeof readinessProfiles)[]) {
    const options = { ...defaults, newsReadiness: profile, studioReadiness: profile, reportReadiness: profile };
    for (const graphic of ['complete', 'incomplete', 'unknown', undefined] as const) {
      for (const result of [newsReadiness(news, options, graphic), storyReadiness({ ...story, graphic }, options),
        storyReadiness({ ...story, graphic, clip: true, news }, options)]) {
        expect(result.items.reduce((n, item) => n + item.weight, 0)).toBe(100);
        expect(result.items.filter(item => item.pass).reduce((n, item) => n + item.weight, 0)).toBe(result.points);
      }
    }
  }
});

it('shows field-report blockers independently of the headline and applies station weighting', () => {
  const missing = newsReadiness({ title: 'أ', content, summary: content, deskAlertCount: 1, isBreaking: true }, defaults, 'incomplete');
  expect(missing.items.filter(item => !item.pass && item.block).map(item => item.key)).toEqual(['title', 'text', 'graphics']);
  expect(missing.profile).toBe('sources');
  const custom = editorialDefaults({ editorialByStation: { gaza: { urgentReadiness: 'production' } } }, 'gaza');
  expect(newsReadiness({ ...news, isBreaking: true }, custom).profile).toBe('production');
  expect(newsReadiness(news, custom).points).toBe(100);
  expect(newsReadiness(news, custom).seconds).toBeGreaterThan(0);
  expect(editorialDefaultsError({ urgentReadiness: 'other' as 'production' })).toContain('جاهزية');
});

it('separates air prerequisites from sending blockers and keeps presenter timing', () => {
  const result = storyReadiness({ ...story, clip: true }, defaults);
  expect(result.profile).toBe('production');
  expect(result.seconds).toBe(6);
  expect(result.items.filter(item => !item.pass)).toEqual([expect.objectContaining({ key: 'video', block: 'الهواء' })]);
  const unknown = storyReadiness({ ...story, graphic: 'unknown' }, defaults);
  expect(unknown.items.find(item => item.key === 'graphics')).toMatchObject({ pass: false, block: undefined });
  expect(storyReadiness(story, defaults).points).toBe(100);
});
