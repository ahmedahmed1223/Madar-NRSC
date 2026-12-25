import { afterEach, expect, it, vi } from 'vitest';
import type { Category, NewsItem } from '../../src/types';
import { configureDateFormat } from '../../src/shared/dateFormat';
import { filterNewsList, type NewsListQuery } from '../../src/shared/newsListQuery';
import { compareValues, sortList } from '../../src/components/common/SortHeader';

afterEach(() => configureDateFormat(null));

const news = (id:string, updatedAt?:string, fields:Partial<NewsItem> = {}): NewsItem => ({
  id, title: 'خبر تجريبي', authorId: 'author-a', status: 'DRAFT',
  priority:'NORMAL', updatedAt, ...fields,
} as NewsItem);
const parameters = (items: NewsItem[], overrides: Partial<NewsListQuery> = {}): NewsListQuery => ({
  items, categories: [], categoryIds:null, tab:'ALL', selectedSource:'ALL', selectedPriority:'ALL',
  onlyMine:false, currentUserId:'author-a', authorId:'ALL', fromDate:'', toDate:'', searchQuery:'',
  isBreakingLive: item => item.isBreaking === true, ...overrides,
});

it('does not read or convert dates when both date filters are blank, even on the station clock', () => {
  configureDateFormat({defaultTimezone:'Asia/Riyadh',dateTime:{timeBasis:'station'}});
  let dateReads = 0;
  const rows = Array.from({length:100}, (_, i) => Object.defineProperty(news('qa-'+i), 'updatedAt', {
    configurable:true, enumerable:true, get:()=>{dateReads++;return '2030-01-01T21:30:00Z';},
  }));
  let aliasReads = 0;
  const category = {id:'c',get nameAr(){aliasReads++;return 'قسم';}} as Category;
  expect(filterNewsList(parameters(rows,{categories:[category]}))).toEqual(rows);
  expect({dateReads,aliasReads}).toEqual({dateReads:0,aliasReads:0});
});

it('retains blank, invalid, one-sided and inclusive date filters with live station timezone changes', () => {
  const early = news('early','2030-01-01T20:59:00Z');
  const boundary = news('boundary','2030-01-01T21:00:00Z');
  const late = news('late','2030-01-02T21:00:00Z');
  const invalid = news('invalid','not-a-date');
  const missing = news('missing');
  const rows = [early,boundary,late,invalid,missing];
  configureDateFormat({defaultTimezone:'Asia/Riyadh',dateTime:{timeBasis:'station'}});
  expect(filterNewsList(parameters(rows,{fromDate:'2030-01-02',toDate:'2030-01-02'}))).toEqual([boundary]);
  expect(filterNewsList(parameters(rows,{fromDate:'2030-01-02'}))).toEqual([boundary,late]);
  expect(filterNewsList(parameters(rows,{toDate:'2030-01-02'}))).toEqual([early,boundary]);
  configureDateFormat({defaultTimezone:'UTC',dateTime:{timeBasis:'station'}});
  expect(filterNewsList(parameters(rows,{fromDate:'2030-01-02',toDate:'2030-01-02'}))).toEqual([late]);
  expect(filterNewsList(parameters(rows))).toEqual(rows);
  expect(filterNewsList(parameters([late],{fromDate:'2030-01-02',toDate:'2030-01-02'}))).toEqual([late]);
});

it('keeps category aliases, author and role-scoped rows, breaking and opaque identifiers equivalent', () => {
  const categories = [{id:'old',nameAr:'نقل',mergedIntoId:'new'},{id:'new',nameAr:'المواصلات'}] as Category[];
  const a = news('NEWS-021','2030-01-01T01:00:00Z',{categoryId:'new',authorId:'author-a',isBreaking:true});
  const b = news('NEWS-0210','2030-01-01T01:00:00Z',{categoryId:'new',authorId:'author-b',isBreaking:false});
  const c = news('OTHER','2030-01-01T01:00:00Z',{categoryName:'نقل',authorId:'author-a',isBreaking:false});
  const rows = [a,b,c];
  const opts = {categories, categoryIds:new Set(['new'])};
  expect(filterNewsList(parameters(rows,{...opts,searchQuery:'نقل'}))).toEqual(rows);
  expect(filterNewsList(parameters(rows,{...opts,searchQuery:'NEWS-021'}))).toEqual([a]);
  expect(filterNewsList(parameters(rows,{...opts,onlyMine:true,currentUserId:'author-b'}))).toEqual([b]);
  expect(filterNewsList(parameters(rows,{...opts,tab:'BREAKING'}))).toEqual([a]);
  expect(filterNewsList(parameters([b],{...opts,tab:'BREAKING'}))).toEqual([]);
  expect(filterNewsList(parameters(rows,{...opts,authorId:'author-a',searchQuery:'  '}))).toEqual([a,c]);
});

const oldCompare = (a:unknown,b:unknown) => {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (typeof a==='number' && typeof b==='number') return a-b;
  return String(a).localeCompare(String(b),'ar',{numeric:true,sensitivity:'base'});
};

it('uses one reusable collation rather than localeCompare construction on each sort comparison', () => {
  const rows = Array.from({length:512},(_,i)=>({id:i,key:'خبر '+((i*73)%513)}));
  const expected = [...rows].sort((a,b)=>oldCompare(a.key,b.key));
  const localeCompare = vi.spyOn(String.prototype,'localeCompare');
  try {
    expect(sortList(rows,{key:'key',dir:'asc'},r=>r.key)).toEqual(expected);
    expect(localeCompare.mock.calls.length).toBe(0);
  } finally { localeCompare.mockRestore(); }
});

it('preserves Arabic numeric collation, stable ties, null ordering and fresh sort keys across list and column changes', () => {
  const values = [null,undefined,0,-3,2,10,'ب','أحمد 10','احمد ٢','أحمد 2','مُرَاجَعَة','مراجعة','إدارة','الإدارة','A2','a10','A10','۲۰۲۶',
    '2030-01-02T00:00:00Z','2030-01-01T23:59:00Z'];
  for (const a of values) for (const b of values) {
    expect(Math.sign(compareValues(a,b))).toBe(Math.sign(oldCompare(a,b)));
  }
  const rows = values.map((value,id)=>({id,value,other:'خبر '+(50-id)}));
  for (const key of ['value','other'] as const) for (const dir of ['asc','desc'] as const) {
    expect(sortList(rows,{key,dir},(row,k)=>row[k])).toEqual([...rows].sort((a,b)=>(dir==='asc'?1:-1)*oldCompare(a[key],b[key])));
  }
  expect(rows.map(r=>r.id)).toEqual(values.map((_,i)=>i));
  const ties = [{id:1,value:'خبر ٢'},{id:2,value:'خبر 2'},{id:3,value:'خبر 10'}];
  expect(sortList(ties,{key:'value',dir:'asc'},r=>r.value).map(r=>r.id)).toEqual([1,2,3]);
  const changed = [{...ties[0],value:'خبر 30'},...ties.slice(1)];
  expect(sortList(changed,{key:'value',dir:'asc'},r=>r.value).map(r=>r.id)).toEqual([2,3,1]);
});
