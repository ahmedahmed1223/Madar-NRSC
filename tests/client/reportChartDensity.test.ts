import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect, it} from 'vitest';
import {ReportBarChart} from '../../src/components/reports/ReportBarChart';

it('keeps active and print rows in a long chart, without hiding a short comparison', () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({ id: String(i), label: 'موقع '+i, value: i }));
  const render = (n: number) => renderToStaticMarkup(createElement(ReportBarChart, {
    title: 'تغطية المحطات', rows: rows.slice(0,n), selectedId:'8', onSelect: () => {},
  }));
  const html = render(9);
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain('موقع 8');
  expect(html.match(/hidden print:grid/g)).toHaveLength(2);
  expect(html.match(/<dt /g)).toHaveLength(9);
  expect(render(6)).not.toContain('aria-expanded');
});
