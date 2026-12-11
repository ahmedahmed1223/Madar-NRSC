import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestServer } from '../helpers';
import { workspaceTurnJournal } from '../../src/server/aiWorkspace/turnJournal';

let server: Awaited<ReturnType<typeof createTestServer>>;
const key = () => Date.now() + '.' + randomUUID();
const input = { provider: 'ollama' as const, model: 'test-model', input: 'رسالة اصطناعية' };
beforeAll(async () => { server = await createTestServer(); });
afterAll(() => server?.close());

it('replays a persisted attempt without appending another message and leaves another account empty', () => {
  const threadId = randomUUID();
  const journal = workspaceTurnJournal(server.db, 'owner-1', threadId);
  const request = key();
  const { turn, replay } = journal.begin(request, input);
  expect(replay).toBe(false);
  journal.write(turn.id, 'رد أول', 'pending');
  expect(journal.begin(request, input)).toMatchObject({ replay: true, turn: { id: turn.id, output: 'رد أول' } });
  expect(() => journal.begin(request, { ...input, input: 'تعديل مختلف' })).toThrow('هذا الطلب مرتبط بإرسال سابق');
  expect(workspaceTurnJournal(server.db, 'owner-2', threadId).list()).toEqual([]);
  expect(journal.write(turn.id, 'رد أول مكتمل', 'complete').state).toBe('complete');
  expect(workspaceTurnJournal(server.db, 'owner-1', threadId).list()).toHaveLength(1);
  expect(() => journal.write(turn.id, 'استبدال رد مكتمل', 'pending')).toThrow('لم تعد محاولة المحادثة قابلة للتحديث');
});

it('releases an interrupted attempt without discarding its last saved text or retransmitting it', () => {
  const journal = workspaceTurnJournal(server.db, 'owner-1', randomUUID());
  const request = key();
  const time = Date.now();
  const { turn } = journal.begin(request, input, time);
  journal.write(turn.id, 'جزء محفوظ', 'pending');
  expect(() => journal.begin(key(), input, time + 3000)).toThrow('يعمل المساعد على الرد السابق');
  expect(journal.list(time + 150001)[0]).toMatchObject({ output: 'جزء محفوظ', state: 'interrupted' });
  expect(journal.begin(request, input, time + 150001)).toMatchObject({ replay: true, turn: { state: 'interrupted' } });
  expect(journal.begin(key(), input, time + 150001).replay).toBe(false);
  expect(journal.list(time + 150001)).toHaveLength(2);
});
