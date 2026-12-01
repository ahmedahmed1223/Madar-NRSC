const SOURCE_TYPE_LABELS: Record<string, string> = {
  REPORTER: 'مراسل',
  NEWS_AGENCY: 'وكالة أنباء',
  OFFICIAL_STATEMENT: 'بيان رسمي',
  INTERVIEW: 'مقابلة',
  SOCIAL_MEDIA: 'منصات التواصل',
  SPECIAL_SOURCE: 'مصدر خاص',
  OTHER: 'أخرى',
};
export const sourceTypeLabel = (type?: string) => (type ? SOURCE_TYPE_LABELS[type] || type : '');
export const SOURCE_TYPE_SUGGESTIONS = ['وكالة أنباء عالمية', 'وكالة أنباء', 'مراسل خاص', 'بيان رسمي', 'مقابلة', 'منصات التواصل', 'مصدر خاص'];
export const RELIABILITY_OPTIONS = [
  { value: 5, label: '5 — عالية جداً' },
  { value: 4, label: '4 — عالية' },
  { value: 3, label: '3 — متوسطة' },
  { value: 2, label: '2 — ضعيفة' },
  { value: 1, label: '1 — ضعيفة جداً' },
];
export const sameName = (a: string, b: string) => a.trim().replace(/\s+/g, ' ').toLowerCase() === b.trim().replace(/\s+/g, ' ').toLowerCase();

