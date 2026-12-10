import { SINGLETON_ID, type CollectionName, type EntityRow } from '../shared/collections';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { canRead, stationBindingVisible } from './policy';

export function coverageRecordAccess(db: NewsroomDatabase, auth: AuthContext) {
  const settings = db.getRow('settings', SINGLETON_ID)?.d;
  const lookup = (collection: CollectionName, id: string) =>
    collection === 'settings' && id === SINGLETON_ID ? settings : db.getRow(collection, id)?.d;
  return {
    settings,
    canRead: (collection: 'stories' | 'news' | 'wires' | 'sources', row: EntityRow | null): row is EntityRow =>
      !!row && !row.deleted && !row.d?.deletedAt &&
      stationBindingVisible(auth, row.d?.stationId, settings) && canRead(auth, collection, row.d, lookup),
  };
}
