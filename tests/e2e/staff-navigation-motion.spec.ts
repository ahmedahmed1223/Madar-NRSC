import { expect, test } from '@playwright/test';
import { DEMO_PASSWORD, enterWorkspace, openNav, openSettingsSection, signIn } from './helpers';

test('staff entry is a scoped reports destination and survives the compact rail', async ({browser}) => {
  const {page,close,errors}=await signIn(browser,'admin@akhbar.tv',{viewport:{width:1366,height:768}});
  try {
    const rail=page.locator('#workspace-navigation');
    const shortcut=rail.getByRole('button',{name:'متابعة الموظفين',exact:true});
    await expect(shortcut).toBeVisible();
    const requested:string[]=[];
    page.on('request',r=>{if(r.url().includes('/reports/availability'))requested.push(r.url());});
    await shortcut.click();
    await expect(page.getByRole('region',{name:'توفر الموظفين'})).toBeVisible();
    await expect(shortcut).toHaveAttribute('aria-current','page');
    await expect(page).toHaveURL(/\/reports\/availability/);
    await expect(rail.locator('[aria-current="page"]')).toHaveCount(1);
    expect(requested.filter(url=>url.includes('check=1'))).toHaveLength(0);
    for (const width of [768,390,320]) {
      await page.setViewportSize({width,height:780});
      await openNav(page,'متابعة الموظفين');
      await expect(page.getByRole('button',{name:'الفريق الآن'})).toBeVisible();
      await expect(rail).toHaveAttribute('aria-hidden','true');
    }
    expect(errors).toEqual([]);
  } finally {await close();}
  const reporter=await signIn(browser,'journalist@akhbar.tv');
  try {
    await expect(reporter.page.locator('#workspace-navigation')).toBeVisible();
    await expect(reporter.page.locator('#workspace-navigation').getByText('متابعة الموظفين',{exact:true})).toHaveCount(0);
  } finally {await reporter.close();}
});

test('a lost availability check does not imply a revoked grant and the user can retry',async ({browser})=>{
  const {page,close,errors}=await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block'});
  try {
    const check='**/api/v1/reports/availability?check=1';
    await page.route(check,route=>route.abort());
    await page.goto('/reports/availability');
    const alert=page.getByRole('alert').filter({hasText:'تعذّر التحقق من صلاحية متابعة الموظفين'});
    await expect(alert).toBeVisible();
    await expect(page.getByRole('region',{name:'توفر الموظفين'})).toHaveCount(0);
    await page.unroute(check);
    await alert.getByRole('button',{name:'إعادة المحاولة'}).click();
    await expect(page.getByRole('region',{name:'توفر الموظفين'})).toBeVisible();
    expect(errors).toEqual([]);
  } finally {await close();}
});

test('motion preferences are remembered without animating a reduced-motion workstation',async ({browser})=>{
  const {page,close,errors}=await signIn(browser,'admin@akhbar.tv',{viewport:{width:1366,height:768}});
  try {
    const html=page.locator('html');
    await page.emulateMedia({reducedMotion:'no-preference'});
    await expect(html).toHaveAttribute('data-motion','balanced');
    await openNav(page,'الإعدادات');
    await openSettingsSection(page,'تفضيلات هذا الجهاز');
    const level=page.getByRole('combobox',{name:'مستوى الحركة'});
    await level.selectOption('lively');
    await expect(html).toHaveCSS('--motion-tab',/^(?:190ms|0?\.19s)$/);
    const trigger=page.getByRole('button',{name:/^المظهر:/});
    await trigger.click();
    const menu=page.getByRole('menu',{name:'المظهر'});
    await expect(menu.getByRole('menuitemradio',{name:'حيوي'})).toHaveAttribute('aria-checked','true');
    await page.emulateMedia({reducedMotion:'reduce'});
    await expect(menu).toHaveCSS('animation-name','none');
    await page.emulateMedia({reducedMotion:'no-preference'});
    await menu.getByRole('menuitemradio',{name:'بدون حركة'}).click();
    await page.keyboard.press('Escape');
    await expect(level).toHaveValue('off');
    await expect(html).toHaveClass(/reduce-motion/);
    await page.reload();
    await expect(html).toHaveAttribute('data-motion','off');
    await trigger.click();
    await expect(menu).toHaveCSS('animation-name','none');
    await menu.getByRole('menuitemradio',{name:'مخفّف'}).click();
    await expect(html).toHaveAttribute('data-motion','reduced');
    await menu.getByRole('menuitemcheckbox',{name:/تقليل الحركة/}).click();
    await expect(html).toHaveAttribute('data-motion','balanced');
    await menu.getByRole('menuitemradio',{name:'حيوي'}).click();
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:/^الحساب /}).click();
    await page.getByRole('button',{name:'تسجيل الخروج',exact:true}).click();
    await page.locator('#login-email').fill('reporter@akhbar.tv');
    await page.locator('#login-password').fill(DEMO_PASSWORD);
    await page.getByRole('button',{name:'تسجيل الدخول',exact:true}).click();
    await enterWorkspace(page);
    await expect(html).toHaveAttribute('data-motion','balanced');
    await expect(page.locator('#workspace-navigation').getByText('متابعة الموظفين',{exact:true})).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {await close();}
});
