import { expect, test, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

// After removing the direction, each line contains ten words. At 50% «هنا»
// starts a new line regardless of the reader's width, type size or spacing.
const script = {
  version: 1, active: 0, title: 'نشرة الطقس',
  items: [
    { id: 'weather', title: 'أمطار في فلسطين', text: '[كاميرا] أكملت البلديات الاستعدادات لاستقبال المنخفض الجوي المتوقع في أنحاء فلسطين.\n' +
      'هنا القدس تبدأ الأمطار شمالًا وتمتد تدريجيًا إلى بقية المناطق.' },
    { id: 'tomorrow', title: 'طقس الغد', text: 'تستمر الأجواء الباردة حتى مساء الغد.' },
  ],
};

async function importScript(page: Page) {
  await page.locator('#import').click();
  await page.locator('#file').setInputFiles({
    name: 'weather.prompter.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(script)),
  });
  await page.locator('#editor button[type=submit]').click();
  await expect(page.locator('#program')).toHaveText(script.title);
  await expect(page.locator('#paper')).not.toContainText('كاميرا');
  await expect(page.locator('#paper [data-word="10"]')).toHaveText('هنا');
  await page.locator('#seek').fill('500');
}

test('presenter controls require a current grant, manual line movement keeps its place, and auto waits for play', async ({ page }) => {
  await page.goto('/prompter/index.html');
  await importScript(page);
  const [display] = await Promise.all([page.waitForEvent('popup'), page.locator('#display').click()]);
  await display.setViewportSize({width: 840, height: 570});
  await expect(display.locator('#paper')).toContainText('هنا القدس');
  const position = page.locator('#seek');
  await display.keyboard.press('ArrowLeft');
  await page.locator('#motion').click();
  await expect(position).toHaveValue('500');
  await expect(page.locator('#motion')).toHaveText('يدوي');
  await page.locator('#options').click();
  await page.locator('#presenterControl').check();
  await page.locator('#settings .close.primary').click();
  await expect(display.locator('body')).toHaveClass(/canDrive/);
  await display.keyboard.press('ArrowDown');
  await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(500);
  await display.keyboard.press('ArrowUp');
  await expect(position).toHaveValue('500');
  // Two presenter keys can arrive in the same frame before the controller's
  // position reaches the glass. Use this display's wrapping, not the console's.
  const twoLines = await display.evaluate(() => {
    const words = [...document.querySelectorAll<HTMLElement>('#paper [data-word]')];
    const next = [...new Set(words.slice(11).filter(w => w.offsetTop > words[10].offsetTop + 2).map(w => w.offsetTop))];
    const target = next.length >= 2 ? words.findIndex(w => w.offsetTop === next[1]) : words.length;
    return String(Math.round(1000 * target / words.length));
  });
  const burst = (key: string) => display.evaluate(key => {
    for (let i = 0; i < 2; i++) document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  }, key);
  await burst('ArrowDown');
  await expect(position).toHaveValue(twoLines);
  await burst('ArrowUp');
  await expect(position).toHaveValue('500');
  await page.locator('#motion').click();
  await expect(page.locator('#motion')).toHaveText('آلي');
  await expect(page.locator('#mode')).toHaveText('متوقف');
  await expect(position).toHaveValue('500');
  await display.keyboard.press('Space');
  await expect(page.locator('#mode')).toHaveText('يقرأ الآن');
  await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(500);
  await page.locator('#motion').click();
  await expect(page.locator('#mode')).toHaveText('متوقف');
  await display.keyboard.press('ArrowLeft');
  await expect(page.locator('#title')).toHaveText(script.items[1].title);
  await page.locator('#blank').click();
  await expect(display.locator('#paper')).toBeHidden();
  await display.keyboard.press('ArrowRight');
  await page.locator('#blank').click();
  await expect(display.locator('#paper')).toHaveText(script.items[1].text);
  await page.locator('#options').click();
  await page.locator('#presenterControl').uncheck();
  await page.locator('#settings .close.primary').click();
  await expect(display.locator('body')).not.toHaveClass(/canDrive/);
  await display.keyboard.press('ArrowRight');
  await page.locator('#options').click();
  await expect(page.locator('#title')).toHaveText(script.items[1].title);
  await display.close();
});

async function preferences(page: Page) {
  return page.locator('#settings').evaluate(dialog => {
    const input = (id: string) => dialog.querySelector<HTMLInputElement>('#' + id)!;
    return {
      size: Number(input('size').value), width: Number(input('width').value),
      gap: Number(input('lineGap').value), marker: Number(input('marker').value), advance: input('advance').checked,
    };
  });
}

async function verifyReading(page: Page, prefs: Awaited<ReturnType<typeof preferences>>) {
  await expect.poll(() => preferences(page)).toEqual(prefs);
  await expect(page.locator('#seek')).toHaveValue('500');
  await expect(page.locator('#paper')).toHaveCSS('direction', 'rtl');
  await expect.poll(() => page.evaluate(expected => {
    const paper = document.querySelector<HTMLElement>('#paper')!;
    const stage = document.querySelector('#stage')!.getBoundingClientRect();
    const guide = document.querySelector('#guide')!.getBoundingClientRect().top;
    const cue = paper.querySelector('[data-word="10"]')!.getBoundingClientRect();
    const style = getComputedStyle(paper);
    const font = parseFloat(style.fontSize);
    // Scrolling hides earlier and later lines by design. Every line must fit
    // horizontally and the current cue must remain visible at the guide.
    const clipped = Array.from(paper.querySelectorAll('[data-word]')).filter(word =>
      Array.from(word.getClientRects()).some(r => r.left < stage.left - 1 || r.right > stage.right + 1));
    return {
      overflow: Math.max(0, document.body.scrollWidth - innerWidth),
      clipped: clipped.map(word => word.textContent),
      inView: cue.top >= stage.top - 1 && cue.bottom <= stage.bottom + 1,
      aligned: Math.abs((cue.top + cue.bottom) / 2 - guide) <= 2,
      marker: Math.round((guide - stage.top) * 100 / stage.height),
      width: Math.round(paper.getBoundingClientRect().width * 100 / stage.width),
      gap: Math.round(parseFloat(style.lineHeight) * 100 / font),
      legible: font >= 24 && font <= expected.size,
    };
  }, prefs)).toEqual({
    overflow: 0, clipped: [], inView: true, aligned: true, marker: prefs.marker, width: prefs.width, gap: prefs.gap, legible: true,
  });
}

test('local Arabic import keeps the reading cue through quick resize, reload and layout reset', async ({ page }) => {
  await page.goto('/prompter/index.html');
  await importScript(page);
  const initial = await preferences(page);
  expect(initial).toMatchObject({ size: 76, gap: 155 });
  await verifyReading(page, initial);
  await page.locator('#fontUp').click();
  const larger = await preferences(page);
  expect(larger.size).toBeGreaterThan(initial.size);
  await expect(page.locator('#paper')).toHaveCSS('font-size', larger.size + 'px');
  await verifyReading(page, larger);
  await page.locator('#fontDown').click();
  await verifyReading(page, initial);
  await page.locator('#options').click();
  await expect(page.locator('#size')).toHaveAttribute('min', '24');
  await expect(page.locator('#size')).toHaveAttribute('max', '180');
  await page.locator('#size').fill('24');
  await expect(page.locator('#paper')).toHaveCSS('font-size', '24px');
  await page.locator('#size').fill('106');
  await page.locator('#width').fill('70');
  await page.locator('#lineGap').fill('185');
  await page.locator('#marker').fill('45');
  await page.locator('#advance').setChecked(!initial.advance);
  await page.locator('#settings .close.primary').click();
  const custom = { size: 106, width: 70, gap: 185, marker: 45, advance: !initial.advance };
  await verifyReading(page, custom);
  await page.reload();
  await expect.poll(() => preferences(page)).toEqual(custom);
  await importScript(page);
  await verifyReading(page, custom);
  await page.locator('#options').click();
  await page.locator('#resetLayout').click();
  await verifyReading(page, initial);
  await page.reload();
  await expect.poll(() => preferences(page)).toEqual(initial);
});

test('large Arabic text fits mobile and tablet while the live 1080p presenter follows the controls', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/prompter/index.html');
  await importScript(page);
  const [display] = await Promise.all([page.waitForEvent('popup'), page.locator('#display').click()]);
  await display.setViewportSize({ width: 1920, height: 1080 });
  await expect(display.locator('#paper')).toContainText('هنا القدس');
  await expect(display.locator('footer')).toBeHidden();
  await page.locator('#options').click();
  await page.locator('#size').fill('180');
  await page.locator('#width').fill('85');
  await page.locator('#lineGap').fill('170');
  await page.locator('#marker').fill('40');
  await page.locator('#advance').check();
  await page.locator('#settings .close.primary').click();
  const large = { size: 180, width: 85, gap: 170, marker: 40, advance: true };
  for (const [width, height] of [[320, 640], [768, 1024]]) {
    await page.setViewportSize({ width, height });
    await verifyReading(page, large);
    await expect(page.locator('#fontUp')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('#fontDown')).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('reader-' + width + '.png') });
  }
  await verifyReading(display, large);
  await expect(display.locator('#paper')).toHaveCSS('font-size', '180px');
  await display.screenshot({ path: info.outputPath('presenter-1080p.png') });
  await page.locator('#seek').fill('995');
  await page.locator('#toggle').click();
  await expect(page.locator('#title')).toHaveText(script.items[1].title);
  await expect(display.locator('#paper')).toHaveText(script.items[1].text);
  await display.close();
});
