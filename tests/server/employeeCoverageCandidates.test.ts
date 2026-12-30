import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { EmployeeCoverage } from '../../src/components/reports/EmployeeCoverage';
import type { NewsroomDatabase } from '../../src/server/db';
import { employeeCoverage } from '../../src/server/employeeCoverage';
import type { EmployeeAvailabilityRow, EmployeeCoverageData } from '../../src/shared/employeeAvailability';
import { DEFAULT_ROSTER_CENTER_POLICY } from '../../src/shared/rosterCenter';

const availability = vi.hoisted(()=>vi.fn());
vi.mock('../../src/hooks/useEmployeeAvailability',()=>({useEmployeeAvailability:availability}));

const db:Pick<NewsroomDatabase,'getMeta'> = {
  getMeta:()=>JSON.stringify({...DEFAULT_ROSTER_CENTER_POLICY,minCoverage:2}),
};
const station='ist', department='desk', date='2025-01-02';
function person(id:string):EmployeeAvailabilityRow {
  return {id,name:'اسم-'+id,station,department,specialty:'محرر',stationPath:'إسطنبول',departmentPath:'التحرير',
    location:'station',session:'none',duty:'outside',onLeave:false,lastSeen:null,backup:false,
    open:0,overdue:0,blocked:0,canMessage:true,canAssign:false};
}
const input:Parameters<typeof employeeCoverage>[1]={
  date,station,department,zone:'Europe/Istanbul',at:'2025-01-02T02:00:00Z',
  partial:false,workPartial:false,plans:[],leaves:[],planned:new Set(),
  people:[person('day'),person('night')],
  shifts:[{id:'a',userId:'day',userName:'اسم-day',shift:'MORNING',stationId:station,departmentId:department,date},
    {id:'b',userId:'night',userName:'اسم-night',shift:'EVENING',stationId:station,departmentId:department,date}],
};
function morning(overrides:Partial<typeof input>={}) {
  const data=employeeCoverage(db as NewsroomDatabase,{...input,...overrides});
  const row=data.rows.find(r=>r.id==='MORNING')!;
  // Render only this period so another period cannot satisfy a message or action assertion.
  availability.mockReturnValue({data:{...data,rows:[row]} satisfies EmployeeCoverageData});
  const html=renderToStaticMarkup(createElement(EmployeeCoverage,{
    actorId:'manager',station,department,specialty:'',enabled:true,refresh:0,
  }));
  return {data,row,html};
}

describe('employee monitoring coverage and contact suggestions',()=>{
  it('keeps known staffing numbers when the workload source is incomplete',()=>{
    const {data,row,html}=morning({workPartial:true});
    expect(data.partial).toBe(false);
    expect(row).toMatchObject({minimum:2,available:1,shortage:1,candidates:[],candidateReason:'workload'});
    expect(html).toContain('نقص في التغطية · 1');
    expect(html).toContain('تعذّر التحقق من أعباء العمل');
    expect(html).not.toContain('غير محسوم');
    expect(html).not.toContain('اسم-night');
  });
  it('does not turn a missing schedule into a deficit or offer contacts',()=>{
    for(const overrides of [{partial:true},{shifts:[]}]){
      const {row,html}=morning(overrides);
      expect(row).toMatchObject({available:null,shortage:null,candidates:[]});
      expect(html).toContain('غير محسوم');
      expect(html).not.toContain('بدلاء محتملون للتواصل');
    }
  });
  it('distinguishes hidden workload, no contact permission and past shifts without revealing candidates',()=>{
    const hidden=input.people.map(p=>({...p,open:null,overdue:null,blocked:null}));
    const cases=[
      {overrides:{people:hidden},reason:'workload',text:'تعذّر التحقق من أعباء العمل'},
      {overrides:{people:hidden.map(p=>({...p,canMessage:false}))},reason:'restricted',text:'صلاحياتك'},
      {overrides:{at:'2025-01-02T11:00:00Z'},reason:'ended',text:'انتهت هذه المناوبة'},
      {overrides:{people:input.people.map(p=>({...p,blocked:1}))},reason:'none',text:'لا توجد اقتراحات'},
    ];
    for(const {overrides,reason,text} of cases){
      const {row,html}=morning(overrides);
      expect(row).toMatchObject({shortage:1,candidates:[],candidateReason:reason});
      expect(JSON.stringify(row)).not.toContain('اسم-night');
      expect(html).toContain(text);
      expect(html).not.toContain('لا يوجد بدلاء متاحون');
      expect(html).not.toContain('بدلاء محتملون للتواصل');
    }
  });
  it('offers only eligible contacts, preserves their action scope and leaves the deficit unchanged',()=>{
    const {row,html}=morning({people:[...input.people,{...person('extra'),canMessage:false}],planned:new Set(['extra'])});
    expect(row.shortage).toBe(1);
    expect(row.candidates).toMatchObject([{id:'night',canMessage:true,canAssign:false}]);
    expect(html).toContain('بدلاء محتملون للتواصل');
    expect(html).toContain('اسم-night');
    expect(html).not.toContain('اسم-extra');
  });
});
