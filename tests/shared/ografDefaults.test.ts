import { expect, test } from 'vitest';
import { initialGraphicValues, sourceValue } from '../../src/components/bulletins/ografInstanceDraft';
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
