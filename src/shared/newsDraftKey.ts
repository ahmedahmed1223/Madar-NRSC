/** A new workspace editor owns its own draft; opening it never adopts the legacy draft implicitly. */
export function newsDraftKey(userId: string, newsId?: string, workspaceDraftId?: string, databaseId?: string): string {
  if (newsId && databaseId) return 'nrcs_record_draft:' + JSON.stringify([databaseId, userId, newsId]);
  if (newsId || !workspaceDraftId) return `nrcs_draft_${userId}_${newsId || 'new'}`;
  return `nrcs_workspace_draft:${encodeURIComponent(userId)}:${encodeURIComponent(workspaceDraftId)}`;
}
