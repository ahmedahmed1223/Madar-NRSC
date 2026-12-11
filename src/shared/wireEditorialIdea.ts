export interface WireIdeaScope {
  userId: string;
  dbId: string;
  stationId: string | null;
}

export interface WireIdeaReceipt {
  ideaKind: 'follow-up';
  wireId: string;
  sourceVersion: number;
  draftId: string;
  path: string;
  createdAt: string;
}

export interface WireIdeaReview {
  kind: 'follow-up';
  scope: WireIdeaScope;
  sourceVersion: number;
  canAccept: boolean;
  source: { id: string; title: string; name: string; path: string };
  title: string;
  reason: string;
  question: string;
  receipt?: WireIdeaReceipt;
}
