import { expect, it } from 'vitest';
import { answerMadarAssistant } from '../../src/server/assistantRead';
import { buildAuthContext } from '../../src/server/auth';
import { SyncService } from '../../src/server/sync';
import { createTestServer } from '../helpers';

it('returns scoped, cited archive extracts and station operations without changing any records', async () => {
  const { db, dir, close } = await createTestServer();
  try {
    const sync = new SyncService(db, dir);
    const settings = db.getRow('settings', 'singleton')!;
    const config = { ...settings.d, stations: [{ id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'other', name: 'أخرى', linkedIds: [] }] };
    db.writeRow('settings', 'singleton', config, settings.p, null);
    const account = db.getRow('users', 'usr-1')!;
    db.writeRow('users', account.id, { ...account.d, stationId: 'gaza', departmentId: 'newsroom' }, account.p, null);
    const auth = buildAuthContext(db, db.getRow('users', account.id)!.d, 'test');
    const day = '2026-12-10';
    const ask = (question: string, actor = auth) => answerMadarAssistant(db, sync, actor, { question }, Date.parse(day + 'T12:00:00Z'));
    const scoped = { stationId: 'gaza', departmentId: 'newsroom' };
    const fixtures = [scoped, { ...scoped, stationId: 'other' }, { ...scoped, departmentId: 'outside' }, { ...scoped, isPrivate: true }];
    for (const [i, scope] of fixtures.entries()) {
      const title = 'النقل ' + (i === 0 ? 'المتاح' : 'محظور' + i);
      db.writeRow('tasks', 't' + i, { id: 't' + i, ...scope, title, status: 'OPEN', assigneeId: account.id, dueDate: '2026-12-09' }, -1, null);
      db.writeRow('bulletins', 'b' + i, { id: 'b' + i, ...scope, title, status: 'PLANNING', date: day, startTime: '13:00', plannedSeconds: 100 }, -1, null);
      db.writeRow('news', 'n' + i, { id: 'n' + i, ...scope, title, status: 'PUBLISHED', summary: title + '.' }, -1, null);
      db.writeRow('programs', 'p' + i, { id: 'p' + i, ...scope, name: title }, -1, null);
      db.writeRow('guests', 'g' + i, { id: 'g' + i, fullName: title, phone: 'SECRET' }, -1, null);
      db.writeRow('episodes', 'e' + i, { id: 'e' + i, ...scope, title, programId: 'p' + i, status: 'BROADCASTED',
        broadcastDate: '2026-12-09', guests: [{ guestId: 'g' + i, guestName: 'SECRET' }] }, -1, null);
    }
    expect(ask('اسأل الأرشيف النقل')).toMatchObject({ minimum: 2, quotes: [] });
    db.writeRow('news', 'n4', { id: 'n4', ...scoped, title: 'النقل', status: 'PUBLISHED', summary: 'خطوط النقل الجديدة.' }, -1, null);
    const before = db.currentRev();
    const archive = ask('اسأل الأرشيف النقل');
    expect(archive).toMatchObject({ kind: 'archive-quotes', quotes: [{ number: 1 }, { number: 2 }] });
    expect(JSON.stringify(archive)).not.toContain('محظور');
    expect(ask('جاهزية النظام')).toMatchObject({ kind: 'system-readiness', ready: true });
    for (const question of ['عجز توقيت نشرات اليوم', 'المهام المتأخرة في المحطة', 'ضيوف سابقون النقل']) {
      const answer = ask(question);
      expect(JSON.stringify(answer)).toContain('النقل المتاح');
      expect(JSON.stringify(answer)).not.toMatch(/محظور|SECRET/);
      expect(ask(question, { ...auth, can: () => false }).kind).toBe('unavailable');
    }
    expect(db.currentRev()).toBe(before);
    db.writeRow('settings', 'singleton', { ...config, editorialAssistance: { gaza: { minimumSources: 3, wireSuggestions: true } } }, settings.p, null);
    expect(ask('اسأل الأرشيف النقل')).toMatchObject({ minimum: 3, quotes: [] });
  } finally { close(); }
});
