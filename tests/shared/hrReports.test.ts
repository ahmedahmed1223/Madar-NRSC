import { describe, expect, it } from 'vitest';
import { summarizeHrRoster, summarizeHrLeaves, scopeHrWorkload, validHrRange } from '../../src/shared/hrReports';
import type { RosterCenterResponse } from '../../src/shared/rosterCenter';
import type { RosterEntry } from '../../src/shared/roster';
import type { WorkItem } from '../../src/shared/workload';

const scope={stationId:'s1',departmentId:'d1',from:'2026-12-01',to:'2026-12-02'};
const entry: RosterEntry={id:'r1',stationId:'s1',departmentId:'d1',date:'2026-12-01',shift:'NIGHT',userId:'u1',userName:'باسم',startTime:'22:00',endTime:'02:00'};
const data = {
  members:[{id:'u1',name:'باسم'},{id:'u2',name:'هند'}],
  entries:[entry,{...entry,id:'foreign',stationId:'s2',userId:'outsider',userName:'لا يظهر'}],
  approvedLeaves:[{userId:'u1',from:'2026-12-02',to:'2026-12-02',start:'00:30',end:'01:30'}, {userId:'outsider',from:'2026-12-01',to:'2026-12-01'}],
  coverage:[{date:'2026-12-01',planned:1,available:0,minimum:1},{date:'2026-12-02',planned:0,available:0,minimum:0}],
  periodCoverage:[{date:'2026-12-01',planned:1,available:0,minimum:1,shiftId:'a',label:'ليلية',start:'22:00',end:'02:00'}],
  forecast:{coverage:[{date:'2026-12-01',planned:2,available:2,minimum:1}],periodCoverage:[]},
  conflicts:[{kind:'leave',entryId:'draft1',message:'PRIVATE'}], swaps:[{status:'ACCEPTED',note:'PRIVATE'}],
  draft:{status:'DRAFT'}, report:{plannedHours:4,actualHours:null,achievementCount:null},
} as unknown as RosterCenterResponse;

describe('HR reporting projection',()=>{
 it('keeps published coverage separate from forecast, overnight hours and approved leave conflict without retaining private details',()=>{
  const result=summarizeHrRoster(data,scope,'UTC');
  expect(result.members.map(m=>[m.id,m.plannedShifts,m.plannedHours])).toEqual([['u1',1,4],['u2',0,0]]);
  expect(result.published.shortDays).toBe(1);
  expect(result.published.shortPeriods).toBe(1);
  expect(result.forecast?.shortDays).toBe(0);
  expect(result.leaveShiftConflicts).toBe(1);
  expect(result.pendingSwaps).toBe(1);
  expect(result.draftConflicts).toEqual([{kind:'leave',count:1}]);
  expect(JSON.stringify(result)).not.toMatch(/PRIVATE|outsider|لا يظهر/);
  expect(validHrRange(scope)).toBe(true);
  expect(validHrRange({...scope,to:'2027-01-01'})).toBe(false);
 });
 it('leave approval summary is scoped and does not retain reasons, identity or type',()=>{
  const row={id:'x',userId:'u1',stationId:'s1',departmentId:'d1',status:'PENDING' as const,from:'2026-12-01',to:'2026-12-01',reason:'PRIVATE'};
  const counts=summarizeHrLeaves([row,{...row,id:'y',userId:'outsider'},{...row,id:'z',stationId:'s2'},{...row,id:'w',from:'2026-12-03',to:'2026-12-03'}],data.members,scope);
  expect(counts).toEqual({pending:1,approved:0,rejected:0,withdrawn:0});
  expect(JSON.stringify(counts)).not.toContain('PRIVATE');
 });
 it('workload counts open items now but closes only within the selected station calendar range',()=>{
  const item:WorkItem={key:'task-1',userId:'u1',stationId:'s1',source:'TASK',title:'غير معروض',typeName:'مهمة',points:1,open:true,blocked:false,overdue:true,ref:{nav:'tasks',id:'x'}};
  const rows=scopeHrWorkload([item,{...item,key:'foreign',stationId:'s2'},{...item,key:'out',userId:'outsider'},{...item,key:'done',open:false,doneAt:'2026-12-01T12:00:00Z'},{...item,key:'outside',open:false,doneAt:'2026-12-03T12:00:00Z'}],data.members,scope,'UTC');
  expect(rows?.map(m=>[m.id,m.open,m.overdue,m.done])).toEqual([['u1',1,1,1],['u2',0,0,0]]);
 });
});
