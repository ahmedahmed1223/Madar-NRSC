import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { sessionMiddleware } from '../../src/server/auth';
import { aiWorkspaceGenerationRouter } from '../../src/server/aiWorkspace/generation';
import type { LocalChatEvent, LocalChatMessage } from '../../src/server/aiWorkspace/localChat';
import { sumSeconds } from '../../src/shared/episodePlan';
import { createTestServer, DEMO_PASSWORD } from '../helpers';

const base = '/api/v1/ai-workspace';
const model = 'qwen3:8b';
const stationId = 'gaza';
const programId = 'fixture-public-service';
const common = 'اختم كل حلقة بخطوة عملية يمكن للمستمع تجربتها.';
const water = 'ترشيد المياه في المنزل وكيفية قراءة العداد';
const books = 'تبادل الكتب في مكتبة الحي';
const transcript = '[00:00] المقدم: كيف نقرأ الاستهلاك؟\n[00:08] الضيف: نقارن قراءتين في وقتين معلومين.';

// Synthetic replies exercise the real workspace transport and persistence boundary.
// They describe the fixture, not a claim about a live model's editorial quality.
const output = {
  plan: 'افتتاحية | 2\nقراءة العداد | 6\nحوار الضيف | 12\nتجربة منزلية | 8\nخلاصة | 2',
  questions: 'كيف يمكن لأسرة أن تقيس استهلاكها للمياه؟\nما المؤشرات التي قد تستدعي فحص الشبكة؟\nكيف يمكن التحقق من أثر أي تغيير؟',
  presenter: 'أهلًا بكم. كيف نعرف مقدار ما نستهلكه من المياه؟ نبدأ بقراءة العداد ثم نستمع إلى ضيفنا.',
  excerpt: 'عند 00:08 اقترح الضيف المقارنة بين قراءتين.',
  next: 'اسألوا رواد المكتبة عن آلية تبادل الكتب.',
};

