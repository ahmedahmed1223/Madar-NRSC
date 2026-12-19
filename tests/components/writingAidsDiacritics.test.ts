import { describe, expect, it } from 'vitest';
import { hasArabicDiacritics, stripArabicDiacritics } from '../../src/components/editor/WritingAids';

describe('Arabic diacritics local helpers', () => {
  it('detects and strips harakat/tashkeel marks from plain Arabic text without altering letters or punctuation', () => {
    const vocalized = 'أَعْلَنَ الوَزِيرُ فِي بَيَانٍ رَسْمِيٍّ الْيَوْمَ — ١٥٪؜.';
    expect(hasArabicDiacritics(vocalized)).toBe(true);
    const stripped = stripArabicDiacritics(vocalized);
    expect(stripped).toBe('أعلن الوزير في بيان رسمي اليوم — ١٥٪؜.');
    expect(hasArabicDiacritics(stripped)).toBe(false);
  });

  it('strips superscript alef (dagger alef) while preserving hamzas, alef maqsura, and digits', () => {
    const sample = 'هٰذَا الرَّئِيسُ يُؤَكِّدُ عَلى مَدًى قَرِيبٍ 2026';
    expect(stripArabicDiacritics(sample)).toBe('هذا الرئيس يؤكد على مدى قريب 2026');
  });

  it('strips diacritics inside HTML text nodes without corrupting tags or attributes', () => {
    const html = '<p class="lead" data-title="بَيَانٌ">قَالَ <strong>المُتَحَدِّثُ</strong>: «مرحبا»</p>';
    expect(hasArabicDiacritics(html, true)).toBe(true);
    const stripped = stripArabicDiacritics(html, true);
    expect(stripped).toBe('<p class="lead" data-title="بَيَانٌ">قال <strong>المتحدث</strong>: «مرحبا»</p>');
    expect(hasArabicDiacritics(stripped, true)).toBe(false);
  });

  it('ignores diacritics inside HTML attributes when checking text content', () => {
    const htmlOnlyTagDiacritic = '<p data-note="مُشَكَّل">نص دون تشكيل</p>';
    expect(hasArabicDiacritics(htmlOnlyTagDiacritic, true)).toBe(false);
    expect(stripArabicDiacritics(htmlOnlyTagDiacritic, true)).toBe(htmlOnlyTagDiacritic);
  });
});
