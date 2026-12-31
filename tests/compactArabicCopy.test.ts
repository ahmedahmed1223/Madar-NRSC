import { Buffer } from 'node:buffer';
import { parseAst } from 'vite';
import { describe, expect, it } from 'vitest';
import { packArabicLiteral, staticArabicLabel, unpackArabicLiteral } from '../src/build/arabicLiterals';
import { compactArabicCopy } from '../src/build/compactArabicCopy';
import { HELP_ARTICLES } from '../src/content/help';
import { GUIDE_CHAPTERS } from '../src/content/userGuide';
import { RELEASES } from '../src/content/whatsNew';

function transform(code: string, id = '/repo/src/views/Example.tsx'): string | undefined {
  const hook = compactArabicCopy().transform;
  if (typeof hook !== 'function') throw new Error('Expected a transform hook');
  return Reflect.apply(hook, { parse: parseAst }, [code, id]);
}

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
