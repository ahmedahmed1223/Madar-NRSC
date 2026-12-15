import { createAiBudget } from '../aiBudget';
import { prepareCopilotAccounting } from '../aiCopilotAccounting';
import { hasAiMonetaryBudgets } from '../aiMonetaryBudget';
import type { AppConfig } from '../config';
import type { NewsroomDatabase } from '../db';

export type AiAttemptFinish =
  | { success: true; empty: boolean }
  | { success: false; error: unknown };

export interface AiAttemptAccounting {
  finish(result: AiAttemptFinish): Promise<void>;
}

/** Keeps terminal attempt accounting paired with the exact generation outcome. */
export async function withAiAttemptSettlement<T>(
  accounting: AiAttemptAccounting | undefined,
  generate: () => Promise<T>,
  isEmpty: (value: T) => boolean = () => false,
): Promise<T> {
  let value: T;
  try {
    value = await generate();
  } catch (error) {
    await accounting?.finish({ success: false, error });
    throw error;
  }
  await accounting?.finish({ success: true, empty: isEmpty(value) });
  return value;
}

type AdmissionOptions = Omit<NonNullable<Parameters<ReturnType<typeof createAiBudget>['take']>[2]>,
  'recordAdmission' | 'reserveMonetary'>;

/** Provider billing is an explicit exception to web's default price requirement only.
 * Neither an enforced zero limit nor a requirement for known prices may be weakened. */
export function providerManagedWebSearch(config: AppConfig) {
  const { aiUsage } = config;
  return config.aiProviderManagedWebSearch === true && config.aiPersonalUsageSummaryEnabled &&
    !aiUsage.requireKnownAttemptCost && !hasAiMonetaryBudgets(aiUsage.monetaryBudgets);
}

/** A shared admission and accounting path for editor actions and the general assistant. */
export function prepareAiAttemptRuntime(db: NewsroomDatabase, config: AppConfig,
  identity: Parameters<typeof prepareCopilotAccounting>[1], options: { webSearch?: boolean } = {},
) {
  const usage = options.webSearch && !providerManagedWebSearch(config)
    ? { ...config.aiUsage, requireKnownAttemptCost: true } : config.aiUsage;
  const requiresCostBound = usage.requireKnownAttemptCost || hasAiMonetaryBudgets(usage.monetaryBudgets);
  const accounting = config.aiPersonalUsageSummaryEnabled || requiresCostBound
    ? prepareCopilotAccounting(db, identity, config.aiUsageTextTariffs, usage.monetaryBudgets, options)
    : undefined;
  const budget = createAiBudget(db, usage);
  return {
    accounting,
    take: (role: string, options: AdmissionOptions) => budget.take(identity.actorId, role, {
      ...options, recordAdmission: accounting?.reserve, reserveMonetary: accounting?.reserveMonetary,
    }),
    canDispatchMonetary: () => !requiresCostBound || accounting?.canDispatchMonetary() === true,
  };
}

/** On-host model execution incurs no provider API charge. Request quotas and usage facts still apply. */
export function prepareLocalAiAttemptRuntime(db: NewsroomDatabase, config: AppConfig, identity: Parameters<typeof prepareCopilotAccounting>[1]) {
  const accounting = config.aiPersonalUsageSummaryEnabled ? prepareCopilotAccounting(db, identity, []) : undefined;
  const budget = createAiBudget(db, { ...config.aiUsage, requireKnownAttemptCost: false, monetaryBudgets: {} });
  return {
    accounting,
    canDispatchMonetary: () => false,
    take: (role: string, options: AdmissionOptions) => budget.take(identity.actorId, role, {
      ...options, recordAdmission: accounting?.reserve,
    }),
  };
}

export interface AiDispatchErrors {
  connectionChanged(): Error;
  policyChanged(): Error;
  accessChanged(): Error;
  evidenceChanged(): Error;
  costUnverified(): Error;
}

export interface AiDispatchGate<TActor> {
  transaction<T>(work: () => T): T;
  policyCurrent(hold: true): boolean;
  actorForDispatch(hold: true): TActor | undefined;
  roleOf(actor: TActor): string;
  expectedRole(): string | undefined;
  evidenceCurrent(actor: TActor): boolean;
  canDispatchMonetary(): boolean;
  onDispatched?: () => void;
  errors: AiDispatchErrors;
}

/** Final fail-closed check immediately before a provider transport starts. */
export function createAiDispatchGate<TActor>(checks: AiDispatchGate<TActor>) {
  return function startAuthorized<T>(
    start: (credential: string) => Promise<T>,
    credential: string,
    connectionCurrent: () => boolean,
  ): Promise<T> {
    return checks.transaction(() => {
      if (!connectionCurrent()) throw checks.errors.connectionChanged();
      if (!checks.policyCurrent(true)) throw checks.errors.policyChanged();
      const actor = checks.actorForDispatch(true);
      const expectedRole = checks.expectedRole();
      if (!actor || expectedRole === undefined || checks.roleOf(actor) !== expectedRole) throw checks.errors.accessChanged();
      if (!checks.evidenceCurrent(actor)) throw checks.errors.evidenceChanged();
      if (!checks.canDispatchMonetary()) throw checks.errors.costUnverified();
      checks.onDispatched?.();
      const response = start(credential);
      // The gate returns the original promise; avoid a transient unhandled rejection if the
      // caller unwinds its transaction before it attaches its own rejection handler.
      void response.catch(() => {});
      return { response };
    }).response;
  };
}
