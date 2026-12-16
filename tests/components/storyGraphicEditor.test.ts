import { createElement } from 'react';
import { switchGraphicTemplate } from '../../src/shared/bulletins';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { StoryGraphicEditor } from '../../src/components/bulletins/StoryGraphicEditor';
import { graphicForKind, type GraphicKindDefinition, type StoryGraphic } from '../../src/shared/bulletins';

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
