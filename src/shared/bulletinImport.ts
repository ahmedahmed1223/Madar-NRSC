export const bulletinImportFields = ['slug', 'format', 'editor', 'montage', 'mediaUrl', 'state', 'programme', 'region', 'headline', 'script', 'graphics'] as const;
export type BulletinImportField = typeof bulletinImportFields[number];
export type BulletinColumnMap = Partial<Record<BulletinImportField, string>>;
export type BulletinSheetRow = { row: number; cells: Record<string, string> };

/** Layout of the supplied daily newsroom workbook. Other desks can map any column. */
export const MIDDAY_BULLETIN_MAP: BulletinColumnMap = {
  slug: 'A', format: 'B', editor: 'C', montage: 'D', mediaUrl: 'E',
  state: 'F', programme: 'G', region: 'H', headline: 'I', script: 'J', graphics: 'K',
};

export interface BulletinImportRow {
  row: number;
  values: Partial<Record<BulletinImportField, string>>;
  issues: string[];
}

export function mapBulletinSheet(rows: readonly BulletinSheetRow[], columns: BulletinColumnMap, firstRow: number): BulletinImportRow[] {
  return rows.filter(row => row.row >= firstRow).flatMap(({ row, cells }) => {
    const values: BulletinImportRow['values'] = {};
    for (const field of bulletinImportFields) {
      const column = columns[field];
      const value = column && cells[column]?.trim();
      if (value) values[field] = value;
    }
    if (!Object.keys(values).length) return [];
    const issues: string[] = [];
    if (!values.slug && !values.headline) issues.push('عنوان الفقرة مطلوب');
    if (!values.format) issues.push('نوع الفقرة غير محدد');
    if (values.mediaUrl) {
      try {
        const url = new URL(values.mediaUrl);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
      } catch {
        issues.push('رابط المادة غير صالح');
      }
    }
    return [{ row, values, issues }];
  });
}

/** Require an unambiguous match. Preview can assign the actual account explicitly. */
export function resolveImportedColleague(name: string, eligible: readonly { id: string; fullName: string }[]): string | undefined {
  const key = (value: string) => value.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
  const wanted = key(name);
  if (!wanted) return undefined;
  const exact = eligible.filter(person => key(person.fullName) === wanted);
  if (exact.length === 1) return exact[0].id;
  if (exact.length > 1 || wanted.includes(' ')) return undefined;
  const firstName = eligible.filter(person => key(person.fullName).split(' ')[0] === wanted);
  return firstName.length === 1 ? firstName[0].id : undefined;
}
