import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ChartPoint, ComparisonChart, DistributionChart, MetricSparkline, TrendChart, chartDomain } from '../../src/components/reports/AnalyticCharts';
import { dashboardNewsAnalytics } from '../../src/components/dashboard/dashboardChartData';
import type { NewsItem } from '../../src/types';

it('distinguishes real zero and unavailable data, scales signed values and sums only stacked parts', () => {
  const points: ChartPoint[] = [{ id:'a',label:'أ',values:[0,null] }, { id:'b',label:'ب',values:[-2,4] }, { id:'c',label:'ج',values:[null,5] }];
  expect(chartDomain(points,[0,1])).toEqual({min:-2,max:5,hasData:true});
  expect(chartDomain([{id:'0',label:'صفر',values:[0]}],[0])).toEqual({min:0,max:1,hasData:true});
  expect(chartDomain([{id:'n',label:'مفقود',values:[null]}],[0]).hasData).toBe(false);
  expect(chartDomain([{id:'s',label:'مجموع',values:[3,5]}],[0,1],true)).toEqual({min:0,max:8,hasData:true});
});

it('renders real values, keeps gaps instead of invented history, and rejects invalid donut totals', () => {
  const series = [{id:'x',label:'الخبر'}];
  const points = [{id:'1',label:'اليوم الأول',values:[1]},{id:'2',label:'اليوم الثاني',values:[null]},{id:'3',label:'اليوم الثالث',values:[3]}];
  const trend = renderToStaticMarkup(createElement(TrendChart,{title:'اتجاه حقيقي',series,points,area:true}));
  expect(trend).toContain('غير متاح');
  expect(trend).not.toContain('NaN');
  expect(trend.match(/stroke-linecap="round"/g)?.length).toBe(2); // separate line segments around null.
  expect(renderToStaticMarkup(createElement(ComparisonChart,{title:'مقارنة',series,points}))).toContain('data-analytic-chart="comparison"');
  expect(renderToStaticMarkup(createElement(DistributionChart,{title:'مجموع',rows:[{id:'x',label:'أ',value:3},{id:'y',label:'ب',value:1}]}))).toContain(new Intl.NumberFormat('ar').format(75));
  expect(renderToStaticMarkup(createElement(DistributionChart,{title:'غير صالح',rows:[{id:'x',label:'أ',value:-2}]}))).toContain('لا تكوّن أجزاءً صالحة');
  expect(renderToStaticMarkup(createElement(MetricSparkline,{values:[null,2],label:'لا تاريخ كاف'}))).toBe('');
});

it('dashboard news charts preserve date boundaries and disjoint status totals, excluding deleted and duplicate records', () => {
  const n = (id:string,status:NewsItem['status'], createdAt:string, extra:Partial<NewsItem>={}):NewsItem => ({ id,status,createdAt,...extra } as NewsItem);
  const records = [n('a','DRAFT','2026-12-22T01:00:00Z'),n('b','PUBLISHED','2026-12-21T01:00:00Z',{publishDate:'2026-12-24T10:00:00Z'}),n('c','SCHEDULED','2026-12-23T01:00:00Z',{publishDate:'2026-12-24T10:00:00Z'}),n('d','PUBLISHED','2026-12-23T01:00:00Z',{updatedAt:'2026-12-24T01:00:00Z'}),n('e','REJECTED','2026-12-21T01:00:00Z'),n('trash','DRAFT','2026-12-24T01:00:00Z',{deletedAt:'2026-12-24'}),n('a','DRAFT','2026-12-22T01:00:00Z')];
  const result = dashboardNewsAnalytics(records,'2026-12-24', value => value?.slice(0,10) ?? '');
  expect(result.trend).toHaveLength(7);
  expect(result.trend.at(-1)?.values).toEqual([0,1]);
  expect(result.trend.reduce((sum,p)=>sum+(p.values[0]??0),0)).toBe(5);
  expect(result.distribution.reduce((sum,row)=>sum+row.value,0)).toBe(5);
  expect(result.distribution.find(row=>row.id==='published')?.value).toBe(2);
  expect(dashboardNewsAnalytics([],'2026-12-24',()=> '')).toEqual({trend:[],distribution:[]});
});
