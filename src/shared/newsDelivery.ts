export const publicationSites = { aqsa: 'أقصى نت', plus: 'أقصى نت بلس' } as const;
export type PublicationSite = keyof typeof publicationSites;
export const placements = { home: 'الرئيسية', breaking: 'شريط العاجل', dossier: 'ملف خاص', coverage: 'تغطية' } as const;
export type DeliveryMode = 'draft' | 'publish';
export type NewsReceipt = {
  state: 'sending' | 'uncertain' | 'draft' | 'published';
  attempts: number;
  at: number;
  url?: string;
  positions?: (keyof typeof placements)[];
};
export interface NewsDeliveryOptions {
  version: number;
  updatedAt: string;
  approvalRequired?: boolean;
  canApprove?: boolean;
  blockedReason?: string;
  sites: { id: PublicationSite; modes: Partial<Record<DeliveryMode, NewsReceipt | null>> }[];
}
