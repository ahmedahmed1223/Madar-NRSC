import type { Plugin } from 'vite';
import { packArabicLiteral, unpackArabicLiteral } from './arabicLiterals.ts';

const binding = '__madarStaticLabel';
const arabic = /[\u0621-\u064a]/;
// Login and offline air controls start independently. Release verification
// also reads the sidebar version and release titles directly from the JS.
const shell = /\/src\/components\/(auth\/|onair\/|layout\/Sidebar\.|rundown\/PronunciationPanel\.|media\/useFieldUploadSession\.|common\/(DialogHost|DialogText|ErrorBoundary|ThemeToggle|StationClock)\.)/;
const syntax = new Set([
  'ExpressionStatement', 'ImportExpression', 'ImportDeclaration', 'ImportSpecifier',
  'ExportNamedDeclaration', 'ExportAllDeclaration', 'ExportSpecifier',
]);

/** Compact static Arabic display copy after TSX compilation, before hashing.
 * Keep dynamic data, template literals, module syntax and property names intact.
 * Never interpret a string as code. The application still ships ordinary ESM.
 */
export function compactArabicCopy(): Plugin {
  return {
    name: 'madar-static-arabic-copy',
    apply: 'build',
    enforce: 'post',
    transform(code, id) {
      if (!/\/src\/(content|components|views)\/.*\.tsx?$/.test(id) ||
          shell.test(id) || code.includes(binding) || !arabic.test(code)) return;
      const releaseNotes = id.endsWith('/src/content/whatsNew.ts');
      const edits: { start: number; end: number; replacement: string }[] = [];
      function visit(value: unknown, parent = '') {
        if (!value || typeof value !== 'object') return;
        if (Array.isArray(value)) {
          for (const child of value) visit(child, parent);
          return;
        }
        if (!('type' in value) || typeof value.type !== 'string') return;
        if (releaseNotes && value.type === 'Property' && 'key' in value) {
          const key = value.key;
          if (key && typeof key === 'object' &&
              (('name' in key && key.name === 'title') || ('value' in key && key.value === 'title'))) return;
        }
        if (value.type === 'Literal') {
          if (syntax.has(parent) || !('value' in value) || typeof value.value !== 'string' ||
              value.value.length < 6 || !arabic.test(value.value)) return;
          const packed = packArabicLiteral(value.value);
          if (unpackArabicLiteral(packed) !== value.value) throw new Error('Arabic label round-trip failed');
          if (!('start' in value) || typeof value.start !== 'number' ||
              !('end' in value) || typeof value.end !== 'number') throw new Error('Missing Arabic text range');
          const { start, end } = value;
          edits.push({start, end, replacement: `/* @__PURE__ */ ${binding}(${JSON.stringify(packed)})`});
          return;
        }
        for (const [key, child] of Object.entries(value)) if (key !== 'key') visit(child, value.type);
      }
      visit(this.parse(code));
      if (!edits.length) return;
      const parts = [`import {staticArabicLabel as ${binding}} from '/src/build/arabicLiterals.ts';\n`];
      let offset = 0;
      for (const { start, end, replacement } of edits.sort((a, b) => a.start - b.start)) {
        if (start < offset) throw new Error('Overlapping Arabic text literals');
        parts.push(code.slice(offset, start), replacement);
        offset = end;
      }
      return parts.join('') + code.slice(offset);
    },
  };
}
