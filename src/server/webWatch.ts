import { createHash } from 'node:crypto';
import sanitizeHtml from 'sanitize-html';
import type { NewsSource } from '../types/index';
import type { ParsedFeed } from './wires';

type Mode = NonNullable<NewsSource['webWatchMode']>;
type Paragraph = { hash: string; text: string };
type Snapshot = { version: 1; url: string; mode: Mode; sequence: number; minBlocks?: number; blocks: Paragraph[]; seen: string[] };
export interface WebFeed extends ParsedFeed { webBlocks?: Paragraph[] }
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();
const nonTextTags = ['head', 'nav', 'aside', 'footer', 'time', 'form', 'script', 'style', 'noscript', 'template', 'iframe', 'svg'];
const blockTags = ['p','div','br','li','td','tr','h1','h2','h3','h4','h5','h6','blockquote','section','article'];

export function parseWatchHtml(html: string, url: string, mode: Mode, decode: (s: string) => string): WebFeed {
  if (html.length > 512_000) throw new Error('صفحة الويب أكبر من حد المقارنة؛ اختر رابطًا أكثر تحديدًا');
  const rawTitle = html.match(/<title\b[^>]*>([^<]*)<\/title>/i)?.[1];
  const title = collapse(decode(rawTitle || new URL(url).hostname)).slice(0, 200);
  const clean = sanitizeHtml(html, { allowedTags: ['main','a',...blockTags], allowedAttributes: { a: ['href'] },
    nonTextTags: [...nonTextTags, 'header'], allowProtocolRelative: false, allowedSchemes: ['http','https'], parseStyleAttributes: false });
  const principal = clean.match(/<main>([\s\S]*?)<\/main>/i)?.[1] ??
    (clean.includes('<article>') ? [...clean.matchAll(/<article>([\s\S]*?)<\/article>/gi)].map(m => m[1]).join('<br />') : clean);

  if (mode === 'links') {
    const items: ParsedFeed['items'] = [];
    const seen = new Set<string>();
    const base = new URL(url);
    for (const a of principal.matchAll(/<a href="([^"]*)">([\s\S]*?)<\/a>/gi)) {
      const href = decode(a[1]).trim();
      const label = collapse(decode(a[2].replace(/<[^>]*>/g, ' ')));
      if (!href || href.startsWith('#') || !label || /^(?:read more|learn more|more|المزيد|اقرأ المزيد|عرض المزيد)[. …]*$/iu.test(label)) continue;
      let link: URL;
      try { link = new URL(href, base); } catch { continue; }
      if (link.origin !== base.origin || !/^https?:$/.test(link.protocol) || link.username || link.password) continue;
      link.hash = '';
      if (link.href === base.href || seen.has(link.href) || link.href.length > 2048) continue;
      seen.add(link.href);
      items.push({ guid: 'link:' + hash(link.href), title: label.slice(0,300), summary: '', link: link.href, categories: ['متابعة ويب', 'رابط جديد'] });
      if (items.length === 100) break;
    }
    if (!items.length) throw new Error('لم تظهر روابط مواد من الموقع نفسه؛ لم يُغيّر سجل المقارنة');
    return { title, items };
  }
  const paragraphs = principal.replace(/<\/?(?:p|div|br|li|td|tr|h[1-6]|blockquote|section|article)\b[^>]*>/gi, '\u0000')
    .replace(/<[^>]*>/g, '').split('\u0000').map(p => collapse(decode(p))).filter(Boolean);
  if (!paragraphs.length) throw new Error('لم تظهر مادة نصية قابلة للمتابعة في الصفحة');
  if (paragraphs.length > 256) throw new Error('عدد فقرات الصفحة يتجاوز حد المقارنة؛ اختر رابطًا أكثر تحديدًا');
  if (paragraphs.reduce((n,p) => n + p.length, 0) > 128_000) throw new Error('نص الصفحة يتجاوز حد المقارنة؛ اختر رابطًا أكثر تحديدًا');
  const blocks = paragraphs.map(text => ({ hash: hash(text), text }));
  return { title, webBlocks: blocks, items: [{ guid: hash(blocks.map(b=>b.hash).join('')), title,
    summary: paragraphs.join('\n').slice(0,700), link: url, categories: ['متابعة ويب'] }] };
}

