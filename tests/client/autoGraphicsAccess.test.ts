import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {beforeEach,expect,it,vi} from 'vitest';
import {EditorialSources} from '../../src/components/autoGraphics/EditorialSources';

const state = vi.hoisted(() => ({
  station:'studio', online:true, media:true, archive:true, entry:true, news:true, rundown:true, valid:true,
}));
vi.mock('../../src/services/api',()=>({apiService:{
  getCurrentUser:() => {
    if (!state.valid) throw Error('closed');
    return {id:'actor',stationId:state.station,departmentId:'dept'};
  },
}}));
vi.mock('../../src/services/dataStore',()=>({dataStore:{
  foregroundScope:()=>state.online?'session':null,
  workspaceEntryScope:()=>state.entry?'entry':null,
}}));
vi.mock('../../src/services/rbacService',()=>({RbacService:{
  canOpenScreen:(_:unknown,key:string)=>key !== 'media-archive' || state.archive,
  hasPermission:(_:unknown,key:string)=>key === 'news.view' ? state.news : key === 'rundown.view' ? state.rundown : true,
}}));
vi.mock('../../src/components/media/graphicsStudioNavigation',()=>({canCreateInfographics:()=>state.media}));
vi.mock('../../src/services/dialogs',()=>({confirmDialog:vi.fn()}));
const controls = () => renderToStaticMarkup(createElement(EditorialSources,{choose:vi.fn()}));
beforeEach(()=> {
  Object.assign(state,{station:'studio',online:true,media:true,archive:true,entry:true,news:true,rundown:true,valid:true});
});

it('requires a station plus the appropriate local read permissions for newsroom sources',()=>{
  expect(controls()).toContain('خبر معتمد');
  expect(controls()).toContain('قصة نشرة معتمدة');
  state.news = false;
  expect(controls()).not.toContain('خبر معتمد');
  state.rundown = false;
  expect(controls()).not.toContain('قصة نشرة معتمدة');
  state.station = '';
  state.rundown = state.news = true;
  expect(controls()).not.toContain('خبر معتمد');
  expect(controls()).not.toContain('قصة نشرة معتمدة');
  expect(controls()).toContain('اقتباس من مَشهد');
});

it('requires a live session and independent archive access without prefetching',()=>{
  state.archive = false;
  expect(controls()).not.toContain('اقتباس من مَشهد');
  state.archive = true;
  state.entry = false;
  expect(controls()).not.toContain('اقتباس من مَشهد');
  state.entry = true;
  state.media = false;
  expect(controls()).toBe('');
  state.media = true;
  state.online = false;
  expect(controls()).toBe('');
  state.online = true;
  state.valid = false;
  expect(controls()).toBe('');
});
