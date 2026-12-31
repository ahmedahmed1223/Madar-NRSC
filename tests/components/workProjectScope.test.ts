import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it,vi} from 'vitest';
import type {User} from '../../src/types';
import type {ProjectPage,ProjectDetail} from '../../src/shared/workProjects';
const fixture=vi.hoisted(()=>({authority:'actor:db:access-1' as string|null,page:undefined as unknown,detail:undefined as unknown,index:0}));
vi.mock('react',async importOriginal=>{
 const real=await importOriginal<typeof import('react')>();
 return {...real,useSyncExternalStore:()=>fixture.authority,useState:(initial?:unknown)=>{
  // Inject the two already-loaded snapshots; SSR intentionally does not run any clearing effect.
  const index=fixture.index++;
  if(index<2)return [index===0?fixture.page:fixture.detail,vi.fn()];
  return real.useState(initial);
 }};
});
vi.mock('../../src/services/dataStore',()=>({dataStore:{foregroundScope:()=>fixture.authority,workspaceDatabase:()=> 'db',subscribe:vi.fn()}}));
vi.mock('../../src/services/authClient',()=>({authClient:{getSession:()=>({user:{id:'actor'}})}}));
vi.mock('../../src/services/api',()=>({apiService:{getUsers:()=>[],getTasks:()=>[]}}));
vi.mock('../../src/services/http',()=>({apiFetch:vi.fn()}));
vi.mock('../../src/views/TasksView',()=>({TasksView:()=>null}));
vi.mock('../../src/components/tasks/TaskTimelineView',()=>({TaskTimelineView:()=>null}));
import {WorkProjectsView} from '../../src/views/WorkProjectsView';
it('masks the old portfolio and current project synchronously when authority changes, even for the same account/database',()=>{
 const project={id:'project-private',name:'عنوان مشروع سري',goal:'تفاصيل المشروع السرية',stationId:'gaza',ownerId:'actor',memberIds:[],type:'GENERAL' as const,status:'ACTIVE' as const,startsOn:'2026-01-01',endsOn:'2027-01-01',revision:1,createdAt:'',updatedAt:'',canManage:true};
 const scope={userId:'actor',dbId:'db'};
 const page:ProjectPage={scope,items:[project],stations:[],departments:[],complete:true,canCreate:true};
 const detail:ProjectDetail={scope,project,tasks:[],links:[],focusLinks:[],metrics:{visible:0,completed:0,overdue:0,partial:false}};
 fixture.page={authority:fixture.authority,value:page};fixture.detail={authority:fixture.authority,value:detail};
 const render=(projectId?:string)=>{fixture.index=0;return renderToStaticMarkup(React.createElement(WorkProjectsView,{currentUser:{id:'actor'} as User,projectId,onNavigate:vi.fn(),onSaveTask:async()=>true}));};
 expect(render()).toContain(project.name);
 expect(render(project.id)).toContain(project.goal);
 fixture.authority='actor:db:access-2';
 expect(render()).not.toContain(project.name);
 expect(render(project.id)).not.toContain(project.goal);
 fixture.authority=null;
 expect(render()).not.toContain(project.name);
 expect(render(project.id)).not.toContain(project.goal);
});
