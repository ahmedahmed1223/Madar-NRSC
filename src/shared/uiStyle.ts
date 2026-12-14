export const UI_STYLES = {
  modern: {
    label: 'الواجهة الحديثة',
    shortLabel: 'الحديثة',
    description: 'التصميم الموحّد الجديد بإضاءة أنقى وتبويبات مدمجة وتنظيم مجموعات «عملي».',
  },
  classic: {
    label: 'الواجهة الكلاسيكية (الأصلية)',
    shortLabel: 'الكلاسيكية',
    description: 'الواجهة الأصلية العادية بالورق الدافئ والزوايا المحددة والقائمة المسطّحة.',
  },
} as const;

export type UiStyle = keyof typeof UI_STYLES;
export type UiStylePreference = UiStyle | 'organization';
export const DEFAULT_UI_STYLE: UiStyle = 'modern';

export const isUiStyle = (value: unknown): value is UiStyle => typeof value === 'string' && Object.hasOwn(UI_STYLES, value);
export const resolveUiStyle = (value: unknown): UiStyle => (isUiStyle(value) ? value : DEFAULT_UI_STYLE);
