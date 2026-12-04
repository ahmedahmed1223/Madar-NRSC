export const PRODUCTION_DUTIES = {
  write: 'كتابة النص',
  edit: 'تحرير النص',
  review: 'مراجعة المادة',
  media: 'تجهيز الوسائط',
  timing: 'ترتيب الفقرات والتوقيت',
  coordinate: 'تنسيق الإنتاج',
} as const;

export type ProductionDuty = keyof typeof PRODUCTION_DUTIES;

export function isProductionDuty(value: unknown): value is ProductionDuty {
  return typeof value === 'string' && Object.hasOwn(PRODUCTION_DUTIES, value);
}
