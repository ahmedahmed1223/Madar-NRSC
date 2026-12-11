import { fetchProviderMetadata, providerMetadataHeaders } from './aiProviderConnectionCheck';
import { formatAiMoney, parseAiMoney } from './aiUsageMoney';

const creditsUrl = 'https://openrouter.ai/api/v1/credits';
const provider = 'openrouter' as const;
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function parseProviderCredits(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) return null;
  return parseAiMoney(String(value)) ?? parseAiMoney(value.toFixed(12));
}

/** Reads account-level OpenRouter billing metadata with a reviewed management reference. */
export async function readOpenRouterCredits(secret: string) {
  const metadata = await fetchProviderMetadata(creditsUrl, providerMetadataHeaders(provider, secret));
  if (metadata.state !== 'received') return { provider, state: metadata.state };
  const account = object(metadata.body) && object(metadata.body.data) ? metadata.body.data : undefined;
  const purchased = parseProviderCredits(account?.total_credits);
  const used = parseProviderCredits(account?.total_usage);
  if (purchased === null || used === null) return { provider, state: 'unavailable' as const };
  const remaining = purchased - used;
  return {
    provider,
    state: 'available' as const,
    currency: 'USD' as const,
    purchased: formatAiMoney(purchased),
    used: formatAiMoney(used),
    remaining: remaining < 0 ? '-' + formatAiMoney(-remaining) : formatAiMoney(remaining),
  };
}
