import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

const headers = { 'X-NRCS-Client': 'web' };
const copilot = '/api/v1/ai/copilot';

it('an Arabic editorial suggestion and a programs question are draft-only, not a publishing command', async () => {
  const server = await createTestServer({ OPENAI_API_KEY: 'test-fixture', WIRE_POLL_MINUTES: '0', NOTIFY_DELIVERY_SECONDS: '0' });
  const { app, db } = server;
  const setFixturePermissions = (email: string, permissionOverrides: string[]) => {
    const account = db.listCollection('users').find(row => row.d.email === email);
    expect(account).toBeDefined();
    if (!account) throw new Error('Missing synthetic account');
    // The two roles overlap in the standard demo. Isolate them only in this disposable database.
    db.writeRow('users', account.id, { ...account.d, customPermissions: permissionOverrides }, account.p, null);
  };
  const mockOutput = (result: object) => Response.json({ status: 'completed', output: [
    { type: 'message', id: 'msg_fixture', role: 'assistant', content: [{ type: 'output_text', annotations: [], text: JSON.stringify(result) }] },
  ] });
  try {
    setFixturePermissions('editor@akhbar.tv', ['news.view', 'news.edit_own', '!news.publish', '!news.approve',
      '!episodes.create', '!episodes.edit']);
    setFixturePermissions('producer@akhbar.tv', ['episodes.view', 'episodes.edit', '!news.view', '!news.create',
      '!news.edit_own', '!news.edit_any', '!news.publish', '!news.approve']);
    const editor = await loginAgent(app, 'editor@akhbar.tv');
    const producer = await loginAgent(app, 'producer@akhbar.tv');
    const newsroomInput = { mode: 'ANCHOR_LEAD', provider: 'openai',
      title: 'عودة المكتبة العامة', content: '<p>افتتحت المكتبة العامة في الساعة التاسعة.</p>' };
    const lead = { type: 'ANCHOR_LEAD', lead1: 'افتتحت المكتبة العامة في الساعة التاسعة.',
      lead2: 'في الساعة التاسعة، فتحت المكتبة العامة أبوابها.' };
    const question = { title: 'كيف يستفيد الطلبة من المكتبة؟', reason: 'متابعة أثر افتتاح المكتبة' };
    const upstream = vi.fn()
      .mockResolvedValueOnce(mockOutput({ ...lead, status: 'PUBLISHED', publish: true }))
      .mockResolvedValueOnce(mockOutput({ suggestions: [question], status: 'BROADCASTED' }));
    vi.stubGlobal('fetch', upstream);

    const snapshot = () => ({
      news: db.listCollection('news'), episodes: db.listCollection('episodes'),
      bulletinStories: db.listCollection('bulletinStories'), notifications: db.listCollection('notifications'),
    });
    const before = snapshot();

    await producer.post(copilot).set(headers).send(newsroomInput).expect(403);
    await editor.post(copilot).set(headers).send({ ...newsroomInput, mode: 'PUBLISH' }).expect(400);
    expect(upstream).not.toHaveBeenCalled();
    expect(snapshot()).toEqual(before);

    const editorial = await editor.post(copilot).set(headers).send(newsroomInput).expect(200);
    expect(editorial.body.data).toEqual(lead);
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(snapshot()).toEqual(before);

    const programs = await producer.post(copilot).set(headers).send({
      mode: 'QUESTIONS', provider: 'openai', title: 'المكتبة العامة', content: 'التعليم وخدمات المكتبة',
    }).expect(200);
    expect(programs.body.data).toEqual({ type: 'QUESTIONS', suggestions: [question] });
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(snapshot()).toEqual(before);
  } finally {
    vi.unstubAllGlobals();
    server.close();
  }
});
