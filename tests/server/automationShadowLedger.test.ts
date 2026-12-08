import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createRehearsal } from './fixtures/automationShadowLedger';

const modes = ['sqlite', ...(process.env.TEST_DATABASE_ENGINE === 'postgresql' ? ['postgresql'] : [])] as const;
const key = { event: 10, ruleVersion: 3, action: 'record-shadow' } as const;
type Fixture = Awaited<ReturnType<typeof createRehearsal>>;
type Connection = Awaited<ReturnType<Fixture['connect']>>;
async function usingFixture(mode: string, run: (fixture: Fixture, path: string) => Promise<void>) {
  const path = await mkdtemp(join(tmpdir(), 'madar-shadow-'));
  try {
    const fixture = await createRehearsal({ mode, path, postgresUrl: process.env.POSTGRES_TEST_URL });
    try { await run(fixture, path); }
    finally { await fixture.cleanup(); }
  } finally { await rm(path, { recursive: true, force: true }); }
}
for (const mode of modes) {
  it(`${mode}: recovers a committed receipt after losing the response and disconnecting both sessions`, async () => {
    await usingFixture(mode, async (fixture, path) => {
      const a = await fixture.connect();
      let b: Connection | undefined;
      const extended = {...key, headline: 'private', callerReceipt: 'untrusted'};
      const lost = new Error('rehearsal: discard first response after commit');
      let receipt: Awaited<ReturnType<Connection['claim']>>;
      try {
        b = await fixture.connect();
        const [lostResponse, retry] = await Promise.allSettled([
          a.claim(extended).then(() => { throw lost; }), b.claim(key),
        ]);
        expect(lostResponse).toEqual({ status: 'rejected', reason: lost });
        if (retry.status === 'rejected') throw retry.reason;
        receipt = retry.value;
        expect(receipt).toMatchObject({ result: 'would-run', receipt: expect.stringMatching(/^[a-f0-9]{64}$/) });
      } finally { await Promise.all([a.close(), b?.close()]); }
      if (mode === 'sqlite') {
        // Fresh node process, with no fixture variables/cache shared with earlier claimants.
        const sqliteModule = import.meta.resolve('better-sqlite3');
        const child = spawnSync(process.execPath, ['--input-type=module', '-e',
          `import Database from ${JSON.stringify(sqliteModule)};
            const db = new Database(process.argv[1], { readonly: true, fileMustExist: true });
            const row = db.prepare('SELECT result, receipt FROM shadow_claim WHERE event=? AND rule_version=? AND action=?').get(...JSON.parse(process.argv[2]));
            console.log(JSON.stringify(row)); db.close();`, join(path, 'shadow.sqlite'),
          JSON.stringify([key.event, key.ruleVersion, key.action])], { encoding: 'utf8', timeout: 3000 });
        expect(child.status, child.error?.message || child.stderr).toBe(0);
        expect(JSON.parse(child.stdout)).toStrictEqual(receipt);
      }
      const reopened = await fixture.connect();
      try {
        expect(await reopened.read(key)).toStrictEqual({ result: 'would-run', receipt: receipt.receipt });
        expect(await reopened.claim(key)).toEqual(receipt);
        expect(await reopened.counts()).toEqual({ claims: 1, effects: 1 });
        await reopened.claim({ ...key, ruleVersion: 4 });
        await reopened.claim({ ...key, action: 'record-shadow-alt' });
        await reopened.claim({ ...key, event: 11 });
        expect(await reopened.counts()).toEqual({ claims: 4, effects: 4 });
        expect(await reopened.read({ ...key, ruleVersion: 5 })).toBeNull();
        await expect(reopened.claim({ ...key, action: 'dispatch' } as never)).rejects.toThrow('invalid shadow key');
        expect(await reopened.counts()).toEqual({ claims: 4, effects: 4 });
      } finally { await reopened.close(); }
    });
  });

  it(`${mode}: rolls back a mid-transaction interruption; the next claim creates one shadow effect`, async () => {
    await usingFixture(mode, async fixture => {
      const writer = await fixture.connect();
      try {
        await expect(writer.claim(key, { interruptAfterClaim: true })).rejects.toThrow('shadow rehearsal interruption');
      } finally { await writer.close(); }
      const next = await fixture.connect();
      try {
        expect(await next.read(key)).toBeNull();
        expect(await next.counts()).toEqual({ claims: 0, effects: 0 });
        await next.claim(key);
        expect(await next.counts()).toEqual({ claims: 1, effects: 1 });
      } finally { await next.close(); }
    });
  });
}

it('refuses a PostgreSQL target other than the isolated compatibility fixture before connecting', async () => {
  for (const postgresUrl of [
    'postgresql://madar_compatibility@192.0.2.1:5432/madar_compatibility',
    'postgresql://madar_compatibility@127.0.0.1/application',
    'postgresql://admin@127.0.0.1/madar_compatibility',
    'postgresql://madar_compatibility@127.0.0.1/madar_compatibility?options=override',
  ]) {
    await expect(createRehearsal({ mode: 'postgresql', path: '', postgresUrl })).rejects.toThrow(
      'requires the loopback madar_compatibility fixture role and database',
    );
  }
});
