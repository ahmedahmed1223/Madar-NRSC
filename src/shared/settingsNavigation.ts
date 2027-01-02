/** Stable addresses for settings panels; shared by the route codec and settings navigation. */
export const SETTINGS_SECTIONS = [
  'cg', 'ograf', 'modules', 'station', 'stations', 'structure', 'departments',
  'workLog', 'monitor', 'editorial', 'bulletins', 'programme-types', 'project-types', 'production',
  'airDisplay', 'preferences', 'system', 'ai', 'storage', 'datetime', 'categories',
  'sources', 'data',
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
export const isSettingsSection = (value: unknown): value is SettingsSection =>
  SETTINGS_SECTIONS.some(section => section === value);
