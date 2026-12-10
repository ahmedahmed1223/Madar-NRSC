import { ENTITY_ID_PATTERN, SINGLETON_ID, type CollectionName, type EntityRow } from '../shared/collections';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { canRead, stationBindingVisible } from './policy';

export function coverageRecordAccess(db: NewsroomDatabase, auth: AuthContext) {
  const settings = db.getRow('settings', SINGLETON_ID)?.d;
  const lookup = (collection: CollectionName, id: string) =>
    collection === 'settings' && id === SINGLETON_ID ? settings : db.getRow(collection, id)?.d;
  return {
    settings,
    canRead: (collection: 'stories' | 'news' | 'wires' | 'sources' | 'programs' | 'episodes', row: EntityRow | null): row is EntityRow =>
      !!row && !row.deleted && !row.d?.deletedAt &&
      stationBindingVisible(auth, row.d?.stationId, settings) && canRead(auth, collection, row.d, lookup),
  };
}

export function coverageLinkedArticle(db: NewsroomDatabase, access: ReturnType<typeof coverageRecordAccess>, storyId: string, articleId: string) {
  const article = db.getRow('news', articleId);
  return access.canRead('news', article) && article.d?.storyId === storyId ? article : undefined;
}

export function coverageWireForArticle(db: NewsroomDatabase, access: ReturnType<typeof coverageRecordAccess>, article: { wireId?: unknown }) {
  const wire = typeof article.wireId === 'string' && ENTITY_ID_PATTERN.test(article.wireId) ? db.getRow('wires', article.wireId) : null;
  return access.canRead('wires', wire) ? wire : undefined;
}