it('keeps a programme brief across episode sessions, with independent drafts and a temporary transcript', async () => {
  const { app, db, config, close } = await createTestServer();
  const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No network provider in this fixture'));
  const remote = vi.fn(async () => { throw new Error('Unexpected remote provider'); });
  try {
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, stations: [{ id: stationId, name: 'غزة', linkedIds: [] }],
      moduleAccess: { ...settings.d.moduleAccess, aiWorkspace: { mode: 'everyone' }, programmeAi: { mode: 'everyone' } },
    }, settings.p, null);
    const user = db.getRow('users', 'usr-4')!;
    db.writeRow('users', user.id, { ...user.d, stationId, departmentId: 'production',
      customPermissions: ['episodes.view', 'episodes.edit', 'programs.view'] }, user.p, null);
    db.writeRow('programs', programId, { id: programId, name: 'خدمة المستمع', stationId }, 0, null);
    const makeEpisode = (id: string, title: string) => db.writeRow('episodes', id, {
      id, title, programId, stationId, status: 'PLANNING', questions: [], guests: [],
      rundown: [{ id: 'discussion', title: 'حوار الضيف', segmentType: 'DISCUSSION',
        guests: [{ guestId: 'guest-1', guestName: 'ضيف الاستوديو', role: 'MAIN' }] }],
    }, 0, null);
    const a = makeEpisode('water-episode', water);
    const b = makeEpisode('book-episode', books);
    config.aiUsage.dailyRequests = 100;
    config.aiUsage.roleLimits = {};
    db.setMeta('integrations.aiWorkspace.localPolicy.v1', JSON.stringify({ revision: randomUUID(),
      values: { enabled: true, allowedModels: [model], defaultModel: model } }));

    const inputs: LocalChatMessage[][] = [];
    const generation = express();
    generation.use(express.json(), sessionMiddleware(db, config));
    generation.use(base, aiWorkspaceGenerationRouter(db, config, {
      cloudDisabled: () => true, remoteTransport: remote,
      transport: () => ({
        destination: 'http://127.0.0.1:11434/api/chat' as const,
        checkModel: async () => { throw new Error('Unexpected model lookup'); },
        async *stream(input): AsyncGenerator<LocalChatEvent> {
          input.beforeChat?.();
          inputs.push(input.messages.map(item => ({ ...item })));
          const text = input.messages.at(-1)!.content;
          const reply = text.startsWith('اقترح مخطط') ? output.plan : text.startsWith('اكتب أسئلة') ? output.questions :
            text.startsWith('صغ نص المقدّم') ? output.presenter : text.includes('[00:08]') ? output.excerpt : output.next;
          yield { type: 'delta', sequence: 0, text: reply };
          yield { type: 'usage', promptEvalCount: 20, evalCount: 8, elapsedMs: 1 };
          yield { type: 'done', finishReason: 'stop' };
        },
      }),
    }));

    const web = { 'X-NRCS-Client': 'web' };
    const login = await request(app).post('/api/v1/auth/login').set(web)
      .send({ email: 'producer@akhbar.tv', password: DEMO_PASSWORD }).expect(200);
    const cookie = login.headers['set-cookie'][0].split(';')[0];
    const post = (path: string, body: object) => request(app).post(path).set(web).set('Cookie', cookie).send(body);
    const project = async (title: string, episodeId?: string, parentProjectId?: string) =>
      (await post(base + '/projects', { requestId: randomUUID(), title, scope: 'SHARED', programId, episodeId, parentProjectId })
        .expect(201)).body.data.id as string;
    const remember = (id: string, key: string, text: string) =>
      post(base + '/projects/' + id + '/memory', { version: 0, key, text }).expect(201);
    const programme = await project('خدمة المستمع');
    await remember(programme, 'قاعدة البرنامج', common);
    const episode = async (id: string, topic: string) => {
      const child = await project(topic, id, programme);
      await remember(child, 'موضوع الحلقة', topic);
      const query = '?project=' + child;
      const thread = await post(base + '/threads' + query, { requestId: randomUUID(), title: topic }).expect(201);
      const url = base + '/threads/' + thread.body.data.id;
      return { generate: url + '/generate' + query, turns: url + '/turns' + query };
    };
    const first = await episode(a.id, water);
    const second = await episode(b.id, books);
    const generate = async (url: string, text: string, agent?: 'planner' | 'producer' | 'researcher') => {
      const count = inputs.length;
      const response = await request(generation).post(url).set('Cookie', cookie).set(web).send({
        model, text, requestKey: Date.now() + '.' + randomUUID(),
        ...(agent && { agent, useProjectMemory: true, editorialDomain: 'programmes' }),
      }).expect(200);
      const events = response.text.split(/\r?\n/).filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
      expect(events.at(-1)?.type).toBe('complete');
      expect(inputs).toHaveLength(count + 1);
      expect(inputs[count].at(-1)).toEqual({ role: 'user', content: text });
      return events.filter(event => event.type === 'delta').map(event => event.text).join('');
    };
    const plan = await generate(first.generate, 'اقترح مخطط حلقة عن ترشيد المياه مدتها 30 دقيقة.', 'planner');
    const minutes = plan.split('\n').map(line => Number(line.split(' | ')[1]));
    expect(minutes).toEqual([2, 6, 12, 8, 2]);
    expect(sumSeconds(minutes.map(n => ({ durationSeconds: 60 * n })))).toBe(1800);

    const questionText = await generate(first.generate, 'اكتب أسئلة مفتوحة للضيف دون افتراض أسماء أو أرقام أو نتائج.', 'researcher');
    const questions = questionText.split('\n');
    expect(questions).toEqual(output.questions.split('\n'));
    expect(questions.every(line => /^(كيف|ما) .+؟$/.test(line) && !/\p{N}/u.test(line))).toBe(true);
    const lock = 'episodes:' + a.id;
    const locked = await post('/api/v1/data/sync', { ops: [{ c: 'editLocks', id: lock, op: 'upsert', baseV: 0,
      d: { id: lock, collection: 'episodes', entityId: a.id, heartbeat: Date.now() } }] }).expect(200);
    expect(locked.body.results[0].ok).toBe(true);
    const review = await post('/api/v1/episodes/' + a.id + '/question-import/preview',
      { guestId: 'guest-1', segmentId: 'discussion', questions }).expect(200);
    expect(review.body.data).toMatchObject({ episodeId: a.id, guestName: 'ضيف الاستوديو', confirmation: { questions } });
    await expect(generate(second.generate, 'اقترح نشاطًا للمستمعين.', 'planner')).resolves.toBe(output.next);
    await expect(generate(base + '/temporary/generate', 'لخّص التفريغ الاصطناعي مع توقيته.\n' + transcript)).resolves.toBe(output.excerpt);
    await expect(generate(first.generate, 'صغ نص المقدّم استنادًا إلى المخطط والأسئلة السابقة.', 'producer')).resolves.toBe(output.presenter);

    for (const index of [0, 1, 2, 4]) {
      const system = inputs[index][0].content;
      expect(system).toContain(common);
      expect(system).toContain(index === 2 ? books : water);
      expect(JSON.stringify(inputs[index])).not.toContain(index === 2 ? water : books);
    }
    expect(inputs[2].map(message => message.role)).toEqual(['system', 'user']);
    expect(inputs[3].map(message => message.role)).toEqual(['system', 'user']);
    for (const hidden of [common, water, books]) expect(inputs[3][0].content).not.toContain(hidden);
    expect(inputs[4].filter(message => message.role === 'assistant').map(item => item.content)).toEqual([plan, questionText]);
    const turns = async (path: string) => (await request(app).get(path).set('Cookie', cookie).expect(200)).body.data;
    const firstTurns = await turns(first.turns);
    const secondTurns = await turns(second.turns);
    expect(firstTurns.map((row: { output: string }) => row.output)).toEqual([plan, questionText, output.presenter]);
    expect(secondTurns.map((row: { output: string }) => row.output)).toEqual([output.next]);
    expect(inputs[3].at(-1)?.content).toContain(transcript);
    for (const hidden of [...transcript.split('\n'), output.excerpt]) {
      expect(JSON.stringify([firstTurns, secondTurns, inputs[4]])).not.toContain(hidden);
    }
    expect(db.getRow('episodes', a.id)).toEqual(a);
    expect(db.getRow('episodes', b.id)).toEqual(b);
    expect(outbound).not.toHaveBeenCalled();
    expect(remote).not.toHaveBeenCalled();
  } finally { outbound.mockRestore(); close(); }
});
