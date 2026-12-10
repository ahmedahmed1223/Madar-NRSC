import { expect, it } from 'vitest';
import { aiAdminUsageCsv } from '../../src/server/aiAdminUsageCsv';
import { aiUsageDocument } from '../../src/services/documents/aiUsageDocument';
import { renderHtml } from '../../src/services/documents/renderHtml';
import type { AiAdminUsageReport } from '../../src/shared/aiAdminUsageReport';

it('uses the CSV measures in RTL print with exact Arabic digits, separated currencies and unknown denominators', () => {
  const report: AiAdminUsageReport = {
    coverage: 'recorded-attempts-only', from: '2026-12-08', until: '2026-12-10',
    scope: { stationName: '<img src=x>', departmentName: 'الإنتاج' }, reservations: 1,
    totals: {
      requests: 2, attempts: 3, outcomes: { success: 2, failure: 0, unknown: 1 },
      cost: { unknown: 1, byCurrency: [
        { currency: 'EUR', estimated: { amount: '0.000000000045', attempts: 1 }, actual: { amount: null, attempts: 0 } },
        { currency: 'USD', estimated: { amount: null, attempts: 0 }, actual: { amount: '123456789012345678.012345678901', attempts: 1 } },
      ] },
      tokens: {
        input: { sum: '9007199254740994', known: 2, unknown: 1 },
        output: { sum: '0', known: 1, unknown: 2 },
        total: { sum: null, known: 0, unknown: 3 },
      },
      latency: { measured: 2, unmeasured: 1, p50Ms: 12, p95Ms: 45 },
    },
    providers: [],
  };
  const doc = aiUsageDocument(report);
  const table = doc.blocks.find(block => block.t === 'table');
  if (!table || table.t !== 'table') throw new Error('Missing report table');
  expect(table.rows).toEqual(expect.arrayContaining([
    { cells: ['التكلفة الفعلية', 'USD', '١٢٣٤٥٦٧٨٩٠١٢٣٤٥٦٧٨٫٠١٢٣٤٥٦٧٨٩٠١', '١', ''] },
    { cells: ['التكلفة التقديرية', 'EUR', '٠٫٠٠٠٠٠٠٠٠٠٠٤٥', '١', ''] },
    { cells: ['التكلفة الفعلية', 'EUR', 'غير متاح', '٠', ''] },
    { cells: ['رموز الإدخال', '', '٩٠٠٧١٩٩٢٥٤٧٤٠٩٩٤', '٢', '١'] },
    { cells: ['رموز الإخراج', '', '٠', '١', '٢'] },
    { cells: ['إجمالي الرموز المبلّغ عنه', '', 'غير متاح', '٠', '٣'] },
    { cells: ['المئين ٩٥ لزمن الاستجابة (مللي ثانية)', '', '٤٥', '٢', '١'] },
  ]));
  const html = renderHtml(aiUsageDocument({
    ...report, privateProviderContent: 'private-provider-input-canary',
  } as AiAdminUsageReport));
  expect(html).toContain('<html lang="ar" dir="rtl">');
  expect(html).toContain('&lt;img src=x&gt;');
  expect(html).toContain('٨ ديسمبر ٢٠٢٦');
  expect(html).not.toMatch(/<img|private-provider-input-canary|requestId|attemptId/);
  const csv = aiAdminUsageCsv(report);
  expect(csv).toContain('"cost.actual","USD","123456789012345678.012345678901","1",""');
  expect(csv).toContain('"cost.estimated","EUR","0.000000000045","1",""');
  expect(csv).toContain('"tokens.input","","9007199254740994","2","1"');
  expect(csv).toContain('"tokens.total","","","0","3"');
});
