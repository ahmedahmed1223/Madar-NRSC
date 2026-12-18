import { describe, it, expect } from 'vitest';
import { compareWebWatch, parseWatchHtml } from '../../src/server/webWatch';
import { ingestMonitoredPage, parseMonitoredPage } from '../../src/server/wires';
import type { NewsSource } from '../../src/types';
import { createTestServer } from '../helpers';

const url='https://news.example/section/';
const source: NewsSource = { id: 'src-watch', name:'المصدر', type:'OTHER', reliabilityScore: 3, feedUrl:url };
const p = (paragraphs:string[], clock='8') => '<main><nav>القائمة ' + clock + '</nav>' + paragraphs.map(x=>'<p>'+x+'</p>').join('') +
  '<footer>تذييل ' + clock + '</footer><time>'+clock+'</time><script>ignore()</script></main>';
const parse = (html:string) => parseWatchHtml(html,url,'page',s=>s);
const cfg = { pollMinutes:5, retentionDays:3, allowPrivateHosts:false };

describe('مقارنة مصادر الويب', () => {
  it('reports local additions, removals, and a numeric correction without flagging navigation, clocks, or shifted unchanged paragraphs', () => {
    const before = parse(p(['قديم','أ','السعر 12','ب','ج']));
    const baseline = compareWebWatch(null, source, before);
    expect(baseline.updates.items).toEqual([]);
    const noise = compareWebWatch(baseline.state,source,parse(p(['قديم','أ','السعر 12','ب','ج'],'9')));
    expect(noise.state).toBe(baseline.state);
    const next = compareWebWatch(noise.state, source, parse(p(['أ','السعر ١٣','ب','ج','خاتمة'])));
    expect(next.updates.items[0].summary).toContain('فقرات مضافة: 1، معدّلة: 1، محذوفة: 1');
    expect(next.updates.items[0].summary).toContain('قبل: السعر 12\nبعد: السعر ١٣');
    expect(next.updates.items[0].summary).toContain('أُضيف: خاتمة');
    expect(next.updates.items[0].summary).toContain('حُذف: قديم');
  });
  it('centers the excerpt on a numeric change deep in a long paragraph', () => {
    const prefix = 'مساحة '.repeat(150), suffix = ' نتيجة'.repeat(70);
    const old = compareWebWatch(null,source,parse(p([prefix+'112'+suffix])));
    const update = compareWebWatch(old.state,source,parse(p([prefix+'113'+suffix])));
    expect(update.updates.items[0].summary).toContain('112');
    expect(update.updates.items[0].summary).toContain('113');
  });
  it('rebaselines old metadata, changed URL and changed mode instead of incidentally alerting', () => {
    const old = compareWebWatch(JSON.stringify([url,'legacy']), source, parse(p(['أ'])));
    const next = compareWebWatch(old.state,{feedUrl:url+'other'},parse(p(['ب'])));
    expect(old.updates.items.length + next.updates.items.length).toBe(0);
    const list = parseWatchHtml('<main><a href="/a">ألف</a></main>',url,'links',s=>s);
    expect(compareWebWatch(next.state, {feedUrl:url+'other',webWatchMode:'links'}, list).updates.items).toHaveLength(0);
  });
  it('keeps unchanged existing links quiet even after temporary removal, ignores chrome, unsafe/external links and deduplicates URL fragments', () => {
    const src = { ...source, webWatchMode:'links' as const };
    const links = (html:string) => parseWatchHtml('<nav><a href="/nav">القائمة</a></nav><main>'+html+'</main>',url,'links',s=>s);
    const a='<a href="article">خبر ألف</a>', b='<a href="/b">خبر باء</a>';
    const baseline=compareWebWatch('',src,links(a));
    const next=compareWebWatch(baseline.state,src,links(b+b+'<a href="/b#comments">تعليق</a><a href="https://elsewhere.example/">آخر</a><a href="javascript:alert(1)">خطر</a>'));
    expect(next.updates.items.map(i=>i.link)).toEqual(['https://news.example/b']);
    expect(compareWebWatch(next.state,src,links(b+a)).updates.items).toEqual([]);
    expect(links(a).items[0].link).toBe(url+'article');
    expect(()=>links('<footer><a href="/a">فارغ</a></footer>')).toThrow();
  });
  it('stores baseline without a wire and detects A → B → A → B once per real transition',async () => {
    const server=await createTestServer();
    try {
      const ingest=(x:string)=>ingestMonitoredPage(server.db,source,parseMonitoredPage(p([x]),url),cfg);
      expect([ingest('أ'),ingest('ب'),ingest('ب'),ingest('أ'),ingest('ب')]).toEqual([0,1,0,1,1]);
      const stored=server.db.listCollection('wires').filter(r=>r.d.sourceId===source.id);
      expect(stored).toHaveLength(3);
      expect(stored[0].d.summary).toContain('معدّلة: 1');
    } finally { server.close(); }
  });
  it('rejects empty, oversized or unbounded reads without resetting a prior successful baseline', () => {
    expect(()=>parse('<main><script>x</script></main>')).toThrow();
    expect(()=>parse('x'.repeat(512001))).toThrow();
    expect(()=>parse(p(Array(257).fill('x')))).toThrow();
  });
});

it('accumulates small text changes but never hides a numeric correction or removal', () => {
  const watched = { ...source, webWatchMinBlocks: 2 };
  const baseline = compareWebWatch(null, watched, parse(p(['نص أول', 'بند ثان', 'عدد 25'])));
  const small = compareWebWatch(baseline.state, watched, parse(p(['نص محرر', 'بند ثان', 'عدد 25'])));
  expect(small.updates.items).toHaveLength(0);
  expect(small.state).toBe(baseline.state);
  expect(compareWebWatch(small.state, watched, parse(p(['نص محرر', 'بند محرر', 'عدد 25']))).updates.items).toHaveLength(1);
  expect(compareWebWatch(baseline.state, watched, parse(p(['نص أول', 'بند ثان', 'عدد 27']))).updates.items[0].summary)
    .toContain('قبل: عدد 25\nبعد: عدد 27');
  expect(compareWebWatch(baseline.state, watched, parse(p(['نص أول', 'عدد 25']))).updates.items[0].summary)
    .toContain('حُذف: بند ثان');
});

it('uses a headline instead of the repeated Read more label on publisher indexes', () => {
  const feed = parseWatchHtml('<main><a href="/story">Read more</a><a href="/story">بيان أسبوعي جديد</a></main>', url, 'links', v => v);
  expect(feed.items.map(item => item.title)).toEqual(['بيان أسبوعي جديد']);
});
