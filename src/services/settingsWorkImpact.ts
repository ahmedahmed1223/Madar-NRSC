import { apiFetch } from './http';
import type { SettingsWorkImpact } from '../shared/settingsWorkImpact';

export function readSettingsWorkImpact() {
  return apiFetch<SettingsWorkImpact>('/api/v1/settings/work-impact', { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
}
