import { expect, test, type APIRequestContext } from '@playwright/test';
import { rosterEntryId, type RosterEntry } from '../../src/shared/roster';
import { openNav, signIn } from './helpers';

const csrf = { 'X-NRCS-Client': 'web' };
const syncPath = '/api/v1/data/sync';
const stationId = 't05-local';
const otherStation = 't05-other';
const departmentId = 'newsroom';
const templateId = 't05-candidate-template';

async function snapshot(api: APIRequestContext) {
  const response = await api.get('/api/v1/data');
  expect(response.ok()).toBe(true);
  return (await response.json()).collections;
}

async function upsert(api: APIRequestContext, c: string, id: string, d: object, baseV?: number) {
  const response = await api.post(syncPath, { headers: csrf, data: { ops: [{ c, id, op: 'upsert', d: { ...d, id }, baseV }] } });
  expect(response.ok()).toBe(true);
  const { results: [result] } = await response.json();
  expect(result.ok, result.message).toBe(true);
  return result.row;
}

test('the template explains scoped duty and does not save a previously eligible pick after its appointment grant changes', async ({ browser }) => {
  const picker = await signIn(browser, 'admin@akhbar.tv', { timezoneId: 'UTC' });
  const authority = await signIn(browser, 'admin@akhbar.tv', { timezoneId: 'UTC' });
  const { page } = picker;
  const writer = authority.page.request;
  const appointment = new Date(Date.now() + 3 * 86_400_000);
  appointment.setUTCHours(12, 0, 0, 0);
  const day = appointment.toISOString().slice(0, 10);
  const grant = (offset: number) => ({
    news: { expiresAt: new Date(appointment.getTime() + offset * 3_600_000).toISOString(), permissions: ['skipOptionalSteps'] },
  });
  const goodTitle = 'تكليف بمرشح على الدوام';
  const staleTitle = 'تكليف تغيّر تفويض منفّذه';
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  let heldId: string | undefined;

  try {
    const data = await snapshot(writer);
    const [settings] = data.settings;
    await upsert(writer, 'settings', settings.id, { ...settings.d, defaultTimezone: 'UTC', stations: [
      ...(settings.d.stations ?? []),
      { id: stationId, name: 'محطة المرشح', linkedIds: [] },
      { id: otherStation, name: 'محطة زميل خارج النطاق', linkedIds: [] },
    ] }, settings.v);
    const staff = data.users.find(({ id }: { id: string }) => id === 'usr-3');
    const outsider = data.users.find(({ id }: { id: string }) => id === 'usr-6');
    const eligible = await upsert(writer, 'users', staff.id, { ...staff.d, stationId, departmentId,
      workflowRoles: {}, workflowDelegations: grant(1) }, staff.v);
    await upsert(writer, 'users', outsider.id, { ...outsider.d, stationId: otherStation, departmentId,
      role: 'JOURNALIST', workflowRoles: { news: 'PREPARER' } }, outsider.v);
    await upsert(writer, 'workflowTemplates', templateId, {
      name: 'قالب المرشح والمناوبة', kind: 'NEWS', track: 'news', priority: 'NORMAL',
      steps: [{ id: 'edit', type: 'edit', complexity: 1, rule: { kind: 'ASK' } }],
    });
    const shift: Omit<RosterEntry, 'id'> = {
      date: day, departmentId, stationId, userId: staff.id, userName: staff.d.fullName, shift: 'MORNING',
    };
    const roster = await upsert(writer, 'roster', rosterEntryId(shift), shift);

    await page.reload();
    await openNav(page, 'التكليفات');
    const openForm = async (title: string) => {
      await page.getByRole('button', { name: 'تكليف من قالب', exact: true }).click({ timeout: 10_000 });
      const form = page.locator('#form-page-root');
      await form.getByLabel('القالب', { exact: true }).selectOption(templateId);
      await form.getByLabel('عنوان التكليف *', { exact: true }).fill(title);
      await form.getByLabel('محطة الاقتراح والإسناد المفتوح', { exact: true }).selectOption(stationId);
      await form.getByLabel('موعد البث', { exact: true }).fill(day + 'T12:00');
      return form;
    };
    const selectCandidate = async (form: Awaited<ReturnType<typeof openForm>>, duty: string) => {
      const suggestions = form.getByRole('region', { name: 'اقتراحات منفّذ الخطوة', exact: true });
      const local = suggestions.getByRole('listitem').filter({ hasText: staff.d.fullName });
      await expect(suggestions).toContainText('بحسب موعد البث');
      await expect(local).toContainText('محطة المرشح');
      await expect(local).toContainText('اختصاصه يناسب الخطوة');
      await expect(local).toContainText(duty);
      await expect(suggestions.getByText(outsider.d.fullName, { exact: true })).toHaveCount(0);
      const pick = form.getByRole('combobox', { name: /^منفّذ / });
      await expect(pick).toHaveValue('');
      await pick.selectOption(staff.id);
      await expect(form.getByRole('region', { name: 'معاينة التكليف' })).toContainText(staff.d.fullName);
    };

    const good = await openForm(goodTitle);
    await selectCandidate(good, 'على الدوام عند الموعد');
    expect((await snapshot(writer)).productionCards.some(({ d }: { d: { title: string } }) => d.title === goodTitle)).toBe(false);
    await good.getByRole('button', { name: 'إنشاء التكليف', exact: true }).click();
    await expect(good).toBeHidden();
    expect((await snapshot(writer)).productionCards.filter(({ d }: { d: { title: string } }) => d.title === goodTitle))
      .toMatchObject([{ d: { templateId, airAt: appointment.toISOString(), steps: [{ assigneeId: staff.id }] } }]);

    await page.goto('/cards');
    const stale = await openForm(staleTitle);
    const removed = await writer.post(syncPath, { headers: csrf, data: {
      ops: [{ c: 'roster', id: roster.id, op: 'delete', baseV: roster.v }],
    } });
    expect(removed.ok()).toBe(true);
    expect((await removed.json()).results[0]).toMatchObject({ ok: true });
    const evening = { ...shift, shift: 'EVENING' } as const;
    await upsert(writer, 'roster', rosterEntryId(evening), evening);
    await selectCandidate(stale, 'خارج الدوام عند الموعد');

    await page.route('**' + syncPath, async route => {
      const body = route.request().postDataJSON();
      const op = body.ops?.find((item: { c: string; d?: { title?: string } }) =>
        item.c === 'productionCards' && item.d?.title === staleTitle);
      if (op) {
        heldId = op.id;
        await gate;
      }
      await route.continue();
    });
    const sent = page.waitForResponse(response => response.url().endsWith(syncPath) &&
      response.request().postDataJSON().ops?.some((op: { d?: { title?: string } }) => op.d?.title === staleTitle));
    await stale.getByRole('button', { name: 'إنشاء التكليف', exact: true }).click();
    await expect.poll(() => heldId, { timeout: 10_000 }).toBeTruthy();
    const staleId = heldId!;
    await upsert(writer, 'users', staff.id, { ...eligible.d, workflowDelegations: grant(-1) }, eligible.v);
    release();
    const response = await sent;
    expect(response.ok()).toBe(true);
    const { results } = await response.json();
    const requestIndex = response.request().postDataJSON().ops.findIndex((op: { id: string }) => op.id === staleId);
    expect(requestIndex).toBeGreaterThanOrEqual(0);
    expect(results[requestIndex]).toMatchObject({ ok: false, code: 'FORBIDDEN', current: null });
    await expect(stale.getByRole('alert')).toContainText('ينتهي تفويض المنفّذ قبل موعد التكليف');
    expect((await snapshot(writer)).productionCards.some(({ id }: { id: string }) => id === staleId)).toBe(false);
    expect([...picker.errors, ...authority.errors]).toEqual([]);
  } finally {
    release();
    await picker.page.context().close();
    await authority.page.context().close();
  }
});
