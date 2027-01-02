import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('short sidebar searches fixed queues and reorders with a grip without scrolling the workspace', async ({browser, browserName},info) => {
  const {page,close}=await signIn(browser,'admin@akhbar.tv',{viewport:{width:320,height:610},hasTouch:true,serviceWorkers:'block'});
  try {
    const side=page.locator('#workspace-navigation');
    const open=()=>page.getByRole('button',{name:'فتح القائمة الرئيسية',exact:true}).click();
    await open();
    await side.getByRole('button',{name:'مبسّط',exact:true}).click();
    await side.getByRole('button',{name:'تخصيص القائمة المبسّطة',exact:true}).click();
    const filter=side.getByRole('searchbox',{name:'بحث في الصفحات'});
    await expect(filter).toBeVisible({timeout:3500});
    await filter.fill('متأخرة');
    const choice=side.getByRole('combobox',{name:'اختصار متاح'});
    await expect(choice.locator('option[value="tasks?queue=late"]')).toHaveCount(1);
    await expect(choice.locator('option[value="settings"]')).toHaveCount(0);
    await choice.selectOption('tasks?queue=late');
    await side.getByRole('button',{name:'إضافة',exact:true}).click();
    await expect(side.locator('[data-sortable-item="tasks?queue=late"]')).toBeInViewport();
    await side.getByRole('button',{name:/نقل المهام.*المتأخرة إلى البداية/}).click();
    const rows=side.locator('[data-sortable-item]');
    const grip=rows.first().getByRole('button',{name:/اسحب/});
    await grip.press('ArrowDown');
    await expect(rows.nth(1)).toHaveAttribute('data-sortable-item','tasks?queue=late');
    const from = await rows.nth(1).getByRole('button',{name:/اسحب/}).boundingBox();
    const to = await grip.boundingBox();
    if (!from || !to) throw new Error('Both handles should fit on the short screen');
    const x = from.x + from.width / 2;
    const y = from.y + from.height / 2;
    const target = to.y + to.height / 2;
    if (browserName === 'chromium') {
      const touch = await page.context().newCDPSession(page);
      try {
        await touch.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[{x,y}]});
        for (const ratio of [0.25,0.5,0.75,1]) {
          await touch.send('Input.dispatchTouchEvent', {type:'touchMove',touchPoints:[{x,y:y+(target-y)*ratio}]});
        }
        await touch.send('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
      } finally {await touch.detach();}
    } else {
      await page.mouse.move(x,y);
      await page.mouse.down();
      await page.mouse.move(x,target,{steps:8});
      await page.mouse.up();
    }
    await expect(rows.first()).toHaveAttribute('data-sortable-item','tasks?queue=late');
    await expect(side.locator('nav')).toHaveJSProperty('scrollLeft',0);
    await side.screenshot({path:info.outputPath('simple-menu-short.png')});
    await side.getByRole('button',{name:'حفظ الترتيب'}).click();
    await side.getByRole('button',{name:/المهام.*المتأخرة/}).click();
    await expect(page).toHaveURL(/\/tasks\?queue=late/);
    await open();
    await expect(side.getByRole('button',{name:/المهام.*المتأخرة/})).toHaveAttribute('aria-current','page');
    await expect(side.locator('[aria-current="page"]')).toHaveCount(1);
  } finally {await close();}
});

