import { expect, test, type Page, type Browser } from '@playwright/test';
import { departmentsOf } from '../../src/shared/departments';
import { signIn, stationDay } from './helpers';

export const roles = [
  ['employee', 'journalist', 'JOURNALIST'],
  ['department-head', 'editor', 'EDITOR'],
  ['station-manager', 'producer', 'STATION_MANAGER'],
  ['general-manager', 'director', 'GENERAL_MANAGER'],
  ['administrator', 'admin', 'SUPER_ADMIN'],
] as const;
const widths = [[1366, 768], [768, 1024], [390, 844], [320, 720]] as const;
const headers = { 'X-NRCS-Client': 'web' };

export async function createOperationalRoles(browser: Browser, activeTicker = false) {
  const seed = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { users, roles: definitions, settings: [settings] } = (await (await seed.page.request.get('/api/v1/data')).json()).collections;
    const actors = roles.slice(0, 4).map(([, login]) =>
      users.find((u: { d: {email: string} }) => u.d.email === login + '@akhbar.tv'));
    const desk = { id: 'qa102-desk', name: 'تحرير الاختبار', headUserId: actors[1].id, stationIds: ['gaza'] };
    const setup = await seed.page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: { ...settings.d,
        departments: [...departmentsOf(settings.d).filter(dep => dep.id !== desk.id), desk] } },
      ...actors.map((account, i) => ({ c: 'users', id: account.id, baseV: account.v, op: 'upsert',
        d: { ...account.d, departmentId: desk.id, stationId: i === 3 ? undefined : 'gaza', role: roles[i][2],
          customRoleId: undefined, stationScopeIds: i === 2 ? ['gaza'] : undefined,
          customPermissions: ['news.view', 'news.create', 'programs.view', 'reports.export', 'cards.view', 'media.view'],
        } })),
    ] } });
    expect((await setup.json()).results.map((r: {ok:boolean}) => r.ok)).toEqual([true, true, true, true, true]);
    if (!activeTicker) {
      // Opt in to Programmes and Sources for the visual run only. No air grant.
      const required = ['programs', 'wires'];
      const ops = definitions.filter((row: {d:{roleCode:string; screens?:string[]}}) =>
        roles.some(([, , code]) => code === row.d.roleCode && code !== 'SUPER_ADMIN') &&
        row.d.screens && required.some(nav => !row.d.screens?.includes(nav)))
        .map((row:{id:string;v:number;d:{screens:string[]}}) => ({
          c: 'roles', id: row.id, baseV: row.v, op: 'upsert', d: {
            ...row.d, screens: Array.from(new Set([...row.d.screens, ...required])),
          },
        }));
      if (ops.length) {
        const response = await seed.page.request.post('/api/v1/data/sync', {headers, data:{ops}});
        expect((await response.json()).results.map((r: {ok:boolean})=>r.ok)).toEqual(ops.map(()=>true));
      }
    }
    if (activeTicker) {
      const today=await stationDay(seed.page);
      for (const title of ['جاهزية المراسلين في الميدان', 'متابعة برنامج المساء']) {
        const created=await seed.page.request.post('/api/v1/work-focus',{headers,data:{
          title,stationIds:['gaza'],departmentIds:[],startsOn:today,endsOn:today,priority:'URGENT',state:'OPEN',
        }});
        expect(created.status()).toBe(201);
      }
    }
  } finally { await seed.close(); }
}

export async function sizeSweep(page: Page, name: string, check: (w: number) => Promise<void>) {
  for (const [width,height] of widths) {
    await test.step(name + ' ' + width, async () => {
      await page.setViewportSize({width,height});
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      await check(width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
    });
  }
}

export const setupScreen = async (page: Page) => {
  await page.addInitScript(() => {
    if (window.top !== window) return;
    localStorage.setItem('nrcs-ui-style','midone');
    localStorage.setItem('nrcs-theme','light');
    localStorage.setItem('nrcs-reduce-motion','1');
  });
};
