import { describe, expect, it, vi } from 'vitest';
import { createAiDispatchGate, withAiAttemptSettlement } from '../../src/server/aiWorkspace/attemptGateway';

const errorSet = {
  connectionChanged: () => new Error('connection-changed'),
  policyChanged: () => new Error('policy-changed'),
  accessChanged: () => new Error('access-changed'),
  evidenceChanged: () => new Error('evidence-changed'),
  costUnverified: () => new Error('cost-unverified'),
};

function gateFor(overrides: Record<string, unknown> = {}) {
  const start = vi.fn(async (credential: string) => `sent:${credential}`);
  const transaction = <T>(work: () => T): T => work();
  const gate = createAiDispatchGate({
    transaction,
    policyCurrent: () => true,
    actorForDispatch: () => ({ role: 'EDITOR' }),
    roleOf: (actor: { role: string }) => actor.role,
    expectedRole: () => 'EDITOR',
    evidenceCurrent: () => true,
    canDispatchMonetary: () => true,
    errors: errorSet,
    ...overrides,
  });
  return { gate, start };
}

describe('AI attempt gateway dispatch boundary', () => {
  it('rechecks the connection, policy, actor, evidence and cost before the first provider bytes', async () => {
    const checks: string[] = [];
    const { gate, start } = gateFor({
      transaction: <T>(work: () => T) => { checks.push('transaction'); return work(); },
      policyCurrent: (hold: boolean) => { checks.push(`policy:${hold}`); return true; },
      actorForDispatch: (hold: boolean) => { checks.push(`actor:${hold}`); return { role: 'EDITOR' }; },
      evidenceCurrent: () => { checks.push('evidence'); return true; },
      canDispatchMonetary: () => { checks.push('cost'); return true; },
    });

    await expect(gate(start, 'server-secret', () => { checks.push('connection'); return true; })).resolves.toBe('sent:server-secret');
    expect(checks).toEqual(['transaction', 'connection', 'policy:true', 'actor:true', 'evidence', 'cost']);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['connection', 'connection-changed', () => false],
    ['policy', 'policy-changed', undefined],
    ['actor', 'access-changed', undefined],
    ['role', 'access-changed', undefined],
    ['evidence', 'evidence-changed', undefined],
    ['cost', 'cost-unverified', undefined],
  ] as const)('does not dispatch when the %s check fails', async (_name, code, connection) => {
    const overrides: Record<string, unknown> = {
      policyCurrent: () => true,
      actorForDispatch: () => ({ role: 'EDITOR' }),
      roleOf: (actor: { role: string }) => actor.role,
      evidenceCurrent: () => true,
      canDispatchMonetary: () => true,
    };
    if (_name === 'policy') overrides.policyCurrent = () => false;
    if (_name === 'actor') overrides.actorForDispatch = () => undefined;
    if (_name === 'role') overrides.actorForDispatch = () => ({ role: 'VIEWER' });
    if (_name === 'evidence') overrides.evidenceCurrent = () => false;
    if (_name === 'cost') overrides.canDispatchMonetary = () => false;
    const { gate, start } = gateFor(overrides);
    await expect(Promise.resolve().then(() => gate(start, 'server-secret', connection ?? (() => true)))).rejects.toThrow(code);
    expect(start).not.toHaveBeenCalled();
  });

  it('settles one successful result with its valid-empty classification', async () => {
    const finish = vi.fn(async () => {});
    await expect(withAiAttemptSettlement({ finish }, async () => ({ suggestions: [] }), result => result.suggestions.length === 0))
      .resolves.toEqual({ suggestions: [] });
    expect(finish).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledWith({ success: true, empty: true });
  });

  it('settles provider failures and rethrows the original error', async () => {
    const failure = new Error('synthetic upstream failure');
    const finish = vi.fn(async () => {});
    await expect(withAiAttemptSettlement({ finish }, async () => { throw failure; })).rejects.toBe(failure);
    expect(finish).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledWith({ success: false, error: failure });
  });
});
