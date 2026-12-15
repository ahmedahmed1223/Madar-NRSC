import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it } from 'vitest';
import { CardLogText, cardStateLabel, scriptApprovalLabel } from '../../src/components/cards/CardReview';
import { configureDateFormat } from '../../src/shared/dateFormat';
import type { CardLogEntry } from '../../src/shared/productionCards';

afterEach(() => configureDateFormat(undefined));

const deadline = '2026-12-31T22:42:45.968Z';
const reason = 'أُعيدت «المونتاج» للعمل — مدّد الشارة\nوأبقِ التحذير';
const entry: CardLogEntry = Object.freeze({
  id: 'return', kind: 'STEP', fromStatus: 'IN_REVIEW', toStatus: 'IN_PROGRESS',
  text: reason + ' · الموعد الجديد ' + deadline,
});
const render = (patch: Partial<CardLogEntry> = {}, zone?: string) =>
  renderToStaticMarkup(createElement(CardLogText, { entry: { ...entry, ...patch }, zone }));

it('shows the historical return instant in station time across midnight and preserves the audit text', () => {
  configureDateFormat({ dateTime: { timeBasis: 'device' } });
  const html = render({}, 'Asia/Riyadh');
  expect(html).toContain(reason);
  expect(html).toContain('dateTime="' + deadline + '"');
  expect(html).toContain('بتوقيت المحطة');
  expect(html).toContain('1 يناير 2027');
  expect(html).toContain('01:42');
  expect(html.replace(/<[^>]+>/g, '')).not.toContain(deadline);
  expect(entry.text).toBe(reason + ' · الموعد الجديد ' + deadline);
});

it('keeps a past delivery deadline distinct from a later return and honors station digits', () => {
  configureDateFormat({ dateTime: { digits: 'arab' } });
  const html = render({ fromStatus: 'DONE', text: reason + ' · الموعد الجديد 2026-12-31T23:15:00+02:00' }, 'UTC');
  expect(html).toContain('٢١:١٥');
  expect(html).toContain('٢٠٢٦');
});

it('does not reinterpret operator notes, unrelated step events, or malformed deadlines', () => {
  expect(render({ kind: 'NOTE' })).toContain(entry.text);
  expect(render({ toStatus: 'DONE' })).toContain(entry.text);
  expect(render({ text: reason + ' · الموعد الجديد 2026-13-31T00:00:00Z' })).toContain('2026-13-31T00:00:00Z');
  expect(render({ text: entry.text + ' للتوضيح' })).toContain(entry.text + ' للتوضيح');
  expect(render()).toContain('بتوقيت الجهاز');
});

it('separates completed tasks from saved script approval', () => {
  expect(cardStateLabel('READY')).toBe('المهام مكتملة');
  expect(scriptApprovalLabel({ script: 'نص' })).toBe('النص غير معتمد');
  expect(scriptApprovalLabel({ script: 'نص', scriptApproved: true })).toBe('النص معتمد');
  expect(scriptApprovalLabel({ script: '  ' })).toBe('');
});
