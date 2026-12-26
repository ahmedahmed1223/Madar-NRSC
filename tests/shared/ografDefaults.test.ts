import { expect, test } from 'vitest';
import { graphicFieldChoices, initialGraphicValues, sourceValue } from '../../src/components/bulletins/ografInstanceDraft';
import { graphicDefaultsSchema, suggestedGraphic } from '../../src/shared/ografDefaults';

const source = { title: 'قصة المياه', guest: 'مريم', jobTitle: 'مهندسة', location: 'غزة' };
const field = { key: 'title', label: 'العنوان', minLength: 1, maxLength: 20, required: true };

test('defaults respect source overrides and only suggest for the matching context', () => {
  const config = graphicDefaultsSchema.parse({
    version: 1, mappings: [{ key: 'title', source: 'location' }], news: false,
    storyType: 'PKG', segmentType: 'REPORT', programId: 'prg-12',
  });
  expect(suggestedGraphic(config, 'news')).toBe(false);
  expect(suggestedGraphic(config, 'story', 'PKG')).toBe(true);
  expect(suggestedGraphic(config, 'story', 'VO')).toBe(false);
  expect(suggestedGraphic(config, 'segment', 'REPORT', 'prg-12')).toBe(true);
  expect(suggestedGraphic(config, 'segment', 'INTRO', 'prg-12')).toBe(false);
  expect(suggestedGraphic(config, 'segment', 'REPORT', 'prg-13')).toBe(false);
  expect(sourceValue(field, { ...source, mappings: config.mappings })).toBe('غزة');
  expect(sourceValue(field, { ...source, mappings: [{ key: 'title', source: 'manual' }] })).toBeUndefined();
  expect(graphicDefaultsSchema.safeParse({ ...config, mappings: config.mappings.concat(config.mappings) }).success).toBe(false);
  expect(graphicDefaultsSchema.safeParse({ ...config, segmentType: undefined }).success).toBe(false);
});

test('revision mapping retains compatible values and omits removed, unknown or too long fields', () => {
  const previous = [{ key: 'title', text: 'عنوان يدوي' }, { key: 'removed', text: 'غير صالح' }];
  const next = [field, { ...field, key: 'guest' }, { ...field, key: 'job_title' },
    { ...field, key: 'location', maxLength: 2 }, { ...field, key: 'unmapped' }];
  expect(initialGraphicValues(next, source, previous)).toEqual([
    previous[0], { key: 'guest', text: source.guest }, { key: 'job_title', text: source.jobTitle },
  ]);
  expect(previous).toHaveLength(2);
});

test('local staff and production mappings set initial values only, never overwrite saved text', () => {
  const local = { reporter: 'مريم', episode: 'جولة', program: 'نافذة', bulletin: 'نشرة المساء',
    writer: 'علي', editor: 'سلمى', producer: 'زينب' };
  const mappings = Object.keys(local).map((source, i) => ({ source, key: 'line' + i }));
  const config = graphicDefaultsSchema.parse({ version: 0, news: false, mappings });
  const fields = mappings.map(({ key }) => ({ ...field, key }));
  const sources = { ...source, ...local, mappings: config.mappings };
  const saved = initialGraphicValues(fields, sources);
  expect(saved.map(row => row.text)).toEqual(Object.values(local));
  expect(initialGraphicValues(fields, { ...sources, reporter: 'فاطمة' }, saved)).toEqual(saved);
  expect(graphicFieldChoices(field, sources).map(option => option.key)).toEqual(expect.arrayContaining(Object.keys(local)));
  expect(graphicDefaultsSchema.safeParse({ ...config, mappings: [{ key: 'line0', source: 'email' }] }).success).toBe(false);
});

test('matches common automatic names but keeps explicit mappings specific to the selected source', () => {
  const story = { title: 'الخبر', bulletin: 'المساء' };
  const report = { title: 'تقرير', episode: 'التعليم', producer: 'هناء', reporter: 'فاطمة' };
  expect(sourceValue({ ...field, key: 'bulletin_title' }, story)).toBe(story.bulletin);
  expect(sourceValue({ ...field, key: 'programName' }, story)).toBe(story.bulletin);
  expect(sourceValue({ ...field, key: 'editor' }, report)).toBe(report.producer);
  expect(sourceValue({ ...field, key: 'episode-title' }, report)).toBe(report.episode);
  expect(sourceValue({ ...field, key: 'reporterName' }, report)).toBe(report.reporter);
  expect(sourceValue(field, { ...story, mappings: [{ key: 'title', source: 'program' }] })).toBeUndefined();
  expect(sourceValue(field, { ...report, mappings: [{ key: 'title', source: 'editor' }] })).toBeUndefined();
  expect(sourceValue(field, { ...story, mappings: [{ key: 'title', source: 'reporter' }] })).toBeUndefined();
  expect(sourceValue({ ...field, key: 'reporter', maxLength: 2 }, report)).toBeUndefined();
});
