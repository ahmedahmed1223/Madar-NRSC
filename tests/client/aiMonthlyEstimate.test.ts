import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { AiEstimateFields, AiFinOpsFields, estimateError, webSearchNotice } from '../../src/components/settings/AiFinOpsFields';
import { defaultAiFinOpsPolicy, type AiFinOpsDashboard } from '../../src/shared/aiFinOps';

const policy = { finOps: defaultAiFinOpsPolicy, meteringEnabled: true, monetaryBudgets: {}, requireKnownAttemptCost: false };
const optedIn = { ...policy, finOps: { ...policy.finOps, providerManagedWebSearch: true } };
const render = (preferences: Parameters<typeof AiEstimateFields>[0]['preferences'], dashboard?: AiFinOpsDashboard) => {
  const onChange = vi.fn();
  const html = renderToStaticMarkup(createElement(AiEstimateFields, { preferences, dashboard, onChange }));
  expect(onChange).not.toHaveBeenCalled();
  return html;
};

it('keeps the suggested amount and the search permission opt-in independent', () => {
  const initial = render(policy);
  expect(initial).toContain('placeholder="10"');
  expect(initial).not.toContain('value="10"');
  expect(initial).not.toContain('checked=""');
  const goal = { ...policy, finOps: { ...policy.finOps, monthlyEstimateUsd: '100' } };
  expect(render(goal)).toContain('value="100"');
  expect(render(goal)).not.toContain('checked=""');
  expect(webSearchNotice(goal)).toBe('');
  expect(render(optedIn)).toContain('checked=""');
  expect(webSearchNotice(optedIn)).toContain('دون تعرفة');
  expect(webSearchNotice(optedIn)).toContain('رسوم');
});

it('explains metering requirements without automatically enabling recording or losing an existing draft', () => {
  const initial = render({ ...policy, meteringEnabled: false });
  expect(initial.match(/disabled=""/g)).toHaveLength(2);
  expect(initial).toContain('تسجيل الاستهلاك');
  const draft = { ...optedIn, meteringEnabled: false, finOps: { ...optedIn.finOps, monthlyEstimateUsd: '20' } };
  expect(render(draft)).toContain('value="20"');
  expect(render(draft)).not.toContain('disabled=""');
  expect(estimateError(draft)).toContain('تسجيل الاستهلاك');
  expect(estimateError({ ...optedIn, meteringEnabled: false })).toContain('تسجيل الاستهلاك');
  expect(estimateError({ ...policy, finOps: { ...policy.finOps, monthlyEstimateUsd: '0' } })).toContain('موجب');
  expect(estimateError({ ...policy, finOps: { ...policy.finOps, monthlyEstimateUsd: '0.50' } })).toBe('');
});

it('warns that an enforced cap, including zero, or a pricing requirement retains priority', () => {
  for (const overrides of [{ monetaryBudgets: { USD: { daily: '0' } } }, { monetaryBudgets: { USD: { monthly: '25' } } },
    { requireKnownAttemptCost: true }]) {
    const notice = webSearchNotice({ ...optedIn, ...overrides });
    expect(notice).toContain('الأولوية');
    expect(render({ ...optedIn, ...overrides })).toContain(notice);
  }
});

it('identifies saved targets, partial totals, unknown costs and soft alerts separately from enforced alerts', () => {
  const resetsAt = '2026-12-01T00:00:00.000Z';
  const dashboard: AiFinOpsDashboard = {
    retentionDays: 90, retentionFloor: null, spendStatus: 'available', forecasts: [],
    monthlyEstimate: { target: '95', known: '76.75', unknown: 3, incomplete: true, resetsAt },
    alerts: [
      { id: 'estimate', source: 'monthly-estimate', currency: 'USD', period: 'monthly', threshold: 80, used: '76.75', resetsAt },
      { id: 'cap', currency: 'USD', period: 'daily', threshold: 90, used: '9', resetsAt },
    ],
  };
  const html = render({ ...policy, finOps: { ...policy.finOps, monthlyEstimateUsd: '100' } }, dashboard);
  expect(html).toContain('95 USD');
  expect(html).toContain('76.75 USD');
  expect(html).toContain((3).toLocaleString('ar'));
  expect(html).toContain('غير مكتمل');
  expect(html).toContain('UTC');
  const alerts = renderToStaticMarkup(createElement(AiFinOpsFields, { value: policy.finOps, dashboard, onChange: vi.fn() }));
  expect(alerts).toContain('من التقدير الشهري');
  expect(alerts).toContain('من حد الميزانية اليومي');
});
