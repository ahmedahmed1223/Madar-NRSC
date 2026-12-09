import { expect, test, request, type APIRequestContext } from '@playwright/test';
import { DEMO_PASSWORD, signIn } from './helpers';

for (const width of [390, 1440]) test(`offers and explicitly accepts a single handover task at ${width}px`, async ({ browser, baseURL }, testInfo) => {
  test.skip(process.env.MADAR_HANDOVER_TASK_TRANSFER !== '1', 'Run the isolated opt-in fixture with MADAR_HANDOVER_TASK_TRANSFER=1.');
  test.setTimeout(75_000);
  const issuer = await signIn(browser, 'admin@akhbar.tv', { viewport: { width, height: 900 } });
  const source = await request.newContext({ baseURL });
  const sibling = await request.newContext({ baseURL });
  let recipient: Awaited<ReturnType<typeof signIn>> | undefined;
  const csrf = { 'X-NRCS-Client': 'web' };
  const post = (client: APIRequestContext, path: string, data: object) => client.post(path, { headers: csrf, data });
  const id = `t08-ui-handover-${width}`;
  const taskId = `t08-ui-task-${width}`;
  const taskTitle = `إعداد الخبر ${width}`;
  const publicationTitle = `تسليم اختبار ${width}`;
  try {
    for (const [client, email] of [[source, 'journalist@akhbar.tv'], [sibling, 'editor@akhbar.tv']] as const) {
      expect((await post(client, '/api/v1/auth/login', { email, password: DEMO_PASSWORD })).ok()).toBe(true);
    }
    const data = await (await issuer.page.request.get('/api/v1/data')).json();
    const save = async (ops: object[]) => {
      const result = await (await post(issuer.page.request, '/api/v1/data/sync', { ops })).json();
      for (const op of result.results) expect(op, JSON.stringify(op)).toMatchObject({ ok: true });
      return result;
    };
    const users = [['usr-1', 'gaza'], ['usr-3', 'gaza'], ['usr-6', 'gaza'], ['usr-2', 'beirut']];
    const now = Date.now();
    const hour = new Date(now).getUTCHours();
    const shift = hour >= 6 && hour < 14 ? 'MORNING' : hour >= 14 && hour < 22 ? 'EVENING' : 'NIGHT';
    const earlierDay = new Date(now - 86_400_000).toISOString().slice(0, 10);
    const date = hour < 6 ? earlierDay : new Date(now).toISOString().slice(0, 10);
    const sourceDate = shift === 'MORNING' ? earlierDay : date;
    const sourceShift = shift === 'MORNING' ? 'NIGHT' : shift === 'EVENING' ? 'MORNING' : 'EVENING';
    const settings = data.collections.settings[0];
    await save([{ c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: { ...settings.d, defaultTimezone: 'UTC' } },
      ...users.map(([id, stationId]) => {
        const row = data.collections.users.find((r: any) => r.id === id);
        return { c: 'users', id, op: 'upsert', baseV: row.v, d: { ...row.d, stationId, departmentId: 'newsroom',
          ...(id === 'usr-6' ? { role: 'JOURNALIST', customPermissions: ['handover.view', '!tasks.create_assign'] } : {}) } };
      })]);
    await save([taskId, taskId + '-other'].map((task, n) => ({ c: 'tasks', id: task, op: 'upsert', d: {
      id: task, title: n ? 'مهمة لم تُعرض ' + width : taskTitle, assigneeId: 'usr-3', stationId: 'gaza', departmentId: 'newsroom',
      dueDate: new Date(now + 60 * 60_000).toISOString(), reminderOptions: { overdue: true }, status: 'TODO', priority: 'NORMAL',
    } })));
    const rosterOps = ['usr-6', 'usr-2'].flatMap(userId => {
      const rosterId = `${date}:newsroom:${shift}:${userId}`;
      if (data.collections.roster.some((entry: { id: string }) => entry.id === rosterId)) return [];
      return [{ c: 'roster', id: rosterId, op: 'upsert', d: { id: rosterId, userId, userName: 'عضو في الوردية', date, departmentId: 'newsroom', shift } }];
    });
    if (rosterOps.length) await save(rosterOps);
    const draft = await post(source, '/api/v1/shift-handovers', { id, schemaVersion: 1, departmentId: 'newsroom', sourceDate,
      sourceShift, recipientDate: date, recipientShift: shift, title: publicationTitle, note: '',
      references: [taskId, taskId + '-other'].map(id => ({ id, collection: 'tasks', note: '' })) });
    expect(draft.ok(), await draft.text()).toBe(true);
    const published = await post(source, '/api/v1/shift-handovers/' + id + '/publish', { baseV: (await draft.json()).row.v });
    expect(published.ok(), await published.text()).toBe(true);
    const open = async (session: typeof issuer) => {
      await session.page.goto('/roster?tab=handover');
      await session.page.getByRole('button', { name: publicationTitle, exact: true }).click();
      return session.page.getByRole('region', { name: 'مسؤولية المهام' });
    };
    const authorPanel = await open(issuer);
    await expect(authorPanel).toBeVisible();
    await authorPanel.getByLabel('المهمة', { exact: true }).selectOption(taskId);
    await authorPanel.getByLabel('المستلم', { exact: true }).selectOption('usr-6');
    await authorPanel.getByRole('button', { name: 'حفظ عرض المسؤولية' }).click();
    await expect(authorPanel.getByText('بانتظار قبول المستلم')).toBeVisible();
    await authorPanel.screenshot({ path: testInfo.outputPath(`manager-${width}.png`) });
    recipient = await signIn(browser, 'reporter@akhbar.tv', { viewport: { width, height: 900 } });
    const namedPanel = await open(recipient);
    await expect(namedPanel.getByRole('button', { name: 'اقبل المسؤولية', exact: true })).toBeVisible();
    const taskSummary = recipient.page.getByRole('listitem')
      .filter({ has: recipient.page.getByRole('button', { name: taskTitle, exact: true }) });
    await expect(taskSummary.getByText('لم يبدأ', { exact: true })).toBeVisible();
    const siblingOffers = await sibling.get('/api/v1/shift-handovers/' + id + '/transfer-offers');
    expect((await siblingOffers.json()).data.offers).toEqual([]);
    await namedPanel.getByRole('button', { name: 'اقبل المسؤولية', exact: true }).evaluate(button => button.scrollIntoView({ block: 'center' }));
    await namedPanel.screenshot({ path: testInfo.outputPath(`recipient-${width}.png`) });
    await recipient.page.getByRole('button', { name: 'تأكيد الاستلام', exact: true }).click();
    await expect(recipient.page.getByRole('status').filter({ hasText: 'تأكد استلام الوردية' })).toBeVisible();
    const assignments = async () => (await (await issuer.page.request.get('/api/v1/data')).json()).collections.tasks;
    expect((await assignments()).find((r: any) => r.id === taskId).d.assigneeId).toBe('usr-3');
    await namedPanel.getByRole('button', { name: 'اقبل المسؤولية', exact: true }).click();
    const confirmation = recipient.page.getByRole('alertdialog');
    await expect(confirmation).toContainText('موعد التسليم لا يتغير');
    await expect(confirmation).toContainText('لا تنتقل إليك تذكيرات المسؤول السابق');
    await expect(confirmation.getByRole('button', { name: 'العودة', exact: true })).toBeFocused();
    await confirmation.screenshot({ path: testInfo.outputPath(`confirmation-${width}.png`) });
    await confirmation.getByRole('button', { name: 'تأكيد نقل المسؤولية', exact: true }).click();
    await expect(namedPanel.getByText('قُبلت المسؤولية')).toBeVisible();
    expect((await assignments()).find((r: any) => r.id === taskId).d.assigneeId).toBe('usr-6');
    expect((await assignments()).find((r: any) => r.id === taskId + '-other').d.assigneeId).toBe('usr-3');
    expect(issuer.errors).toEqual([]);
    expect(recipient.errors).toEqual([]);
  } finally {
    await Promise.allSettled([issuer.close(), source.dispose(), recipient?.close(), sibling.dispose()]);
  }
});
