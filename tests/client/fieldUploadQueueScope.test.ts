import { afterEach, expect, it, vi } from 'vitest';
import { compareFieldUploads, startFieldUploads, verifyFieldScope } from '../../src/services/fieldUploadQueue';
import type { FieldUpload } from '../../src/services/fieldUploadStore';

it('sends urgent field files first, then normal files in original order without changing resumable IDs', () => {
  const files = ['long', 'normal', 'urgent'].map((queueId, index) => ({
    queueId, createdAt: new Date(index * 1000).toISOString(), urgent: queueId === 'urgent', state: 'waiting',
  } as FieldUpload));
  expect([...files].reverse().sort(compareFieldUploads).map(item => item.queueId)).toEqual(['urgent', 'long', 'normal']);
});

const state = vi.hoisted(() => ({
  database: 'previous-db',
  list: vi.fn(),
  claim: vi.fn(),
  discard: vi.fn(async () => {}),
  finish: vi.fn(),
  user: 'reporter',
  stationId: 'north',
}));
vi.mock('../../src/services/http', () => ({
  ApiError: Error,
  apiFetch: vi.fn(async (url: string) => url.endsWith('/health')
    ? { dbId: state.database } : { user: { id: state.user, stationId: state.stationId } }),
}));
vi.mock('../../src/services/authClient', () => ({
  authClient: { getSession: () => ({ user: { id: state.user } }) },
}));
vi.mock('../../src/services/dataStore', () => ({ dataStore: {} }));
vi.mock('../../src/services/fieldUploadStore', () => ({
  listFieldUploads: state.list,
  claimFieldUpload: state.claim,
  changeClaimedFieldUpload: state.finish,
  releaseFieldUploadClaim: vi.fn(),
}));
vi.mock('../../src/services/mediaUpload', () => ({ discardQueuedMedia: state.discard }));
vi.mock('../../src/services/storageClient', () => ({ storageClient: {} }));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('verifies the reopened session before reading its queue when the database changed under the same account', async () => {
  vi.useFakeTimers();
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('BroadcastChannel', undefined);

  const cancelled = { userId: 'reporter', dbId: 'current-db', stationId: 'south', queueId: 'same-id', state: 'cancelled' };
  const previous = await verifyFieldScope('reporter');
  expect(previous.stationId).toBe('north');
  state.stationId = 'south';
  state.database = cancelled.dbId;
  let pending = true;
  state.finish.mockImplementation(async () => { pending = false; return null; });
  state.list.mockImplementation(async (scope: typeof cancelled) =>
    pending && scope.dbId === cancelled.dbId && scope.userId === cancelled.userId && scope.stationId === cancelled.stationId ? [cancelled] : []);
  state.claim.mockImplementation(async (entry: typeof cancelled) => ({ entry, token: 'scope-test' }));

  const stop = startFieldUploads('reporter');
  try {
    await vi.runAllTimersAsync();
    expect(state.list).not.toHaveBeenCalledWith(previous);
    expect(state.list).toHaveBeenCalledWith({ userId: 'reporter', dbId: 'current-db', stationId: 'south' });
    expect(state.claim).toHaveBeenCalledExactlyOnceWith(cancelled, false);
    expect(state.discard).toHaveBeenCalledExactlyOnceWith(cancelled, expect.any(AbortSignal));
  } finally {
    stop();
  }
});
