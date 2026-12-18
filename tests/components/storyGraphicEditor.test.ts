import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { StoryGraphicEditor } from '../../src/components/bulletins/StoryGraphicEditor';
import { graphicForKind, switchGraphicTemplate, type GraphicKindDefinition, type StoryGraphic } from '../../src/shared/bulletins';

const template: GraphicKindDefinition = { id: 'STRAP', name: 'شارة اسم', base: 'STRAP', fields: ['الاسم', 'الصفة'] };
it('keeps the name attached to its field after reordering and preserves additional text', () => {
  const before = graphicForKind({...template, fields:['الصفة','الاسم','المكان']},['مراسل','زيد','غزة']);
  expect(switchGraphicTemplate(template,before).lines).toEqual(['زيد','مراسل\nغزة']);
  expect(before.lines).toEqual(['مراسل','زيد','غزة']);
});
const render = (graphic: StoryGraphic, canEdit = true) => renderToStaticMarkup(createElement(StoryGraphicEditor, {
  graphic, index: 1, kinds: [template], canEdit, onChange() {}, onRemove() {},
}));

it('renders all positional fields including blank slots with their stored labels', () => {
  const html = render(graphicForKind(template, ['', 'مراسل']));
  expect(html).toContain('الشارة 2');
  expect(html).toMatch(/الاسم<textarea[^>]*><\/textarea>.*الصفة<textarea[^>]*>مراسل<\/textarea>/);
  expect(html).not.toContain('استخدام حقول القالب الحالية');
});

it('keeps legacy lines freeform until the operator opts into the new fields', () => {
  const html = render({ kind: 'STRAP', lines: ['سلمى', 'مراسلة'] });
  expect(html).toContain('نص الشارة 2');
  expect(html).toContain('سلمى\nمراسلة');
  expect(html).toContain('استخدام حقول القالب الحالية');
});

it('keeps historic labels without offering edits to read-only users', () => {
  const html = render({ kind: 'STRAP', lines: ['غزة'], fields: ['المدينة'] }, false);
  expect(html).toContain('المدينة');
  expect(html).toMatch(/<textarea[^>]*readonly/i);
  expect(html).not.toContain('<button');
});

it('renders native date, time and link inputs, a longer textarea and an Arabic-friendly decimal control', () => {
  const html = render(graphicForKind({
    ...template, fields: ['التاريخ', 'الوقت', 'الرابط', 'التفاصيل', 'العدد'],
    fieldTypes: ['date', 'time', 'url', 'long', 'number'],
  }, ['2026-12-02', '17:40', 'https://example.org', 'تفاصيل القصة', '١٢٫٥']));
  for (const type of ['date', 'time', 'url']) expect(html).toContain(`type="${type}"`);
  expect(html).toMatch(/<textarea[^>]*rows="5"[^>]*>تفاصيل القصة/);
  expect(html).toMatch(/<input[^>]*inputmode="decimal"[^>]*value="١٢٫٥"/i);
  expect(html).not.toContain('aria-invalid="true"');
});

it('offers migration when only the type changed and keeps incompatible transferred text visible', () => {
  const current = { ...template, fieldTypes: ['date', 'number'] } satisfies GraphicKindDefinition;
  const html = render(switchGraphicTemplate(current, graphicForKind(template, ['الأحد القادم', 'عشرة'])));
  expect(html).toContain('استخدام حقول القالب الحالية');
  expect(html).toContain('value="الأحد القادم"');
  expect(html).not.toContain('type="date"');
  expect(html.match(/aria-invalid="true"/g)).toHaveLength(2);
  expect(html.match(/aria-describedby=/g)).toHaveLength(2);
});

it('renders a live lower-third preview when lines contain text and shows a soft warning for overly long broadcast lines without aria-invalid', () => {
  const longName = 'د. عبد الله بن خالد المنصور الشمري — محلل الشؤون الدولية والاستراتيجية';
  const html = render(graphicForKind(template, [longName, 'باحث أول']));
  expect(html).toContain('aria-label="معاينة الشارة 2"');
  expect(html).toContain(longName);
  expect(html).toContain('سطر طويل على الشاشة');
  expect(html).not.toContain('aria-invalid="true"');
});

it('renders reorder and duplicate controls only when canEdit is true and handlers are provided', () => {
  const editableHtml = renderToStaticMarkup(createElement(StoryGraphicEditor, {
    graphic: graphicForKind(template, ['أحمد', 'مراسل']),
    index: 0,
    kinds: [template],
    canEdit: true,
    canMoveUp: false,
    canMoveDown: true,
    canDuplicate: true,
    onChange() {},
    onRemove() {},
    onMoveUp() {},
    onMoveDown() {},
    onDuplicate() {},
  }));
  expect(editableHtml).toContain('aria-label="نقل الشارة 1 للأعلى"');
  expect(editableHtml).toContain('aria-label="نقل الشارة 1 للأسفل"');
  expect(editableHtml).toContain('aria-label="تكرار الشارة 1"');

  const readOnlyHtml = renderToStaticMarkup(createElement(StoryGraphicEditor, {
    graphic: graphicForKind(template, ['أحمد', 'مراسل']),
    index: 0,
    kinds: [template],
    canEdit: false,
    canMoveUp: false,
    canMoveDown: true,
    canDuplicate: true,
    onChange() {},
    onRemove() {},
    onMoveUp() {},
    onMoveDown() {},
    onDuplicate() {},
  }));
  expect(readOnlyHtml).not.toContain('<button');
  expect(readOnlyHtml).toContain('aria-label="معاينة الشارة 1"');
});

