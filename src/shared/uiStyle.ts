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
  midone: {
    label: 'واجهة Midone (الجديدة)',
    shortLabel: 'Midone',
    description: 'مساحة عمل منظمة ببطاقات متناسقة وجداول واضحة، بأزرق تحريري أو ألوان المؤسسة.',
  },
} as const;

export type UiStyle = keyof typeof UI_STYLES;
export type UiStylePreference = UiStyle | 'organization';
export const UI_STYLE_OPTIONS = Object.entries(UI_STYLES) as [UiStyle, (typeof UI_STYLES)[UiStyle]][];
export const DEFAULT_UI_STYLE: UiStyle = 'modern';

export const isUiStyle = (value: unknown): value is UiStyle => typeof value === 'string' && Object.hasOwn(UI_STYLES, value);
export const resolveUiStyle = (value: unknown): UiStyle => (isUiStyle(value) ? value : DEFAULT_UI_STYLE);

// Persist the old enum unchanged so an image-only rollback to 9.4 can still
// validate and save the entire settings record; newer clients resolve the extension.
export type LegacyUiStyle = Exclude<UiStyle, 'midone'>;
export type OrganizationUiStyleStorage = { uiStyle?: LegacyUiStyle; uiStyleExtension?: 'midone' | null };
export const isLegacyUiStyle = (value: unknown): value is LegacyUiStyle => value === 'modern' || value === 'classic';
export function resolveOrganizationUiStyle(settings: { uiStyle?: unknown; uiStyleExtension?: unknown }): UiStyle {
  // Accept the old preview representation on read only. Classic selected on an
  // older server takes precedence over an extension the older server preserves.
  if (settings.uiStyle === 'midone' || (settings.uiStyle !== 'classic' && settings.uiStyleExtension === 'midone')) return 'midone';
  return resolveUiStyle(settings.uiStyle);
}
export function organizationUiStylePatch(style: UiStyle): Required<OrganizationUiStyleStorage> {
  return { uiStyle: style === 'midone' ? 'modern' : style, uiStyleExtension: style === 'midone' ? 'midone' : null };
}

/** A device-only choice: retain the institutional palette for every other style and broadcast. */
export const MIDONE_PALETTES = {
  editorial: 'أزرق تحريري',
  organization: 'ألوان المؤسسة',
} as const;
export type MidonePalettePreference = keyof typeof MIDONE_PALETTES;
export const resolveMidonePalettePreference = (value: unknown): MidonePalettePreference => value === 'organization' ? 'organization' : 'editorial';