import { expect, test } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

test('Midone administration and help preserve scoped navigation and responsive work surfaces', async ({browser}, info) => {
  test.setTimeout(240_000);
  const {page,errors,close}=await signIn(browser,'admin@akhbar.tv',{viewport:{width:1366,height:900},serviceWorkers:'block'});
  try{
    await openNav(page,'الإعدادات');await openSettingsSection(page,'تفضيلات هذا الجهاز');
    const style=page.getByLabel('نمط الواجهة',{exact:true});await style.selectOption('midone');
    await page.getByLabel('المظهر',{exact:true}).selectOption('light');
    const assertFit=async()=>expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(2);
    const routes=[['/settings','settings'],['/users','users'],['/audit','audit'],['/trash','trash'],['/database','database'],['/tests','tests'],['/help','help'],['/guide','guide'],['/whats-new','updates'],['/alerts','alerts']];
    for(const [route,area] of routes){
      await page.goto(route);
      const panel=page.locator('[data-midone-admin="'+area+'"]');
      await expect(panel).toBeVisible();
      await expect(panel.locator('[data-midone-admin-heading]').first()).toBeVisible();
      await assertFit();await page.screenshot({path:info.outputPath(area+'-desktop.png')});
      await page.setViewportSize({width:390,height:844});await assertFit();
      await expect(panel.getByRole('heading',{level:1}).first()).toBeVisible();
      await page.screenshot({path:info.outputPath(area+'-phone.png')});
      await page.setViewportSize({width:1366,height:900});
    }
    await page.goto('/settings');
    await openSettingsSection(page,'حالة النظام');
    await expect(page.locator('[data-midone-settings-overview]')).toBeVisible();
    await expect(page.locator('[data-midone-settings-nav] nav')).toBeVisible();
    await openSettingsSection(page,'تفضيلات هذا الجهاز');
    await page.getByLabel('المظهر',{exact:true}).selectOption('dark');
    await page.goto('/users');await expect(page.locator('html')).toHaveClass(/dark/);
    await page.screenshot({path:info.outputPath('users-dark.png')});
    await page.goto('/settings');await openSettingsSection(page,'تفضيلات هذا الجهاز');
    await style.selectOption('classic');
    await expect(page.locator('html')).toHaveAttribute('data-ui-style','classic');
    expect(await page.locator('[data-midone-admin-heading]').evaluate(el=>getComputedStyle(el).getPropertyValue('--midone-admin-accent').trim())).toBe('');
    await style.selectOption('modern');
    await expect(page.locator('html')).toHaveAttribute('data-ui-style','modern');
    expect(errors).toEqual([]);
  }finally{await close();}
});

