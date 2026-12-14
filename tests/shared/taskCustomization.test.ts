import { describe, expect, it } from 'vitest';
import {
  customCardKindsError,
  customCardKindsOf,
  customFieldsValueError,
  DEFAULT_TASK_CATEGORIES,
  DEFAULT_TASK_TEMPLATES,
  MAX_TASK_CUSTOM_FIELDS,
  MAX_TASK_TEMPLATES,
  taskCategoriesError,
  taskCategoriesOf,
  taskChecklistError,
  taskCustomFieldsError,
  taskCustomFieldsOf,
  taskTemplatesError,
  taskTemplatesOf,
  type TaskCustomFieldDef,
} from '../../src/shared/taskCustomization';
import { INITIAL_SETTINGS, settingsError } from '../../src/shared/settings';
import { cardError, cardKindName, type ProductionCard } from '../../src/shared/productionCards';

describe('taskCustomization defaults and helpers', () => {
  it('returns balanced defaults when settings omit customization fields', () => {
    expect(taskCategoriesOf(undefined)).toEqual(DEFAULT_TASK_CATEGORIES);
    expect(taskCategoriesOf({})).toEqual(DEFAULT_TASK_CATEGORIES);
    expect(taskTemplatesOf(undefined)).toEqual(DEFAULT_TASK_TEMPLATES);
    expect(taskTemplatesOf({ taskTemplates: [] })).toEqual([]);
    expect(taskCustomFieldsOf(undefined)).toEqual([]);
    expect(customCardKindsOf(undefined)).toEqual([]);
  });

  it('validates task categories strictly', () => {
    expect(taskCategoriesError(undefined)).toBeNull();
    expect(taskCategoriesError(DEFAULT_TASK_CATEGORIES)).toBeNull();
    expect(taskCategoriesError([])).toBeTruthy();
    expect(taskCategoriesError([{ id: 'bad id!', name: 'اختبار', color: 'blue', weight: 2 }])).toBeTruthy();
    expect(taskCategoriesError([{ id: 'cat-1', name: 'اختبار', color: 'pink', weight: 2 }])).toBeTruthy();
    expect(taskCategoriesError([{ id: 'cat-1', name: 'اختبار', color: 'blue', weight: 11 }])).toBeTruthy();
    expect(taskCategoriesError([
      { id: 'cat-1', name: 'قسم أ', color: 'blue', weight: 2 },
      { id: 'cat-2', name: 'قسم أ', color: 'emerald', weight: 3 },
    ])).toBeTruthy();
    expect(taskCategoriesError([
      { id: 'cat-1', name: 'قسم أ', color: 'blue', weight: 2, departmentId: 'newsroom', archived: true },
    ])).toBeNull();
  });

  it('validates task templates strictly', () => {
    expect(taskTemplatesError(undefined)).toBeNull();
    expect(taskTemplatesError(DEFAULT_TASK_TEMPLATES)).toBeNull();
    expect(taskTemplatesError([])).toBeNull();
    expect(taskTemplatesError([{ id: 't1', name: '', title: 'عنوان' }])).toBeTruthy();
    expect(taskTemplatesError([{ id: 't1', name: 'قالب', title: 'عنوان', dueHours: 0 }])).toBeTruthy();
    expect(taskTemplatesError([{ id: 't1', name: 'قالب', title: 'عنوان', checklist: [''] }])).toBeTruthy();
    const tooMany = Array.from({ length: MAX_TASK_TEMPLATES + 1 }, (_, i) => ({
      id: `tpl-${i}`,
      name: `قالب ${i}`,
      title: `عنوان ${i}`,
    }));
    expect(taskTemplatesError(tooMany)).toBeTruthy();
  });

  it('ships editable recurring templates for operational work and validates the recurrence', () => {
    const expected = [
      ['tpl-broadcast-monitoring', 'DAILY'],
      ['tpl-equipment-maintenance', 'WEEKLY'],
      ['tpl-archive-restore-check', 'MONTHLY'],
    ];
    for (const [id, recurrenceFrequency] of expected) {
      expect(DEFAULT_TASK_TEMPLATES.find(template => template.id === id))
        .toMatchObject({ recurrenceFrequency, categoryId: 'technical', checklist: expect.any(Array) });
    }
    expect(taskTemplatesError([{ id: 't1', name: 'قالب', title: 'عنوان', recurrenceFrequency: 'YEARLY' }]))
      .toContain('تكرار');
  });

  it('validates configurable dates, local times, long text and multi-selection on completion', () => {
    const fields = [
      { id: 'day', label: 'اليوم', kind: 'date' },
      { id: 'shift', label: 'الوردية', kind: 'time' },
      { id: 'delivery', label: 'التسليم', kind: 'dateTime' },
      { id: 'notes', label: 'ملاحظات', kind: 'longText' },
      { id: 'formats', label: 'الصيغ', kind: 'multiSelect', options: ['صوت', 'صورة'], requiredOnComplete: true },
    ] as const;
    const definitions = fields.map(field => ({ ...field, ...('options' in field && { options: [...field.options] }) }));
    const values = { day: '2026-11-30', shift: '23:05', delivery: '2026-12-01T02:30', notes: 'أ'.repeat(4000), formats: ['صوت', 'صورة'] };
    expect(taskCustomFieldsError(definitions)).toBeNull();
    expect(customFieldsValueError(definitions, values, 'complete')).toBeNull();
    expect(customFieldsValueError(definitions, { ...values, day: '2026-02-30' }, 'complete')).toContain('صالح');
    expect(customFieldsValueError(definitions, { ...values, formats: [] }, 'complete')).toContain('مطلوب');
    expect(customFieldsValueError(definitions, { ...values, formats: ['فيديو'] }, 'complete')).toContain('الخيارات');
  });

  it('validates custom field definitions and enforces max limit', () => {
    const validDefs: TaskCustomFieldDef[] = [
      { id: 'location', label: 'الموقع', kind: 'text', requiredOnCreate: true },
      { id: 'budget', label: 'التكلفة التقديرية', kind: 'number', requiredOnComplete: true },
      { id: 'clip_url', label: 'رابط المادة', kind: 'url', categoryIds: ['field', 'montage_graphics'] },
      { id: 'channel', label: 'المنصة', kind: 'select', options: ['التلفزيون', 'الرقمي'] },
      { id: 'approved', label: 'تأكيد الجودة', kind: 'checkbox', requiredOnComplete: true },
    ];
    expect(taskCustomFieldsError(validDefs)).toBeNull();
    expect(taskCustomFieldsError([{ id: 'sel', label: 'قائمة', kind: 'select', options: [] }])).toBeTruthy();
    expect(taskCustomFieldsError([{ id: 'bad', label: 'خطأ', kind: 'unknown' }])).toBeTruthy();
    const tooMany = Array.from({ length: MAX_TASK_CUSTOM_FIELDS + 1 }, (_, i) => ({
      id: `f-${i}`,
      label: `حقل ${i}`,
      kind: 'text' as const,
    }));
    expect(taskCustomFieldsError(tooMany)).toBeTruthy();
  });

  it('validates custom field values per phase and category', () => {
    const defs: TaskCustomFieldDef[] = [
      { id: 'location', label: 'الموقع', kind: 'text', requiredOnCreate: true },
      { id: 'clip_url', label: 'رابط المادة', kind: 'url', requiredOnComplete: true, categoryIds: ['field'] },
      { id: 'channel', label: 'المنصة', kind: 'select', options: ['التلفزيون', 'الرقمي'] },
      { id: 'checked', label: 'مراجعة نهائية', kind: 'checkbox', requiredOnComplete: true },
    ];

    expect(customFieldsValueError(defs, {}, 'create', 'field')).toContain('الموقع');
    expect(customFieldsValueError(defs, { location: 'القاهرة' }, 'create', 'field')).toBeNull();
    expect(customFieldsValueError(defs, { location: 'القاهرة', clip_url: 'not-a-url' }, 'create', 'field')).toContain('http');
    expect(customFieldsValueError(defs, { location: 'القاهرة', channel: 'غير موجود' }, 'create', 'field')).toContain('الخيارات');

    // On complete: field category requires clip_url and checked; general category only requires checked
    expect(customFieldsValueError(defs, { location: 'القاهرة', checked: true }, 'complete', 'field')).toContain('رابط المادة');
    expect(customFieldsValueError(defs, { location: 'القاهرة', checked: true }, 'complete', 'general')).toBeNull();
    expect(customFieldsValueError(defs, { location: 'القاهرة', clip_url: 'https://example.com/v.mp4', checked: false }, 'complete', 'field')).toContain('مراجعة نهائية');
    expect(customFieldsValueError(defs, { location: 'القاهرة', clip_url: 'https://example.com/v.mp4', checked: true }, 'complete', 'field')).toBeNull();
  });

  it('validates checklist items and custom card kinds and integrates with settingsError & cardError', () => {
    expect(taskChecklistError([{ id: 'c1', text: 'خطوة 1', done: false }])).toBeNull();
    expect(taskChecklistError([{ id: 'c1', text: '', done: false }])).toBeTruthy();
    expect(taskChecklistError([{ id: 'c1', text: 'خطوة', done: 'yes' }])).toBeTruthy();

    expect(customCardKindsError([{ id: 'NEWS', name: 'مكرر' }])).toBeTruthy();
    expect(customCardKindsError([{ id: 'ALL', name: 'محجوز' }])).toBeTruthy();
    expect(customCardKindsError([{ id: 'extra', name: ' خبر ' }])).toBeTruthy();
    expect(customCardKindsError([{ id: 'extra', name: 'محلي', archived: 'no' }])).toBeTruthy();
    const customKinds = [{ id: 'PODCAST', name: 'بودكاست', track: 'programmes' as const }];
    expect(customCardKindsError(customKinds)).toBeNull();
    expect(cardKindName('PODCAST', customKinds)).toBe('بودكاست');

    const card: ProductionCard = {
      id: 'card-1',
      title: 'حلقة بودكاست',
      kind: 'PODCAST',
      priority: 'NORMAL',
      status: 'OPEN',
      steps: [],
    };
    expect(cardError(card)).toBeTruthy();
    expect(cardError(card, customKinds)).toBeNull();

    expect(settingsError({
      ...INITIAL_SETTINGS,
      taskCategories: DEFAULT_TASK_CATEGORIES,
      taskTemplates: DEFAULT_TASK_TEMPLATES,
      taskCustomFields: [{ id: 'ref', label: 'مرجع', kind: 'text' }],
      cardKinds: customKinds,
    })).toBeNull();
    expect(settingsError({
      ...INITIAL_SETTINGS,
      taskCategories: [],
    })).toBeTruthy();
  });
});
