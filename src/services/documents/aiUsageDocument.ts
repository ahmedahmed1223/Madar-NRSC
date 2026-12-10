import { aiAdminUsageMeasurements } from '../../shared/aiAdminUsageMeasurements';
import { AI_USAGE_PROVIDER_LABELS, aiUsageReportFileStem, type AiAdminUsageReport } from '../../shared/aiAdminUsageReport';
import type { DocSpec } from './model';

const digits = '٠١٢٣٤٥٦٧٨٩';
const arabicDigits = (value: string) => value.replace(/[0-9]/g, digit => digits[Number(digit)]);
const amount = (value: number | string | null) => value === null ? 'غير متاح' : arabicDigits(String(value)).replace('.', '٫');
const denominator = (value: number | undefined) => value === undefined ? '' : arabicDigits(String(value));
const reportDate = new Intl.DateTimeFormat('ar-001', {
  calendar: 'gregory', numberingSystem: 'arab', timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric',
});

export function aiUsageDocument(report: AiAdminUsageReport): DocSpec {
  return {
    title: 'تقرير استخدام المساعد',
    subtitle: 'المحاولات المسجّلة في الفترة بتوقيت UTC',
    fileName: aiUsageReportFileStem(report),
    blocks: [
      { t: 'meta', rows: [
        ['المحطة', report.scope.stationName], ['القسم', report.scope.departmentName],
        ['من (شامل)', reportDate.format(new Date(report.from))], ['حتى (غير شامل)', reportDate.format(new Date(report.until))],
      ] },
      ...aiAdminUsageMeasurements(report).flatMap(({ provider, measures }): DocSpec['blocks'] => {
        const label = provider === null ? 'الإجمالي' : AI_USAGE_PROVIDER_LABELS[provider] ?? 'مزوّد آخر';
        return [
          { t: 'heading', text: provider === null ? label : 'المزوّد · ' + label },
          {
            t: 'table', head: ['المؤشر · ' + label, 'العملة', 'القيمة', 'معروفة', 'مجهولة'],
            widths: [35, 9, 32, 12, 12],
            rows: measures.map(measure => ({ cells: [
              measure.label, measure.currency ?? '', amount(measure.value), denominator(measure.known), denominator(measure.unknown),
            ] })),
          },
        ];
      }),
    ],
  };
}