// The first smoke run captured one dark screenshot while navigation was still loading.
// Here every section must expose its own loaded form/control, not only the shared shell.
// All operations are read-only except this browser's appearance preference.
test('Midone opens every authorized settings section at desktop and dark mobile widths', async ({browser},info)=>{
  test.setTimeout(240_000);
  const {page,errors,close}=await signIn(browser,'admin@akhbar.tv',{viewport:{width:1440,height:900},serviceWorkers:'block'});
  try{
    await page.goto('/settings'); await openSettingsSection(page,'تفضيلات هذا الجهاز');
    await page.getByLabel('نمط الواجهة',{exact:true}).selectOption('midone');
    await page.getByLabel('المظهر',{exact:true}).selectOption('light');
    const nav=page.getByRole('navigation',{name:'أقسام الإعدادات'});
    // Map every declared section to a unique real content probe (not the shared overview).
    const sections=[
      {id:'station',label:'المؤسسة والفريق',probe:'#station-name-input'},
      {id:'stations',label:'المحطات والتكليفات',probe:'form[aria-label="المحطات والتكليفات"] ul[aria-label="تسلسل المحطات والنقاط الميدانية"]'},
      {id:'departments',label:'الأقسام الإدارية',probe:'form[aria-label="الأقسام الإدارية"] select[aria-label="تصفية الأقسام حسب المحطة"]'},
      {id:'structure',label:'الهيكل التنظيمي',probe:'[aria-label="طرق عرض الهيكل التنظيمي"]'},
      {id:'workLog',label:'إعدادات سجل العمل',probe:'#work-log-template-list'},
      {id:'editorial',label:'الأخبار والتحرير',probe:'#settings-panel-news-templates'},
      {id:'bulletins',label:'النشرات',probe:'section[aria-label="حالات التحرير للأخبار والبرامج"]'},
      {id:'categories',label:'تصنيفات الأخبار',text:'تصنيفات الأخبار وألوانها'},
      {id:'sources',label:'الوكالات والمصادر',probe:'#new-source-name-input'},
      {id:'production',label:'قوائم الإنتاج',probe:'section[aria-label="إدارة قوائم الإنتاج"]'},
      {id:'programme-types',label:'أنواع البرامج',probe:'#program-types-heading'},
      {id:'airDisplay',label:'عرض الهواء',probe:'select[aria-label="عرض الكنترول الافتراضي"]'},
      {id:'datetime',label:'التاريخ والوقت',text:'التاريخ والوقت للمحطة'},
      {id:'monitor',label:'مراقبة النظام',probe:'[aria-label="جدول المهام الدورية (يمكن تمريره أفقياً)"] table'},
      {id:'modules',label:'وحدات النظام',probe:'#module-access-title'},
      {id:'cg',label:'إدارة الجرافيك',field:'عنوان الجسر عبر HTTPS'},
      {id:'ograf',label:'استوديو OGraf',probe:'#ograf-editor-url'},
      {id:'ai',label:'الذكاء الاصطناعي',probe:'#ai-settings-providers'},
      {id:'system',label:'حالة النظام',probe:'section[aria-labelledby="settings-system-title"] dl'},
      {id:'storage',label:'التخزين',probe:'section[aria-label="إعدادات التخزين"] [role="tablist"]'},
      {id:'data',label:'البيانات',probe:'[data-testid="demo-data-card"]'},
      {id:'preferences',label:'تفضيلات هذا الجهاز',field:'نمط الواجهة'},
    ];
    const allowed=await nav.getByRole('button').allTextContents();
    const accessible=sections.filter(s=>allowed.some(t=>t.replace(/\s+/g,' ').includes(s.label)));
    expect(accessible.map(s=>s.id),'admin demo should expose all 22 declared sections').toEqual(sections.map(s=>s.id));
    for(const theme of ['light','dark'] as const){
      if(theme==='dark'){
        await openSettingsSection(page,'تفضيلات هذا الجهاز');await page.getByLabel('المظهر',{exact:true}).selectOption('dark');
        await expect(page.locator('html')).toHaveClass(/dark/);
        await page.setViewportSize({width:390,height:844});
      }
      for(const s of sections){
        await test.step(theme+' '+s.id,async()=>{
          await openSettingsSection(page,s.label);
          await expect(page).toHaveURL(new RegExp('/settings/' + (s.id === 'workLog' ? 'work-log' : s.id) + '$'));
          const panel=page.getByRole('group',{name:'محتوى قسم '+s.label,exact:true});
          await expect(panel).toBeVisible();
          await expect(panel.locator('[data-midone-current-section]')).toHaveText('إعدادات: '+s.label);
          if(s.id==='workLog'){const scope=panel.getByLabel('اختر القسم أو قالب المؤسسة'); await scope.selectOption({label:'غرفة التحرير'});}
          const marker=s.probe?panel.locator(s.probe).first():s.field?panel.getByLabel(s.field,{exact:false}).first():panel.getByText(s.text!,{exact:true}).first();
          await expect(marker).toBeVisible();
          await expect(panel.getByRole('status').filter({hasText:/جارٍ (تحميل|قراءة|التحقق)/})).toHaveCount(0);
          await expect(panel.getByRole('alert').filter({hasText:/تعذّر تحميل|تعذر تحميل|تعذّر قراءة|تعذر قراءة|غير مصرح/})).toHaveCount(0);
          await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(2);
          // Capture the actual loaded target as well as the page.
          await marker.scrollIntoViewIfNeeded();
          await page.screenshot({path:info.outputPath(theme+'-'+s.id+'.png')});
        });
      }
    }
    await page.setViewportSize({width:1440,height:900});
    await page.goto('/users');
    await expect(page.locator('[data-midone-admin="users"]')).toBeVisible();
    const permissionTab=page.getByRole('tab',{name:'مساحة الصلاحيات'});
    await permissionTab.click();
    const permissionPanel=page.locator('[data-midone-admin-permissions]');
    await expect(permissionPanel).toBeVisible();
    const target=permissionPanel.locator('#permission-target');
    await expect(target).toBeVisible();
    await expect.poll(()=>target.locator('option').count()).toBeGreaterThan(0);
    await expect(permissionPanel.getByLabel('جار تحميل الصلاحيات')).toHaveCount(0);
    await expect(permissionPanel.getByText('تعذر تحميل مساحة الصلاحيات',{exact:false})).toHaveCount(0);
    await page.screenshot({path:info.outputPath('permissions-dark-desktop.png')});
    await page.setViewportSize({width:390,height:844});
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(2);
    await page.screenshot({path:info.outputPath('permissions-dark-phone.png')});
    expect(errors).toEqual([]);
  }finally{await close();}
});

test('journalist cannot read administrator settings or permission editor by direct navigation',async({browser})=>{
  const {page,errors,close}=await signIn(browser,'journalist@akhbar.tv',{viewport:{width:390,height:844},serviceWorkers:'block'});
  try{
    for(const route of ['/settings','/users','/database','/tests']){
      await page.goto(route);
      await expect(page.locator('#app-main')).toBeVisible();
      await expect(page.locator('.workspace-loading')).toHaveCount(0);
      await expect(page.locator('#module-access-title,#ai-settings-providers,#station-name-input,[data-midone-admin-permissions],#permission-target')).toHaveCount(0);
      if(route!=='/settings')await expect(page.locator('[data-midone-admin="users"],[data-midone-admin="database"],[data-midone-admin="tests"]')).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  }finally{await close();}
});
