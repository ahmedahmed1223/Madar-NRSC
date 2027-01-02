import { Buffer } from 'node:buffer';
import { parseAst } from 'vite';
import { describe, expect, it } from 'vitest';
import { packArabicLiteral, staticArabicLabel, unpackArabicLiteral } from '../src/build/arabicLiterals';
import { compactArabicCopy } from '../src/build/compactArabicCopy';
import { packClassList, staticClassList } from '../src/build/staticClassList';
import { HELP_ARTICLES } from '../src/content/help';
import { GUIDE_CHAPTERS } from '../src/content/userGuide';
import { RELEASES } from '../src/content/whatsNew';

function transform(code: string, id = '/repo/src/views/Example.tsx'): string | undefined {
  const hook = compactArabicCopy().transform;
  if (typeof hook !== 'function') throw new Error('Expected a transform hook');
  return Reflect.apply(hook, { parse: parseAst }, [code, id]);
}

describe('static utility classes', () => {
  const classes = 'flex items-center rounded-lg gap-2 bg-white text-slate-700 border border-slate-200';
  it('preserves exact spacing, repeated classes, modifiers, unknown words and punctuation', () => {
    for (const value of [classes, '  ~ ~0 0 a rtl:pl-2 طباعة\t\n 😀 flex  flex ', 'grid-cols-[1fr_2fr] top-0', '']) {
      const encoded = packClassList(value);
      expect(staticClassList(encoded)).toBe(value);
      expect(staticClassList(encoded)).toBe(value);
    }
    expect(packClassList(classes).length).toBeLessThan(classes.length);
  });

  it('packs local styling constants and the literal branches of className without touching computed inputs', () => {
    const code = 'const btn = "' + classes + '"; const props = {className: btn + (state === "active" ? " ' + classes +
      '" : dynamic), title:"' + classes + '"};';
    const output = transform(code)!;
    expect(output).toContain('__madarStaticClass("' + packClassList(classes) + '")');
    expect(output).toContain('__madarStaticClass("' + packClassList(' ' + classes) + '")');
    expect(output).toContain('state === "active"');
    expect(output).toContain(': dynamic');
    expect(output).toContain('title:"' + classes + '"');
    expect(() => parseAst(output)).not.toThrow();
    expect(transform(code, '/repo/src/components/layout/Sidebar.tsx')).toBeUndefined();
    const unrelated = 'const title = "' + classes + '"; const props = {className: dynamic, title};';
    expect(transform(unrelated)).toBeUndefined();
    const reused = 'const view = () => ({className: btn, children: {className: btn}}); const btn = "' + classes + '";';
    expect(transform(reused)?.match(/__madarStaticClass\(/g)).toHaveLength(1);
    expect(transform(reused + 'function different(){const btn="unrelated"; return btn}')).toBeUndefined();
  });

  it('only transforms static className values and keeps dynamic classes, other attributes and boot paths intact', () => {
    const source = `const props = {className: "${classes}", title: "${classes}"}; const b = {className: dynamic};`;
    const output = transform(source)!;
    expect(output).toContain(`title: "${classes}"`);
    expect(output).toContain('className: dynamic');
    expect(output).not.toContain('staticArabicLabel');
    expect(output).toContain(`__madarStaticClass("${packClassList(classes)}")`);
    expect(() => parseAst(output)).not.toThrow();
    expect(transform(`const a = {["className"]: "${classes}"};`)).toBeUndefined();
    expect(transform('const a = {className: `text-sm text-slate-700 ${value}`};')).toBeUndefined();
    for (const id of ['offlineAir/OfflineAirApp.tsx','components/auth/LoginView.tsx','services/http.ts']) {
      expect(transform(source, '/repo/src/' + id)).toBeUndefined();
    }
  });
});

describe('static Arabic copy in the production bundle', () => {
  it('round-trips Arabic marks, ASCII, escape prefixes, mixed direction and surrogate pairs', () => {
    const sample = '📰 ~A ~~b إسمٌ مُشكّلٌ ⬅ ٣٠‏/12‏/2026 RTL ‎~ | «الخبر»\n' +
      Array.from({length: 0x700}, (_, index) => String.fromCharCode(index)).join('');
    const compact = packArabicLiteral(sample);
    expect(unpackArabicLiteral(compact)).toBe(sample);
    expect(staticArabicLabel(compact)).toBe(sample);
    expect(staticArabicLabel(compact)).toBe(sample);
  });

  it('keeps all help, guide and release data lossless and smaller', () => {
    for (const section of [HELP_ARTICLES, GUIDE_CHAPTERS, RELEASES]) {
      const source = JSON.stringify(section);
      const compact = packArabicLiteral(source);
      expect(unpackArabicLiteral(compact)).toBe(source);
      expect(Buffer.byteLength(compact)).toBeLessThan(Buffer.byteLength(source));
    }
  });

  it('changes only literal values and never turns dynamic input or module paths into labels', () => {
    const source = [
      'import x from "./وحدة-التقارير.js";',
      'const row = { "اسم الموظف": user.name, title: "📰 التغطية الأولى", body: `النشرة ${text}` };',
      'const second = "عربي ~A English";',
      'const lazy = () => import("./تفاصيل إضافية.js");',
    ].join('\n');
    const result = transform(source)!;
    expect(() => parseAst(result)).not.toThrow();
    expect(result).toContain('from "./وحدة-التقارير.js"');
    expect(result).toContain('"اسم الموظف": user.name');
    expect(result).toContain('`النشرة ${text}`');
    expect(result).toContain('import("./تفاصيل إضافية.js")');
    const labels = [...result.matchAll(/__madarStaticLabel\(("[^"]+")\)/g)];
    expect(labels.map(match => staticArabicLabel(JSON.parse(match[1]))))
      .toEqual(['📰 التغطية الأولى', 'عربي ~A English']);
    expect(transform(source)).toBe(result);
    expect(transform(result)).toBeUndefined();
    for (const path of ['shared/taskTemplateLibrary.ts', 'shared/workflowTemplateLibrary.ts', 'shared/qualityReports.ts', 'services/documents/userUsageDocument.ts']) expect(transform(source, '/repo/src/' + path)).toBe(result);
    for (const path of ['shared/rbac.ts', 'server/news.ts', 'services/api.ts', 'components/onair/Control.tsx', 'components/auth/Login.tsx']) {
      expect(transform(source, '/repo/src/' + path)).toBeUndefined();
    }
  });
});
it('preserves only the current release title verbatim for release verification while packing older titles losslessly', () => {
  const source = 'export const RELEASES = [{version:"10.8.1",date:"2026-12-31",title:"عنوان الإصدار الحالي",sections:[{title:"قسم الإشراف الوظيفي"}]},{version:"10.8.0",title:"عنوان الإصدار السابق"}];';
  const result = transform(source, '/repo/src/content/whatsNew.ts')!;
  expect(result).toContain('"عنوان الإصدار الحالي"');
  expect(result).not.toContain('"قسم الإشراف الوظيفي"');
  expect(result).not.toContain('"عنوان الإصدار السابق"');
  const labels = [...result.matchAll(/__madarStaticLabel\(("[^"]+")\)/g)];
  expect(labels.map(match => staticArabicLabel(JSON.parse(match[1]))))
    .toEqual(['قسم الإشراف الوظيفي', 'عنوان الإصدار السابق']);
  expect(() => parseAst(result)).not.toThrow();
});
