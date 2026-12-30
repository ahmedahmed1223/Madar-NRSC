import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it } from 'vitest';
import { WorkCreatedAt } from '../../src/components/common/WorkCreatedAt';
import { configureDateFormat } from '../../src/shared/dateFormat';

const render = (createdAt?: string, inList = false) =>
  renderToStaticMarkup(createElement(WorkCreatedAt, { createdAt, inList }));

afterEach(() => configureDateFormat(undefined));

it('shows a labelled creation instant in the selected station timezone without changing the source timestamp', () => {
  configureDateFormat({ defaultTimezone: 'Asia/Riyadh', dateTime: { dateStyle: 'numeric', timeBasis: 'station' } });
  const stamp = '2026-12-29T22:12:00.000Z';
  const html = render(stamp).replaceAll('\u200f', '');
  expect(html).toContain('تاريخ الإنشاء');
  expect(html).toContain('dateTime="' + stamp + '"');
  expect(html).toContain('30/12/2026 · 01:12');
  configureDateFormat({ defaultTimezone: 'UTC', dateTime: { dateStyle: 'numeric', timeBasis: 'station', digits: 'arab' } });
  const peek = render(stamp, true).replaceAll('\u200f', '');
  expect(peek).toContain('تاريخ الإنشاء</dt><dd');
  expect(peek).toContain('٢٩/١٢/٢٠٢٦ · ٢٢:١٢');
});

it('does not infer a clock or invent a missing legacy creation timestamp', () => {
  configureDateFormat({ defaultTimezone: 'America/New_York', dateTime: { dateStyle: 'numeric', timeBasis: 'station' } });
  expect(render('2026-12-29').replaceAll('\u200f', '')).toContain('29/12/2026</bdi>');
  for (const timestamp of [undefined, '', 'invalid']) {
    expect(render(timestamp)).toContain('غير مسجّل');
    expect(render(timestamp)).not.toContain('<time');
  }
});
