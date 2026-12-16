import { expect, it } from 'vitest';
import { asksForLiveWeb, declinesWebSearch } from '../../src/shared/aiWebIntent';

it.each(['لا تبحث في الإنترنت', 'أخبار اليوم بدون البحث', 'بدون نت', 'without the web',
  'شو آخر الأخبار؟ ما تبحث على النت', 'لا تستخدم أي بحث خارجي', 'أخبار اليوم من دون الرجوع للإنترنت',
  'latest news, do not browse the web', 'أخبار اليوم ولا تبحث خارجيا'])(
  'keeps optional tools off for %s', q => expect(declinesWebSearch(q)).toBe(true));

it.each(['أخبار اليوم', 'ما آخر أَخْبَار غزة؟', 'أعطني عناوين اليوم', 'ما هي آخر المستجدات؟',
  'أبرز أخبار المنطقة الآن', 'ابحث على الإنترنت عن موضوع معين', 'latest news', 'today’s headlines',
  'شو آخر أخبار غزة؟', 'شو في أخبار اليوم؟', 'ابحثلي عالنت عن أسعار القمح', 'أخبار الساعة'])(
  'requests fresh information for %s', q => expect(asksForLiveWeb(q)).toBe(true));

it.each(['راجع التقرير', 'لخص هذا الخبر', 'ما هي مهامي اليوم؟', 'شو الجديد في مشروعنا اليوم؟', 'لا تبحث في الإنترنت عن أخبار اليوم',
  'عناوين اليوم دون بحث', 'today’s tasks', 'latest news without search'])(
  'does not force a search for %s', q => expect(asksForLiveWeb(q)).toBe(false));
