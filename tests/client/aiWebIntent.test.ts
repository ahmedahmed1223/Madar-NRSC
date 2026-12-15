import { expect, it } from 'vitest';
import { asksForLiveWeb, declinesWebSearch } from '../../src/shared/aiWebIntent';

it.each(['لا تبحث في الإنترنت', 'أخبار اليوم بدون البحث', 'بدون نت', 'without the web'])(
  'keeps optional tools off for %s', q => expect(declinesWebSearch(q)).toBe(true));

it.each(['أخبار اليوم', 'ما آخر أَخْبَار غزة؟', 'أعطني عناوين اليوم', 'ما هي آخر المستجدات؟',
  'أبرز أخبار المنطقة الآن', 'ابحث على الإنترنت عن موضوع معين', 'latest news', 'today’s headlines'])(
  'requests fresh information for %s', q => expect(asksForLiveWeb(q)).toBe(true));

it.each(['راجع التقرير', 'لخص هذا الخبر', 'ما هي مهامي اليوم؟', 'لا تبحث في الإنترنت عن أخبار اليوم',
  'عناوين اليوم دون بحث', 'today’s tasks', 'latest news without search'])(
  'does not force a search for %s', q => expect(asksForLiveWeb(q)).toBe(false));