function excerpt(text: string, change = 0) {
  const start = Math.max(0, Math.min(text.length-240, change-70));
  return (start ? '…' : '') + text.slice(start,start+240) + (start+240 < text.length ? '…' : '');
}
function replacement(before: string, after: string) {
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
  return 'قبل: ' + excerpt(before, prefix) + '\nبعد: ' + excerpt(after,prefix);
}

// Longest common subsequence anchors unchanged paragraphs. Pair substitutions only
// inside a gap, so inserting an opening paragraph cannot change every later paragraph.
export function paragraphDiff(a: Paragraph[], b: Paragraph[]) {
  const score = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length-1; i >= 0; i--) for (let j = b.length-1; j >= 0; j--)
    score[i][j] = a[i].hash === b[j].hash ? score[i+1][j+1]+1 : Math.max(score[i+1][j], score[i][j+1]);
  let added = 0, removed = 0, changed = 0, startA = 0, startB = 0;
  const examples: string[] = [];
  const describe = (s: string) => { if (examples.length < 6) examples.push(s); };
  const gap = (i: number, j: number) => {
    const pairs = Math.min(i-startA, j-startB);
    changed += pairs; removed += i-startA-pairs; added += j-startB-pairs;
    for (let k=0; k<pairs; k++) describe(replacement(a[startA+k].text,b[startB+k].text));
    for (let k=startA+pairs; k<i; k++) describe('حُذف: ' + excerpt(a[k].text));
    for (let k=startB+pairs; k<j; k++) describe('أُضيف: ' + excerpt(b[k].text));
  };
  let i=0, j=0;
  while (i<a.length && j<b.length) {
    if (a[i].hash === b[j].hash) { gap(i,j); startA=++i; startB=++j; }
    else if (score[i+1][j] >= score[i][j+1]) i++; else j++;
  }
  gap(a.length,b.length);
  return { added, changed, removed, examples };
}

export function compareWebWatch(previous: string | null, source: Pick<NewsSource,'feedUrl'|'webWatchMode'|'webWatchMinBlocks'>, feed: WebFeed) {
  const mode = source.webWatchMode ?? 'page';
  const minBlocks = mode === 'page' && Number.isInteger(source.webWatchMinBlocks) ?
    Math.max(1, Math.min(10, source.webWatchMinBlocks!)) : 1;
  let prior: Snapshot | undefined;
  try { prior = JSON.parse(previous || 'null'); } catch { /* baseline for legacy/corrupt snapshots */ }
  if (!prior || prior.version !== 1 || prior.url !== source.feedUrl || prior.mode !== mode || (prior.minBlocks ?? 1) !== minBlocks ||
      !Array.isArray(prior.blocks) || !Array.isArray(prior.seen)) prior = undefined;
  const next: Snapshot = { version: 1, url: source.feedUrl!, mode, minBlocks, sequence: prior?.sequence ?? 0, blocks: [], seen: [] };
  const updates: ParsedFeed = { title: feed.title, items: [] };
  if (mode === 'links') {
    const current = feed.items.map(it => it.guid);
    next.seen = [...new Set([...current, ...(prior?.seen ?? [])])].slice(0,1000);
    const seen = new Set(prior?.seen);
    if (prior) updates.items = feed.items.filter(it => !seen.has(it.guid));
  } else {
    if (!feed.webBlocks?.length || !feed.items.length) throw new Error('تعذرت قراءة فقرات المصدر؛ لم يُغيّر سجل المقارنة');
    next.blocks = feed.webBlocks;
    if (prior && (prior.blocks.length !== next.blocks.length || prior.blocks.some((p,i)=>p.hash !== next.blocks[i].hash))) {
      const { added, changed, removed, examples } = paragraphDiff(prior.blocks,next.blocks);
      const numbers = (blocks: Paragraph[]) => blocks.flatMap(block => block.text.match(/\p{N}+(?:[.,٫،]\p{N}+)?/gu) || []).join('|');
      if (!removed && added + changed < minBlocks && numbers(prior.blocks) === numbers(next.blocks))
        return { state: previous!, updates };
      const item = feed.items[0];
      next.sequence++;
      updates.items.push({ ...item, guid: 'page:' + hash(next.url + '|' + next.sequence + '|' + item.guid),
        summary: ['تغيّر المحتوى: فقرات مضافة: ' + added + '، معدّلة: ' + changed + '، محذوفة: ' + removed,
          ...examples].join('\n').slice(0,4000) });
    }
  }
  const state = JSON.stringify(next);
  return { state, updates };
}
