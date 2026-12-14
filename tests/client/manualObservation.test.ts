import { afterEach, expect, it, vi } from 'vitest';
import { addManualObservation } from '../../src/services/newsReview';
import { apiService } from '../../src/services/api';
import { dataStore } from '../../src/services/dataStore';
import { RbacService } from '../../src/services/rbacService';
import type { NewsSource, User } from '../../src/types';

afterEach(() => vi.restoreAllMocks());

it('stores only explicitly selected channel IDs and distinguishes free text from legacy observations', () => {
  const source = { id: 'source-one', name: 'المكتب', monitorTransport: 'telegram', feedUrl: 'https://t.me/newsdesk' } as NewsSource;
  const actor = { id: 'writer', fullName: 'محرر' } as User;
  vi.spyOn(RbacService, 'hasPermission').mockReturnValue(true);
  vi.spyOn(apiService, 'getSources').mockReturnValue([source]);
  vi.spyOn(dataStore, 'get').mockReturnValue([]);
  const write = vi.spyOn(dataStore, 'set').mockImplementation(() => undefined);
  const manual = { sourceName: source.name, medium: 'SOCIAL' as const, publishedAt: new Date().toISOString(), title: 'خبر جديد', summary: '' };
  addManualObservation({ ...manual, observedSourceId: source.id }, actor);
  addManualObservation(manual, actor);
  expect(write.mock.calls[0][1]).toMatchObject([{ sourceId: 'manual', observedSourceId: source.id }]);
  expect(write.mock.calls[1][1]).toMatchObject([{ sourceId: 'manual', observedSourceId: null }]);
  expect(() => addManualObservation({ ...manual, observedSourceId: 'missing' }, actor)).toThrow(/قناة الرصد/);
  expect(write).toHaveBeenCalledTimes(2);
});
