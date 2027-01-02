/** Server-authorized input, never use unvalidated browser scope as an access grant. */
export const sourceLabels = {
  usage: 'استخدام الوحدات',
  graphics: 'تشغيل العاجل والجرافيك',
  production: 'الإنتاج الإعلامي',
  workLog: 'الإنجازات',
  tasks: 'المهام والتكليفات',
  roster: 'الدوام',
};
export type ManagementSource = keyof typeof sourceLabels;
export interface OversightRule {
  id: string;
  version: number;
  observerDepartment: string;
  supervisor: string;
  stations: string[];
  departments: string[];
  sources: ManagementSource[];
  exportable: boolean;
  annotate: boolean;
  enabled: boolean;
}
export interface EffectiveOversight extends OversightRule {
  active: boolean;
  allows(stationId?: string, departmentId?: string): boolean;
}
export interface ManagementQuery {
  source: ManagementSource;
  from: string;
  to: string;
  zone: string;
  asOf: string;
  stations: string[];
  employeeStations: string[];
  department: string;
  employee: string;
  unit: string;
  aiEnabled?: boolean;
  oversight?: EffectiveOversight;
  affiliation?: (at: string, employee?: string, department?: string) => string | undefined;
  affiliationRevision?: string;
}
export interface ManagementMetric {
  id: string;
  label: string;
  value: number | null;
  unit?: string;
  note?: string;
}
export interface ManagementRow {
  id: string;
  at: string;
  cells: (string | number)[];
  metrics: string[];
  actor?: string;
  station?: string;
  department?: string;
  administrative?: string;
}
export interface ManagementDataset {
  metrics: ManagementMetric[];
  columns: string[];
  rows: ManagementRow[];
  notes: string[];
  partial?: boolean;
  exportable?: boolean;
}

export const managementPath = '/api/v1/reports/management';
export type Selection = Pick<
  ManagementQuery,
  'source' | 'stations' | 'employeeStations' | 'employee' | 'department' | 'unit' | 'from' | 'to'
>;
export const sectionNames = { metrics: 'المؤشرات', trend: 'الاتجاه اليومي', ranking: 'الترتيب', records: 'السجلات' };
export type Section = keyof typeof sectionNames;
export type Breakdown = 'actor' | 'station' | 'department' | 'administrative';
export interface ReportLayout {
  title: string;
  metrics: string[];
  sections: Section[];
  group: Breakdown;
  chart: 'bar' | 'line';
  compare: boolean;
}
export interface ManagementPreset extends ReportLayout {
  id: string;
  version: number;
  shared: boolean;
  source: ManagementSource;
}
export interface ReportOptions {
  stations: { id: string; name: string }[];
  departments: { id: string; name: string }[];
  employees: { id: string; name: string }[];
  units: Record<string, string>;
  sources: ManagementSource[];
  canExport: boolean;
  canAnnotate: boolean;
  canShare: boolean;
  restricted: boolean;
  templates: ManagementPreset[];
  today: string;
  zone: string;
}
export interface ManagementResult extends ManagementDataset {
  asOf: string;
  zone: string;
  fingerprint: string;
  total: number;
  matching: number;
  trends: { at: string; value: number }[];
  ranking: { label: string; value: number }[];
  previous?: ManagementMetric[];
  annotations: Record<string, string>;
}
export function managementAccess(can: (p: string) => boolean) {
  return can('reports.view_admin') || can('reports.export');
}
