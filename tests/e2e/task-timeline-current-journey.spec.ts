import { expect, test, type APIRequestContext } from '@playwright/test';
import { taskTimeline } from '../../src/shared/taskTimeline';
import type { EditorialTask } from '../../src/types';
import { signIn } from './helpers';

const csrf = { 'X-NRCS-Client': 'web' };

type Row<T> = { id: string; v: number; d: T };
async function upsert<T>(
  request: APIRequestContext, c: 'tasks' | 'settings', id: string, d: object, baseV?: number,
): Promise<Row<T>> {
  const response = await request.post('/api/v1/data/sync', {
    headers: csrf, data: { ops: [{ c, op: 'upsert', id, d, baseV }] },
  });
  expect(response.ok()).toBe(true);
  const { results: [result] } = await response.json();
  expect(result.ok, result.message).toBe(true);
  return result.row;
}

test('a freshly opened task drawer reconciles receipt through return and approval with durable server history', async ({ browser }, testInfo) => {
  const manager = await signIn(browser, 'admin@akhbar.tv');
  const employee = await signIn(browser, 'journalist@akhbar.tv');
  try {
    const managerApi = manager.page.request;
    const employeeApi = employee.page.request;
    const { user: supervisor } = await (await managerApi.get('/api/v1/auth/me')).json();
    const { user: journalist } = await (await employeeApi.get('/api/v1/auth/me')).json();
    const { collections: { settings: [settings] } } = await (await managerApi.get('/api/v1/data')).json();
    await upsert(managerApi, 'settings', settings.id, {
      ...settings.d, taskWorkflow: { ...settings.d.taskWorkflow, allowSelfClaim: true },
    }, settings.v);

    const id = 't03-drawer-server-timeline-' + testInfo.repeatEachIndex;
    const title = 'متابعة التصريح الميداني ' + testInfo.repeatEachIndex;
    const blocked = 'لم يصل تسجيل المقابلة';
    const returned = 'يرجى إضافة مصدر التصريح';
    const output = { id: 't03-fixture-output', kind: 'link', name: 'المخرج المراجع', url: 'https://t03.invalid/output' };
    const earlier = Date.now();
    let row = await upsert<EditorialTask>(managerApi, 'tasks', id, {
      id, title, status: 'TODO', priority: 'NORMAL', departmentId: journalist.departmentId,
    });
    const move = async (api: APIRequestContext, patch: Partial<EditorialTask>) => {
      row = await upsert<EditorialTask>(api, 'tasks', id, { ...row.d, ...patch }, row.v);
    };
    await move(employeeApi, { assigneeId: journalist.id });
    await move(employeeApi, { status: 'IN_PROGRESS' });
    await move(employeeApi, { status: 'BLOCKED', blockedReason: blocked });
    await move(employeeApi, {
      status: 'IN_REVIEW', deliveryNote: 'وصل التسجيل وجُهز المخرج',
      deliverables: [{ ...output, kind: 'link', addedAt: '2000-01-01T00:00:00.000Z' }],
    });
    await move(managerApi, { status: 'IN_PROGRESS', historyReason: returned });
    await move(employeeApi, { status: 'IN_REVIEW' });
    await move(managerApi, { status: 'COMPLETED' });

    const { dbId } = await (await managerApi.get('/api/v1/data')).json();
    const ref = await managerApi.post('/api/v1/data/references', {
      headers: csrf, data: { collection: 'tasks', ids: [id], scope: { userId: supervisor.id, dbId } },
    });
    expect(ref.ok()).toBe(true);
    const { rows: [durable] } = await ref.json() as { rows: Row<EditorialTask>[] };
    expect(durable.v).toBe(row.v);
    expect(durable.d.status).toBe('COMPLETED');
    expect(durable.d.assigneeId).toBe(journalist.id);
    const events = taskTimeline(durable.d);
    const journey = [
      ['approved', 'اعتماد وإغلاق', supervisor],
      ['submitted', 'تسليم للمراجعة', journalist],
      ['returned', 'إرجاع للتعديل', supervisor],
      ['submitted', 'تسليم للمراجعة', journalist],
      ['blocked', 'تعطّل التنفيذ', journalist],
      ['started', 'بدء التنفيذ', journalist],
      ['claimed', 'استلام المهمة', journalist],
      ['created', 'أُنشئت المهمة', supervisor],
    ] as const;
    const durableJourney = events.filter(event => journey.some(([key]) => key === event.event));
    expect(durableJourney.map(event => [event.event, event.byId, event.byName]))
      .toEqual(journey.map(([key, , person]) => [key, person.id, person.fullName]));
    const later = Date.now();
    expect(durableJourney.every(({ time }) => time >= earlier && time <= later)).toBe(true);
    expect(events.map(event => event.time)).toEqual(events.map(event => event.time).sort((a, b) => b - a));

    await manager.page.goto('/tasks/' + id);
    await manager.page.getByRole('button', { name: 'التفاصيل والتسليم: ' + title, exact: true }).click({ timeout: 10_000 });
    const summary = manager.page.locator('summary[aria-label="الخط الزمني للمهمة"]');
    await expect(summary).toBeVisible();
    await summary.click();
    const items = manager.page.getByRole('list', { name: 'أحداث المهمة', exact: true }).getByRole('listitem');
    await expect(items).toHaveCount(events.length);
    for (const [index, event] of events.entries()) {
      const item = items.nth(index);
      await expect(item.locator('time')).toHaveAttribute('datetime', event.at);
      const actorAndTime = item.locator('p').filter({ has: manager.page.locator('time') });
      expect(event.byName).toBeTruthy();
      await expect(actorAndTime.getByText(event.byName!, { exact: true })).toBeVisible();
      const semantic = journey.find(([key]) => key === event.event);
      if (semantic) await expect(item.getByText(semantic[1], { exact: true })).toBeVisible();
      if (event.event === 'returned') await expect(item).toContainText(returned);
      if (event.event === 'blocked') await expect(item).toContainText(blocked);
      if (event.event === 'approved' || event.event === 'submitted') {
        await expect(item.getByRole('link', { name: output.name, exact: true })).toHaveAttribute('href', output.url);
      }
    }
    expect([...manager.errors, ...employee.errors]).toEqual([]);
  } finally {
    await employee.close();
    await manager.close();
  }
});