test('mobile simple menu adds, removes, reorders, persists and resets without altering desktop', async ({ browser }, info) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const side = page.locator('#workspace-navigation');
  const open = () => page.getByRole('button', { name: 'فتح القائمة الرئيسية', exact: true }).click();
  const edit = () => side.getByRole('button', { name: 'تخصيص القائمة المبسّطة', exact: true }).click({ timeout: 5000 });
  const editor = side.getByRole('region', { name: 'تخصيص القائمة المبسّطة' });
  const chooseSimple = () => side.getByRole('button', { name: 'مبسّط', exact: true }).click();
  const shortcuts = side.getByRole('group', { name: 'اختصاراتي' });
  try {
    await open();
    await chooseSimple();
    await edit();
    await expect(editor.getByRole('heading')).toBeFocused();
    const catalog = editor.getByRole('combobox', { name: 'اختصار متاح' });
    await expect(catalog.locator('option[value="alerts"]')).toHaveCount(1);
    await catalog.selectOption('alerts');
    await editor.getByRole('button', { name: 'إضافة', exact: true }).click();
    expect(await side.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await side.screenshot({ path: info.outputPath('simple-menu-mobile.png') });
    await editor.getByRole('combobox', { name: 'اختصار متاح' }).selectOption('breaking');
    await editor.getByRole('button', { name: 'إضافة', exact: true }).click();
    await editor.getByRole('button', { name: 'نقل إدارة الجرافيك إلى البداية' }).click();
    await editor.getByRole('button', { name: 'إزالة المراسلات' }).click();
    await editor.getByRole('button', { name: 'حفظ الترتيب' }).click();
    await expect(shortcuts.getByRole('button').first()).toHaveText('إدارة الجرافيك');
    await expect(shortcuts.getByRole('button', { name: 'المراسلات', exact: true })).toHaveCount(0);
    await shortcuts.getByRole('button', {name:'تنبيهاتي',exact:true}).click();
    await expect(page).toHaveURL(/\/alerts$/);
    await open();
    await expect(shortcuts.getByRole('button', {name:'تنبيهاتي',exact:true})).toHaveAttribute('aria-current','page');
    await expect(side.locator('[aria-current="page"]')).toHaveCount(1);
    await expect(side.getByRole('button', { name: 'الرئيسية', exact: true })).toBeVisible();

    await page.reload();
    await open();
    await expect(shortcuts.getByRole('button').first()).toHaveText('إدارة الجرافيك');
    await edit();
    await editor.getByRole('button', { name: 'إزالة إدارة الجرافيك' }).click();
    await editor.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(shortcuts.getByRole('button').first()).toHaveText('إدارة الجرافيك');
    await side.getByRole('button', { name: 'احترافي', exact: true }).click();
    await expect(side.getByRole('group', { name: 'إدارة النظام' })).toBeVisible();
    await chooseSimple();

    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(side.getByRole('button', { name: 'احترافي', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await chooseSimple();
    await expect(side.getByRole('group', { name: 'اختصاراتي' })).toHaveCount(0);
    await edit();
    await expect(editor).toBeVisible();
    await side.screenshot({ path: info.outputPath('simple-menu-desktop.png') });
    await editor.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await open();
    await expect(shortcuts.getByRole('button').first()).toHaveText('إدارة الجرافيك');
    await edit();
    await editor.getByRole('button', { name: 'استعادة القائمة الافتراضية' }).click();
    await editor.getByRole('button', { name: 'حفظ الترتيب' }).click();
    await expect(shortcuts).toHaveCount(0);
    await expect(side.getByRole('group', { name: 'عملي' })).toBeVisible();
  } finally { await close(); }
});

test('saved shortcuts cannot expose screens forbidden by the account', async ({ browser }) => {
  const { page } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const side = page.locator('#workspace-navigation');
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    await page.evaluate(id => {
      const key = 'madar:desktop-navigation:' + id;
      localStorage.setItem(key, 'simple');
      localStorage.setItem(key + ':shortcuts-v1', JSON.stringify(['users', 'tasks', 'tasks', 'nonexistent']));
    }, user.id);
    await page.reload();
    const shortcuts = side.getByRole('group', { name: 'اختصاراتي' });
    await expect(shortcuts.getByRole('button')).toHaveCount(1);
    await expect(shortcuts.getByRole('button', { name: /^المهام(?: \d+)?$/ })).toBeVisible();
    await side.getByRole('button', { name: 'تخصيص القائمة المبسّطة' }).click();
    await expect(side.getByRole('combobox', { name: 'اختصار متاح' }).locator('option[value="users"]')).toHaveCount(0);
  } finally { await page.context().close(); }
});
