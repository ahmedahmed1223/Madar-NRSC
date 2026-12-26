import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { audioScope, importLibraryAudio, mayUseAudio } from '../../src/components/autoGraphics/libraryAudio';

const session = vi.hoisted(() => ({ scope:'auth', version:1, allowed:true, expiresAt:'', path:'/api/v1/media/files/download' }));
vi.mock('../../src/services/api', () => ({apiService:{getCurrentUser:() => ({id:'u',stationId:'s'})}}));
vi.mock('../../src/services/dataStore', () => ({dataStore:{
  foregroundScope:() => session.scope,
  confirmedRow:() => ({v:session.version,d:{mediaType:'AUDIO',fileUrl:session.path,rights:{status:'CLEARED',expiresAt:session.expiresAt || undefined}}}),
}}));
vi.mock('../../src/components/media/graphicsStudioNavigation', () => ({canCreateInfographics:() => session.allowed}));
vi.mock('../../src/components/autoGraphics/projectFile',() => ({decodeTrack:(file:File) => ({name:file.name,file,buffer:{duration:3}})}));

beforeEach(() => {
  Object.assign(session,{scope:'auth',version:1,allowed:true,expiresAt:'',path:'/api/v1/media/files/download'});
  vi.stubGlobal('fetch',vi.fn(async () => new Response(new Uint8Array([1,2,3]),{headers:{'Content-Type':'audio/wav'}})));
});
afterEach(() => { vi.unstubAllGlobals(); });

it('binds a library import to the current permission, session, version and export window',async () => {
  const pin = {scope:audioScope()!,version:session.version,id:'media'};
  const track = await importLibraryAudio(pin,new AbortController().signal);
  expect(fetch).toHaveBeenCalledWith(session.path+'?download=1',expect.objectContaining({redirect:'error',mode:'same-origin'}));
  const tracks = {music:track};
  expect(mayUseAudio(tracks)).toBe(true);
  session.allowed = false;
  expect(mayUseAudio(tracks)).toBe(false);
  session.allowed = true;
  session.scope = 'other';
  expect(mayUseAudio(tracks)).toBe(false);
  session.scope = 'auth';
  session.version = 2;
  expect(mayUseAudio(tracks)).toBe(false);
  session.version = 1;
  session.expiresAt = new Date(Date.now()+30_000).toISOString();
  expect(mayUseAudio(tracks,15)).toBe(true);
  expect(mayUseAudio(tracks,45)).toBe(false);
});

it('blocks external downloads and an asset revision changed mid-import',async () => {
  const pin = {scope:audioScope()!,version:session.version,id:'media'};
  const controller = new AbortController();
  session.path = 'https://invalid.example/audio';
  await expect(importLibraryAudio(pin,controller.signal)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  session.path = '/api/v1/media/files/download';
  const pending = importLibraryAudio(pin,controller.signal);
  session.version = 2;
  await expect(pending).rejects.toThrow();
});
