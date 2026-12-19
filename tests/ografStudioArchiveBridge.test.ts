import { describe, expect, it } from 'vitest';
import { readOgrafStudioArchive } from '../src/shared/ografStudioArchiveBridge';

const frame = {};
const other = {};
const session = {
  frame, origin: 'https://studio.example.test', nonce: 'testSessionNonceNoCredentials', revision: 6,
};
const draft = () => ({
  origin: session.origin,
  source: frame,
  data: {
    type: 'madar.ograf.artifact.v1',
    nonce: session.nonce,
    baseRevision: 6,
    kind: 'project',
    fileName: 'نشرة السادسة.ogs',
    bytes: Uint8Array.of(123, 125).buffer,
  },
});

describe('isolated OGraf Studio artifact handoff', () => {
  it('accepts only an editable archive from the current studio frame and revision', () => {
    const message = draft();
    expect(readOgrafStudioArchive(message, session)).toMatchObject({
      kind: 'project', fileName: 'نشرة السادسة.ogs', bytes: message.data.bytes, baseRevision: 6,
    });
  });

  it('discards a different origin, frame, session nonce or stale base revision', () => {
    const m = draft();
    for (const event of [
      { ...m, origin: 'https://other.example.test' }, { ...m, source: other },
      { ...m, data: { ...m.data, nonce: 'from-old-session' } },
      { ...m, data: { ...m.data, baseRevision: 5 } },
    ]) expect(readOgrafStudioArchive(event, session)).toBeNull();
  });

  it('keeps exports separate from project sources and refuses paths and extra fields', () => {
    const m = draft();
    expect(readOgrafStudioArchive({ ...m, data: { ...m.data, kind: 'export', fileName: 'نشرة.ograf.zip' } }, session)?.kind).toBe('export');
    for (const data of [
      { ...m.data, kind: 'export' }, { ...m.data, fileName: '../مجلد.ogs' },
      { ...m.data, fileName: 'C:مجلد.ogs' }, { ...m.data, html: 'unrecognised' },
      { ...m.data, bytes: 'not a buffer' }, { ...m.data, bytes: new ArrayBuffer(0) },
    ]) expect(readOgrafStudioArchive({ ...m, data }, session)).toBeNull();
  });
});
