/** Team comments on stories, episodes, segments, coverage files, tasks and cards, with @mentions. */
export interface CommentTarget {
  kind: 'news' | 'episode' | 'segment' | 'story' | 'bulletinStory' | 'task' | 'card';
  id: string;
  /** For segments: the episode that holds them. */
  episodeId?: string;
  title: string;
}

export interface TeamComment {
  id: string;
  target: CommentTarget;
  text: string;
  mentions: string[];
  authorId: string;
  authorName: string;
  createdAt: string;
  threadId?: string;
  /** Reporter addendum, stored independently of the editor's working copy. */
  fieldUpdate?: { title: string; locationName: string; mediaIds: string[]; eventAt?: string; correction?: boolean };
}

export const targetKey = (t: Pick<CommentTarget, 'kind' | 'id'>) => `${t.kind}:${t.id}`;

const COMMENT_TARGET_KINDS = ['news', 'episode', 'segment', 'story', 'bulletinStory', 'task', 'card'] as const;

export function commentError(c: any): string | null {
  if (!c?.target || !COMMENT_TARGET_KINDS.includes(c.target.kind) || typeof c.target.id !== 'string' || !c.target.id.trim()) return 'موضع التعليق غير صالح';
  if (typeof c.text !== 'string' || !c.text.trim() || (!c.fieldUpdate && c.text.length > 2000)) return 'نص التعليق غير صالح';
  if (c.fieldUpdate !== undefined) {
    const u = c.fieldUpdate;
    if (!u || c.target.kind !== 'news' || c.threadId || c.mentions?.length ||
      (u.eventAt !== undefined && (typeof u.eventAt !== 'string' || !Number.isFinite(Date.parse(u.eventAt)))) ||
      (u.correction !== undefined && typeof u.correction !== 'boolean') ||
      typeof u.title !== 'string' || !u.title.trim() || u.title.length > 200 ||
      typeof u.locationName !== 'string' || u.locationName.length > 120 ||
      !Array.isArray(u.mediaIds) || u.mediaIds.length > 100 || u.mediaIds.some((id: unknown) => typeof id !== 'string' || !id || id.length > 200)) {
      return 'بيانات التحديث الميداني غير صالحة';
    }
  }
  if (c.mentions !== undefined && (!Array.isArray(c.mentions) || c.mentions.length > 20)) return 'الإشارات غير صالحة';
  return null;
}

export function orderedUpdates(comments: TeamComment[]) {
  const at = (c: TeamComment) => Date.parse(c.fieldUpdate?.eventAt || c.createdAt);
  return [...new Map(comments.filter(c => c.fieldUpdate).map(c => [c.id, c])).values()]
    .sort((a, b) => at(a) - at(b) || a.id.localeCompare(b.id));
}
export function sameFieldUpdate(saved: TeamComment, next: TeamComment, actorId: string) {
  return !!saved.fieldUpdate && !!next.fieldUpdate && saved.authorId === actorId &&
    saved.target.kind === 'news' && next.target?.kind === 'news' && saved.target.id === next.target.id &&
    saved.text === next.text && saved.fieldUpdate.title === next.fieldUpdate.title &&
    saved.fieldUpdate.locationName === next.fieldUpdate.locationName &&
    saved.fieldUpdate.eventAt === next.fieldUpdate.eventAt && saved.fieldUpdate.correction === next.fieldUpdate.correction &&
    JSON.stringify(saved.fieldUpdate.mediaIds) === JSON.stringify(next.fieldUpdate.mediaIds);
}

/** Where a notification about a comment should take the reader. */
export function commentLink(t: CommentTarget): string {
  if (t.kind === 'news') return `/news/${t.id}`;
  if (t.kind === 'episode') return `/episodes/${t.id}`;
  if (t.kind === 'segment') return `/episodes/${t.episodeId || ''}`;
  if (t.kind === 'bulletinStory') return '/bulletins';
  if (t.kind === 'task') return `/tasks/${encodeURIComponent(t.id)}`;
  if (t.kind === 'card') return `/cards/${encodeURIComponent(t.id)}`;
  return '/stories';
}
