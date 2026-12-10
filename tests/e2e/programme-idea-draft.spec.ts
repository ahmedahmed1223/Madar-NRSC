import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import type { IdeaBankAction, IdeaBankList, IdeaBankWrite } from '../../src/shared/editorialIdeaBank';

test('an idea-bank programme draft opens in the episode workspace without a scheduled date', async ({ browser }) => {
  const { page, errors } = await signIn(browser, 'producer@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const url = '/api/v1/editorial-ideas/programmes';
    const headers = { 'X-NRCS-Client': 'web' };
    async function command(body: IdeaBankAction) {
      const response = await page.request.post(url, { headers, data: body });
      expect(response.ok(), await response.text()).toBe(true);
      return ((await response.json()) as { data: IdeaBankWrite }).data.idea;
    }
    const before = await (await page.request.get('/api/v1/data')).json();
    const program = before.collections.programs.find((row: { id: string }) => row.id === 'prg-2');
    const listed = await page.request.get(url);
    expect(listed.ok(), await listed.text()).toBe(true);
    const { data: { scope } } = await listed.json() as { data: IdeaBankList };
    const title = 'نقاش اقتصاد المدن الصغيرة';
    const angle = 'كيف تتأثر الشركات المحلية بتغير كلفة الطاقة؟';
    const saved = await command({ action: 'create', scope, requestId: '0f48560e-8f27-45ad-9e8a-7ff0790178fe',
      title, angle, reason: 'متابعة أثر تغير الفاتورة على أصحاب المشاريع المحلية' });
    const accepted = await command({ action: 'decide', scope, ideaId: saved.id, version: saved.version, decision: 'accept' });
    const draft = await command({ action: 'convert', scope, ideaId: accepted.id, version: accepted.version, confirmed: true,
      programme: { programId: program.id, programVersion: program.v, seasonNumber: 5, episodeNumber: 18 } });
    expect(draft.draft).toBeDefined();
    const receipt = draft.draft!;
    await page.goto(receipt.path);
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(page.locator('#episode-tab-PLAN')).toHaveAttribute('aria-pressed', 'true');
    const brief = page.locator('#brief-idea');
    if (!(await brief.isVisible())) await page.getByRole('button', { name: 'ملخص الحلقة (الفكرة والزاوية والرسالة)' }).click();
    await expect(brief).toHaveValue(title);
    await expect(page.locator('#brief-angle')).toHaveValue(angle);
    await expect(page.getByText('Invalid Date')).toHaveCount(0);
    const after = await (await page.request.get('/api/v1/data')).json();
    const episode = after.collections.episodes.find((row: { id: string }) => row.id === receipt.id);
    expect(episode.d).toMatchObject({ status: 'PLANNING', broadcastDate: '', recordingDate: '', startTime: '', endTime: '', studioName: '' });
    expect(errors).toEqual([]);
  } finally {
    await page.context().close();
  }
});
