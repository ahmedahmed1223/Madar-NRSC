import type { Plugin } from 'vite';
import { packArabicLiteral, unpackArabicLiteral } from './arabicLiterals.ts';
import { packClassList, staticClassList } from './staticClassList.ts';

const binding = '__madarStaticLabel';
const classBinding = '__madarStaticClass';
const arabic = /[\u0621-\u064a]/;
// Login and offline air controls start independently. Release verification
// also reads the sidebar version and release titles directly from the JS.
const shell = /\/src\/components\/(auth\/|onair\/|layout\/Sidebar\.|rundown\/PronunciationPanel\.|media\/useFieldUploadSession\.|common\/(DialogHost|DialogText|ErrorBoundary|ThemeToggle|StationClock)\.)/;
// Pure display copy outside the component and content trees. Never extend to general RBAC or data paths.
const labelSource = /\/src\/(shared\/(taskTemplateLibrary|workflowTemplateLibrary|qualityReports)|services\/documents\/userUsageDocument)\.ts$/;
const syntax = new Set([
  'ExpressionStatement', 'ImportExpression', 'ImportDeclaration', 'ImportSpecifier',
  'ExportNamedDeclaration', 'ExportAllDeclaration', 'ExportSpecifier',
]);

/** Compact static Arabic display copy and utility classes after TSX compilation, before hashing.
 * Keep dynamic data, template literals, module syntax and property names intact.
 * Never interpret a string as code. The application still ships ordinary ESM.
 */
export function compactArabicCopy(): Plugin {
  return {
    name: 'madar-static-arabic-copy',
    apply: 'build',
    enforce: 'post',
    transform(code, id) {
      const classes = /\/src\/(components|views)\/.*\.tsx$/.test(id) && code.includes('className');
      if ((!/\/src\/(content|components|views)\/.*\.tsx?$/.test(id) && !labelSource.test(id)) ||
          shell.test(id) || code.includes(binding) || code.includes(classBinding) || (!classes && !arabic.test(code))) return;
      const releaseNotes = id.endsWith('/src/content/whatsNew.ts');
      const ast = this.parse(code);
      // The release check reads only the first release title verbatim.
      // Preserve it by identifying its property, not by relying on traversal order.
      let currentTitle: object | undefined;
      if (releaseNotes) {
        for (const statement of ast.body) {
          const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
          if (declaration?.type !== 'VariableDeclaration') continue;
          const release = declaration.declarations.find(entry => entry.id.type === 'Identifier' && entry.id.name === 'RELEASES');
          if (release?.init?.type !== 'ArrayExpression') continue;
          const first = release.init.elements[0];
          if (first?.type !== 'ObjectExpression') continue;
          currentTitle = first.properties.find(property => property.type === 'Property' && !property.computed &&
            ((property.key.type === 'Identifier' && property.key.name === 'title') ||
              (property.key.type === 'Literal' && property.key.value === 'title')));
        }
      }
      const edits: { start: number; end: number; replacement: string }[] = [];
      let hasClasses = false;
      let hasLabels = false;
      const classReferences = new Set<string>();
      const localLiterals = new Map<string, object | undefined>();
      function visit(value: unknown, parent = '', classValue = false) {
        if (!value || typeof value !== 'object') return;
        if (Array.isArray(value)) {
          for (const child of value) visit(child, parent);
          return;
        }
        if (!('type' in value) || typeof value.type !== 'string') return;
        if (value === currentTitle) return;
        if (releaseNotes && !currentTitle && value.type === 'Property' && 'key' in value) {
          const key = value.key;
          if (key && typeof key === 'object' &&
              (('name' in key && key.name === 'title') || ('value' in key && key.value === 'title'))) return;
        }
        if (value.type === 'Literal') {
          if (syntax.has(parent) || !('value' in value) || typeof value.value !== 'string' ||
              value.value.length < 6 || (!classValue && !arabic.test(value.value))) return;
          const packed = classValue ? packClassList(value.value) : packArabicLiteral(value.value);
          if (classValue && packed.length + 5 >= value.value.length) return;
          if ((classValue ? staticClassList : unpackArabicLiteral)(packed) !== value.value) throw new Error('Static copy round-trip failed');
          if (!('start' in value) || typeof value.start !== 'number' ||
              !('end' in value) || typeof value.end !== 'number') throw new Error('Missing static text range');
          const { start, end } = value;
          hasClasses ||= classValue;
          hasLabels ||= !classValue;
          edits.push({start, end, replacement: `/* @__PURE__ */ ${classValue ? classBinding : binding}(${JSON.stringify(packed)})`});
          return;
        }
        const classProp = classes && value.type === 'Property' && 'key' in value && 'computed' in value &&
          !value.computed && value.key && typeof value.key === 'object' &&
          (('name' in value.key && value.key.name === 'className') || ('value' in value.key && value.key.value === 'className'));
        // Only value-producing branches can contribute literal fragments to
        // className. Leave conditions, function arguments and keys untouched.
        if (classValue && value.type === 'Identifier' && 'name' in value && typeof value.name === 'string') {
          classReferences.add(value.name);
        }
        if (classes && value.type === 'VariableDeclarator' && 'id' in value && 'init' in value &&
            value.id && typeof value.id === 'object' && 'name' in value.id && typeof value.id.name === 'string') {
          // Ambiguous declarations stay verbatim. Arabic labels are already
          // handled in the ordinary traversal, so never schedule those twice.
          const literal = value.init;
          localLiterals.set(value.id.name, !localLiterals.has(value.id.name) && literal && typeof literal === 'object' &&
            'type' in literal && literal.type === 'Literal' && 'value' in literal && typeof literal.value === 'string' &&
            !arabic.test(literal.value) ? literal : undefined);
        }
        for (const [key, child] of Object.entries(value)) if (key !== 'key') {
          const fragment = classValue && (
            (value.type === 'ConditionalExpression' && (key === 'consequent' || key === 'alternate')) ||
            (value.type === 'BinaryExpression' && 'operator' in value && value.operator === '+' && (key === 'left' || key === 'right')) ||
            (value.type === 'LogicalExpression' && key === 'right'));
          visit(child, value.type, !!classProp && key === 'value' || fragment);
        }
      }
      visit(ast);
      // References can precede declarations. Resolve them once per module.
      for (const name of classReferences) visit(localLiterals.get(name), 'VariableDeclarator', true);
      if (!edits.length) return;
      const parts: string[] = [];
      if (hasLabels) parts.push(`import {staticArabicLabel as ${binding}} from '/src/build/arabicLiterals.ts';\n`);
      if (hasClasses) parts.push(`import {staticClassList as ${classBinding}} from '/src/build/staticClassList.ts';\n`);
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
