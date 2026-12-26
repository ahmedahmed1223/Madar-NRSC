import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { expect, test, vi } from 'vitest';
import { AiNarration, narrationAnswers, narrationIndex } from '../../src/components/autoGraphics/AiNarration';

const get = vi.hoisted(() => vi.fn());
vi.mock('../../src/services/http', () => ({ apiFetch: get }));
vi.mock('../../src/services/authClient', () => ({ authClient: { getSession: () => ({ user: { id: 'staff' } }) } }));
vi.mock('../../src/services/dataStore', () => ({ dataStore: {
  moduleAvailability: () => true, workspaceEntryScope: () => 'staff:test',
} }));

test('rendering the optional voice tool reads no conversation and disabled speech blocks discovery', async () => {
  renderToStaticMarkup(createElement(AiNarration, { onUseAudio: vi.fn() }));
  expect(get).not.toHaveBeenCalled();
  get.mockResolvedValueOnce({ data: { enabled: true, cloudSpeech: false } });
  const result = await narrationIndex(new AbortController().signal);
  expect(result.threads).toHaveLength(0);
  expect(get.mock.calls.map(([url]) => url)).toEqual(['/api/v1/ai-workspace/generation']);
});

test('only complete, permitted answers in selected personal threads can enter speech review', async () => {
  get.mockClear();
  const id = 'ai-thread-' + '1'.repeat(64);
  const turn = { id: 'ai-turn-' + '2'.repeat(64), state: 'complete', output: 'قراءة', provider: 'openai', model: 'permitted' };
  const stamp = '2026-01-01T00:00:00.000Z';
  const thread = { id, title: 'أرقامي', state: 'active', version: 1, createdAt: stamp, updatedAt: stamp };
  get.mockResolvedValueOnce({ data: { enabled: true, cloudSpeech: true, remoteRoutes: [{ provider: 'openai', model: 'permitted' }] } })
    .mockResolvedValueOnce({ data: [thread, { ...thread, projectId: 'other' }, { ...thread, state: 'archived' },
      { ...thread, forkedFrom: { threadId: id, turnId: turn.id } }] })
    .mockResolvedValueOnce({ data: [turn, { ...turn, model: 'disallowed' }, { ...turn, state: 'pending' },
      { ...turn, output: 'أ'.repeat(1501) }, { ...turn, provider: 'other' }] });
  const signal = new AbortController().signal;
  const index = await narrationIndex(signal);
  expect(index.threads).toEqual([thread]);
  expect(await narrationAnswers(index, 'other', signal)).toEqual([]);
  expect(await narrationAnswers(index, id, signal)).toEqual([{ id: turn.id, text: turn.output }]);
  expect(get.mock.calls.map(([url]) => url)).toEqual(['/api/v1/ai-workspace/generation',
    '/api/v1/ai-workspace/threads?state=active', '/api/v1/ai-workspace/threads/' + id + '/turns']);
});
