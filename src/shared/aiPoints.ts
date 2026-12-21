/** Admission weights are based on server-selected operations, never on a client-supplied price. */
export function aiAttemptPoints(feature?: string) {
  switch (feature) {
    case 'VOICE_TRANSCRIBE':
    case 'IMAGE': return 10;
    case 'ATTACHMENT': return 2;
    default: return 1;
  }
}

export type AiPointLimits = { daily?: number; monthly?: number };
export type AiPointBalance = Record<keyof AiPointLimits, {
  used: number;
  limit: number | null;
  remaining: number | null;
  resetsAt: string;
}>;
