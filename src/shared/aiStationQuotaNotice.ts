/** An active request-count warning for the signed-in account's station. */
export interface AiStationQuotaNotice {
  period: 'daily' | 'monthly';
  resetsAt: string;
}
