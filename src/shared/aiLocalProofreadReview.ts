import { proofreadHtml } from './proofread';

export const LOCAL_PROOFREAD_MAX = 20_000;
const shownEdits = 12;

const quotePairs = new Map([['«', '»'], ['“', '”'], ['‘', '’'], ['"', '"'], ["'", "'"], ['‹', '›'], ['„', '“'], ['‚', '‘']]);
const quoteEnds = new Set(quotePairs.values());
const knownEntities = new Map([
  ['quot', '"'], ['QUOT', '"'], ['apos', "'"], ['laquo', '«'], ['raquo', '»'], ['ldquo', '“'], ['rdquo', '”'],
  ['lsquo', '‘'], ['rsquo', '’'], ['sbquo', '‚'], ['bdquo', '„'], ['lsaquo', '‹'], ['rsaquo', '›'],
  ['nbsp', ' '], ['amp', '&'], ['AMP', '&'], ['lt', '<'], ['LT', '<'], ['gt', '>'], ['GT', '>'],
  ['lrm', ' '], ['rlm', ' '], ['zwnj', ' '], ['zwj', ' '],
]);

function quoteRanges(source: string) {
  const ranges: (readonly [number, number])[] = [];
  const stack: { close: string; start: number }[] = [];
  for (const match of source.matchAll(/&(?:#[^;\s&]*;?|[A-Za-z][A-Za-z0-9]*;?)|[«»“”‘’"'‹›„‚]/g)) {
    const raw = match[0];
    let symbol: string | undefined = raw;
    if (raw.startsWith('&')) {
      if (!raw.endsWith(';')) return null;
      const entity = raw.slice(1, -1);
      if (entity.startsWith('#')) {
        const hex = /^#x([0-9a-f]+)$/i.exec(entity);
        const decimal = /^#([0-9]+)$/.exec(entity);
        const code = hex ? Number.parseInt(hex[1], 16) : decimal ? Number.parseInt(decimal[1], 10) : -1;
        // HTML remaps the C1 numeric references (including CP1252 quote codepoints).
        if (!code || code < 0 || code > 0x10ffff || (code >= 0x80 && code <= 0x9f) ||
            (code >= 0xd800 && code <= 0xdfff)) return null;
        symbol = String.fromCodePoint(code);
      } else {
        symbol = knownEntities.get(entity);
        if (!symbol) return null;
      }
    }
    const pending = stack.at(-1);
    if (pending && pending.close === symbol) {
      stack.pop();
      ranges.push([pending.start, match.index + raw.length]);
    } else {
      const close = quotePairs.get(symbol);
      if (close) stack.push({ close, start: match.index });
      else if (quoteEnds.has(symbol)) return null;
    }
  }
  return stack.length ? null : ranges;
}

export function createLocalProofreadReview(html: string, authority: string | null) {
  if (!authority || html.length > LOCAL_PROOFREAD_MAX) return null;
  const parsed = proofreadHtml(html);
  // Recognize serialized delimiters without decoding or shifting any proofreader offsets.
  const quoted = quoteRanges(parsed.source);
  // Use the incumbent proofreader's same text-part offsets. Do not correct
  // literal quotations or text within rich-editor quotation blocks/links.
  let offset = 0;
  let protectedDepth = 0;
  for (const part of html.split(/(<[^>]+>)/)) {
    if (part.startsWith('<')) {
      if (/^<\/(?:blockquote|q|a|script|style)\s*>/i.test(part)) protectedDepth = Math.max(0, protectedDepth - 1);
      else if (/^<(?:blockquote|q|a|script|style)(?:\s|>)/i.test(part)) protectedDepth++;
      continue;
    }
    if (protectedDepth) quoted?.push([offset, offset + part.length]);
    offset += part.length + 1;
  }
  const protectedEdits = quoted ? parsed.issues.filter(issue =>
    !quoted.some(([start, end]) => issue.start < end && issue.end > start) &&
    (issue.original.match(/\p{Nd}/gu) || []).join('') === (issue.suggestion.match(/\p{Nd}/gu) || []).join('')) : [];
  const fixes = protectedEdits.slice(0, shownEdits);
  return {
    issues: fixes.map(({ message, original, suggestion }) => ({ message, original, suggestion })),
    more: protectedEdits.length > shownEdits,
    quoteFormatUnclear: quoted === null,
    apply(indices: number[], currentHtml: string, currentAuthority: string | null) {
      if (currentHtml !== html || currentAuthority !== authority || !indices.length ||
          new Set(indices).size !== indices.length ||
          indices.some(index => !Number.isInteger(index) || index < 0 || index >= fixes.length)) return null;
      return parsed.fixAll(indices.map(index => fixes[index]));
    },
  };
}
