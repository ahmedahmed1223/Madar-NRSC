import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requestStoryboard, storyboardRoutes } from '../../src/components/autoGraphics/storyboardGateway';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(), stream: vi.fn(), confirm: vi.fn(), session: vi.fn(), access: vi.fn(),
}));
vi.mock('../../src/services/http', () => ({ apiFetch: mocks.fetch, streamApiResponse: mocks.stream }));
vi.mock('../../src/services/dialogs', () => ({ confirmDialog: mocks.confirm }));
vi.mock('../../src/services/authClient', () => ({ authClient: { getSession: () => ({user:{id:'operator'}}) } }));
vi.mock('../../src/services/dataStore', () => ({
  dataStore: { workspaceEntryScope: mocks.session, moduleAvailability: mocks.access },
}));

const prompt = 'أنشئ مشهدين من هذا النص';
const root = '/api/v1/ai-workspace';
const availability = { enabled:true, allowedModels:['local'], remoteRoutes:[{provider:'openai',model:'external'}],
  requestKey:'1750000000000.13d7d5f3-7627-4d12-a44b-10b4820041a8', capabilities:{temporaryChat:true} };
const review = { confirmation:'c'.repeat(64), messages:[{role:'system',content:'policy'},{role:'user',content:prompt}] };
function events(model:string, terminal?: object) {
  const items = [{ type:'accepted', id:'one', model, createdAt:10 },{type:'delta', text:'مشهد'},{type:'delta',text:' ثانٍ'}];
  return new Response([...items,...(terminal ? [terminal] : [])].map(item => 'data: '+JSON.stringify(item)+'\n\n').join(''),
    {headers:{'content-type':'text/event-stream'}});
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.access.mockReturnValue(true);
  mocks.session.mockReturnValue('station/user');
  mocks.fetch.mockImplementation(async (url:string) => {
    if (url===root+'/generation') return {data:availability};
    if (url===root+'/temporary/review') return {data:review};
    throw new Error('unexpected request');
  });
});

describe('storyboard temporary text gateway', () => {
  it('allows only temporary routes the current user can access', async () => {
    const {signal}=new AbortController();
    mocks.access.mockReturnValueOnce(false);
    expect(await storyboardRoutes(signal)).toEqual([]);
    expect(mocks.fetch).not.toHaveBeenCalled();
    mocks.fetch.mockResolvedValueOnce({data:{...availability,capabilities:{temporaryChat:false}}});
    expect(await storyboardRoutes(signal)).toEqual([]);
    const [local,remote] = await storyboardRoutes(signal);
    expect(local?.external).toBe(false);
    expect(remote?.external).toBe(true);
    mocks.fetch.mockResolvedValueOnce({data:{...availability,remoteRoutes:[]}});
    await expect(requestStoryboard(remote!,prompt,signal)).rejects.toThrow();
    expect(mocks.stream).not.toHaveBeenCalled();
  });
  it('posts only an explicit text request with no tools or context and uses the workspace stream', async () => {
    const {signal}=new AbortController();
    const [local] = await storyboardRoutes(signal);
    mocks.stream.mockResolvedValueOnce(events('local',{type:'complete'}));
    await expect(requestStoryboard(local!,prompt,signal)).resolves.toBe('مشهد ثانٍ');
    expect(mocks.stream).toHaveBeenCalledWith(root+'/temporary/generate',expect.objectContaining({ signal, method:'POST',
      json:{ text:prompt,requestKey:availability.requestKey,model:'local',temporaryHistory:[],evidence:[],
        useMemory:false,useSharedMemory:false,useProjectMemory:false,useTools:false } }));
    expect(mocks.confirm).not.toHaveBeenCalled();
  });
  it('checks the exact disclosure, waits for confirmation, and binds approval to the original request', async () => {
    const {signal}=new AbortController();
    const [,remote] = await storyboardRoutes(signal);
    mocks.confirm.mockResolvedValueOnce(false);
    await expect(requestStoryboard(remote!,prompt,signal)).rejects.toThrow();
    expect(mocks.stream).not.toHaveBeenCalled();
    mocks.confirm.mockResolvedValueOnce(true);
    mocks.stream.mockResolvedValueOnce(events('external',{type:'complete'}));
    await requestStoryboard(remote!,prompt,signal);
    const approval=mocks.fetch.mock.calls.at(-1)!;
    expect(approval[0]).toBe(root+'/temporary/review');
    expect(approval[1].json.disclosure).toEqual({includeInstructions:false,includeHistory:false});
    expect(mocks.confirm.mock.calls.at(-1)?.[0].message).toContain(prompt);
    expect(mocks.stream.mock.calls[0]![1].json).toEqual({...approval[1].json,
      disclosure:{...approval[1].json.disclosure,confirmation:review.confirmation}});
  });
  it('rejects altered messages and an account switch before disclosure', async () => {
    const {signal}=new AbortController();
    const [,remote]=await storyboardRoutes(signal);
    mocks.fetch.mockResolvedValueOnce({data:availability}).mockResolvedValueOnce({data:{...review,messages:[]}});
    await expect(requestStoryboard(remote!,prompt,signal)).rejects.toThrow();
    expect(mocks.confirm).not.toHaveBeenCalled();
    mocks.confirm.mockImplementationOnce(async () => { mocks.session.mockReturnValue('another'); return true; });
    await expect(requestStoryboard(remote!,prompt,signal)).rejects.toThrow();
    const before = mocks.fetch.mock.calls.length;
    await expect(requestStoryboard(remote!,prompt,signal)).rejects.toThrow();
    expect(mocks.fetch).toHaveBeenCalledTimes(before);
    expect(mocks.stream).not.toHaveBeenCalled();
  });
  it('never treats a partial response, interruption, different model or abort as a finished storyboard', async () => {
    const controller=new AbortController();
    const [local]=await storyboardRoutes(controller.signal);
    for (const stream of [events('local'),events('local',{type:'interrupted',message:'توقف'}),events('other',{type:'complete'})]) {
      mocks.stream.mockResolvedValueOnce(stream);
      await expect(requestStoryboard(local!,prompt,controller.signal)).rejects.toThrow();
    }
    controller.abort();
    await expect(requestStoryboard(local!,prompt,controller.signal)).rejects.toThrow();
    expect(mocks.stream).toHaveBeenCalledTimes(3);
  });
});
