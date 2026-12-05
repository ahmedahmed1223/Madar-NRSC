import { customFieldsValueError, taskCustomFieldsError, type TaskCustomFieldDef, type TaskCustomFieldValue } from './taskCustomization';

export type StoryFieldDefinition = Pick<TaskCustomFieldDef, 'id' | 'label' | 'kind' | 'options'> & { archived?: boolean; requiredForReview?: boolean };
export type StoryFieldCatalog = Record<string, StoryFieldDefinition[]>;
export type StoryFieldValues = Record<string, Record<string, TaskCustomFieldValue>>;

const dictionary = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const fieldKeys = new Set(['id', 'label', 'kind', 'options', 'archived', 'requiredForReview']);

export function bulletinFieldDefinitionsError(catalog: StoryFieldCatalog | undefined, previous: StoryFieldCatalog | undefined, typeIds: string[]): string | null {
  if (catalog !== undefined && !dictionary(catalog)) return 'إعدادات حقول القصص غير صالحة';
  for (const [type, fields] of Object.entries(catalog ?? {})) {
    if (!typeIds.includes(type) || !Array.isArray(fields)) return 'نوع القصة المرتبط بالحقول المخصصة غير صالح';
    const invalid = taskCustomFieldsError(fields);
    if (invalid) return invalid;
    if (fields.some(field => !/^bsf-[a-zA-Z0-9_-]+$/.test(field.id) || Object.keys(field).some(key => !fieldKeys.has(key)) ||
      [field.archived, field.requiredForReview].some(value => value !== undefined && typeof value !== 'boolean'))) return 'خصائص حقل القصة غير صالحة';
  }
  for (const [type, fields] of Object.entries(previous ?? {})) {
    for (const old of fields) {
      const field = catalog?.[type]?.find(candidate => candidate.id === old.id);
      if (!field || field.kind !== old.kind || old.options?.some(option => !field.options?.includes(option))) {
        return 'للحفاظ على بيانات القصص السابقة، يمكنك أرشفة الحقل أو إضافة خيارات إليه';
      }
    }
  }
  return null;
}

export function bulletinFieldValuesError(values: unknown, catalog: StoryFieldCatalog = {}, reviewType?: string): string | null {
  if (values !== undefined && !dictionary(values)) return 'قيم حقول القصة غير صالحة';
  const groups = (values ?? {}) as StoryFieldValues;
  for (const [type, group] of Object.entries(groups)) {
    if (!Object.hasOwn(catalog, type) || !dictionary(group)) return 'نوع القصة المرتبط بقيم الحقول غير صالح';
    const fields = catalog[type];
    for (const [id, value] of Object.entries(group)) {
      const field = fields.find(item => item.id === id);
      if (!field) return 'أحد الحقول لا ينتمي إلى نوع القصة المحدد';
      if (value === null || (Array.isArray(value) && field.kind !== 'multiSelect')) return `قيمة الحقل «${field.label}» غير صالحة`;
    }
    const invalid = customFieldsValueError(fields, group, 'update');
    if (invalid) return invalid;
  }
  if (!reviewType) return null;
  for (const field of catalog[reviewType] ?? []) {
    if (!field.archived && field.requiredForReview &&
      customFieldsValueError([{ ...field, requiredOnComplete: true }], groups[reviewType], 'complete')) {
      return `الحقل «${field.label}» مطلوب لإرسال القصة للمراجعة أو اعتمادها`;
    }
  }
  return null;
}
