import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';
import { dmChannel } from '../../src/shared/chat';

test('mobile messaging organizes a conversation privately and searches its shared content', async ({ browser }, testInfo) => {
  const { page, close, errors } = await signIn(browser, 'editor@akhbar.tv', {
    viewport: { width: 390, height: 844 },
    beforeNavigate: async page => {
      await page.addInitScript(() => {
        if (!navigator.mediaDevices) return;
        const contexts: AudioContext[] = [];
        Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
          const context = new AudioContext();
          contexts.push(context);
          const oscillator = context.createOscillator();
          const output = context.createMediaStreamDestination();
          oscillator.connect(output);
          oscillator.start();
          await context.resume();
          return output.stream;
        } });
      });
    },
  });
  try {
    await openNav(page, 'المراسلات');
    await page.getByRole('navigation', { name: 'المحادثات' }).getByRole('button', { name: /^عام/ }).click();
    const thread = page.getByRole('region', { name: 'محادثة عام', exact: true });
    const list = page.getByRole('navigation', { name: 'المحادثات' });
    const organize = thread.getByLabel('تنظيم المحادثة', { exact: true });
    const text = 'راجعت عفيفة نص أحمد https://example.com/assignment';
    await thread.getByLabel('نص الرسالة').fill(text);
    await thread.getByRole('button', { name: 'إرسال', exact: true }).click();
    const original = thread.locator('[data-chat-message]').filter({ hasText: text });
    await expect(original).toBeVisible();
    await expect(original.getByRole('link', { name: 'https://example.com/assignment' })).toHaveAttribute('href', 'https://example.com/assignment');
    await expect(original.getByRole('img', { name: 'وصلت إلى خادم مدار' })).toBeVisible();
    await original.getByRole('button', { name: 'حفظ الرسالة', exact: true }).click();
    await expect(original.getByRole('button', { name: 'إزالة الرسالة من المحفوظة' })).toHaveAttribute('aria-pressed', 'true');

    await thread.getByRole('button', { name: 'العودة إلى المحادثات' }).click();
    await list.getByText('بحث في كل المحادثات').click();
    const across = page.getByRole('dialog', { name: 'بحث في كل المحادثات' });
    await across.getByRole('searchbox').fill('عفيفة');
    await across.getByRole('button', { name: 'الروابط' }).click();
    await across.getByText('عرض في المحادثة').first().click();
    await page.getByText('العودة إلى نتائج البحث').click();
    await expect(across.getByRole('searchbox')).toHaveValue('عفيفة');
    await expect(across.getByText('عرض في المحادثة').first()).toBeFocused();
    await page.keyboard.press('Escape');
    const composerShortcut = thread.getByLabel('نص الرسالة');
    await composerShortcut.focus();
    await composerShortcut.press('Control+f');
    const search = page.getByRole('dialog', { name: 'البحث والمحتوى المشترك' });
    await search.getByRole('searchbox').fill('عفيفه إحمد');
    await search.getByRole('button', { name: 'بحث', exact: true }).click();
    await expect(search.getByRole('list', { name: 'نتائج المحادثة' })).toContainText(text);
    await search.getByRole('button', { name: 'الروابط', exact: true }).click();
    await expect(search.getByRole('link', { name: 'https://example.com/assignment' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('shared-links-mobile.png'), animations: 'disabled' });
    await search.getByRole('button', { name: 'إغلاق', exact: true }).click();
    await expect(composerShortcut).toBeFocused();

    await thread.getByLabel('مرفقات الرسالة', { exact: true }).click();
    await thread.getByRole('button', { name: 'ملاحظة صوتية', exact: true }).click();
    const voice = page.getByRole('dialog', { name: 'ملاحظة صوتية', exact: true });
    const hasRecorder = await page.evaluate(() => typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia);
    if (browser.browserType().name() === 'webkit' && !hasRecorder) {
      await expect(voice).toContainText('يمكنك إرفاق ملف صوتي');
      // PCM, 8 kHz mono, 100 ms of silence for WebKit builds without capture.
      const wav = Buffer.concat([Buffer.from('524946466406000057415645666d74201000000001000100401f0000803e0000020010006461746140060000', 'hex'), Buffer.alloc(1600)]);
      await voice.getByLabel('اختيار ملف صوتي').setInputFiles({ name: 'voice.wav', mimeType: 'audio/wav', buffer: wav });
    } else {
      await voice.getByRole('button', { name: 'تسجيل ملاحظة صوتية', exact: true }).click();
      await expect(voice.getByRole('status')).toContainText('1 ثانية', { timeout: 7_000 });
      await voice.getByRole('button', { name: 'إيقاف التسجيل', exact: true }).click();
    }
    await expect(voice.getByLabel('معاينة الملاحظة الصوتية')).toBeVisible();
    await voice.getByRole('button', { name: 'إرفاق التسجيل', exact: true }).click();
    await expect(thread.getByText('جاهز', { exact: true })).toBeVisible();
    await thread.getByRole('button', { name: 'إرسال', exact: true }).click();
    const player = thread.getByRole('log').getByLabel('مرفق صوتي');
    await expect(player).toBeVisible();
    const voiceFile = await page.request.get((await player.getAttribute('src'))!);
    expect(voiceFile.headers()['content-type']).toMatch(/^audio\//);

    await organize.click();
    await thread.getByRole('button', { name: 'تثبيت المحادثة', exact: true }).click();
    await thread.getByRole('button', { name: 'العودة إلى المحادثات' }).click();
    await expect(list.getByRole('heading', { name: 'المثبّتة', exact: true })).toBeVisible();
    await list.getByRole('button', { name: /^الرسائل المحفوظة/ }).click();
    const saved = page.getByRole('dialog', { name: 'الرسائل المحفوظة', exact: true });
    await expect(saved.getByRole('list')).toContainText(text);
    await saved.getByRole('button', { name: 'إزالة من المحفوظة', exact: true }).click();
    await expect(saved.getByText('لا رسائل محفوظة متاحة.')).toBeVisible();
    await saved.getByRole('button', { name: 'إغلاق', exact: true }).click();
    await list.getByRole('button', { name: 'مباشرة', exact: true }).click();
    await expect(list.getByRole('button', { name: /^عام/ })).toHaveCount(0);
    await list.getByRole('button', { name: 'القنوات', exact: true }).click();
    await list.getByRole('button', { name: /^عام/ }).click();
    await organize.click();
    await thread.getByRole('button', { name: 'أرشفة المحادثة', exact: true }).click();
    await expect(list.getByRole('button', { name: /^عام/ })).toHaveCount(0);
    await list.getByRole('button', { name: /^المؤرشفة/ }).click();
    await expect(list.getByRole('button', { name: /^عام/ })).toBeVisible();

    const second = await signIn(browser, 'editor@akhbar.tv');
    try {
      await second.page.goto('/messages');
      const synced = second.page.getByRole('navigation', { name: 'المحادثات' });
      await synced.getByRole('button', { name: /^المؤرشفة/ }).click();
      await expect(synced.getByRole('button', { name: /^عام/ })).toBeVisible();
    } finally {
      await second.close();
    }
    await list.getByRole('button', { name: /^عام/ }).click();
    await organize.click();
    await thread.getByRole('button', { name: 'إعادة إلى المحادثات', exact: true }).click();
    await thread.getByRole('button', { name: 'العودة إلى المحادثات' }).click();
    await list.getByRole('button', { name: 'الكل', exact: true }).click();
    await expect(list.getByRole('button', { name: /^عام/ })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.setViewportSize({ width: 320, height: 760 });
    await list.getByRole('button', { name: /^عام/ }).click();
    const composer = thread.getByLabel('نص الرسالة', { exact: true });
    const bottomBar = page.getByRole('navigation', { name: 'التنقل السفلي السريع' });
    await expect.poll(async () => (await composer.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(135);
    await thread.getByLabel('مرفقات الرسالة', { exact: true }).click();
    await thread.getByRole('button', { name: 'إدراج رمز تعبيري' }).click();
    await expect(thread.getByRole('searchbox', { name: 'بحث عن رمز تعبيري' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(composer).toBeFocused();
    await expect.poll(async () => (await composer.locator("xpath=ancestor::form").boundingBox())?.height ?? Infinity).toBeLessThanOrEqual(82);
    await expect.poll(async () => {
      const urgent = await thread.getByLabel(/رسالة عاجلة/).boundingBox();
      const bar = await bottomBar.boundingBox();
      return !!urgent && !!bar && urgent.y + urgent.height <= bar.y;
    }).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test('opens exact archived-window notifications and supports private pins, reactions and stickers', async ({ browser }, testInfo) => {
  const sender = await signIn(browser, 'editor@akhbar.tv');
  let recipient: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const senderId = (await (await sender.page.request.get('/api/v1/auth/me')).json()).user.id;
    const { collections } = await (await sender.page.request.get('/api/v1/data')).json();
    const recipientId = collections.users.find((row: { d: { email: string } }) => row.d.email === 'reporter@akhbar.tv')?.id;
    expect(recipientId).toBeTruthy();
    const channel = dmChannel(senderId, recipientId);
    const prefix = 'msg-exact-' + Date.now();
    const ids = ['first', 'second', 'recent'].map(suffix => prefix + '-' + suffix);
    const old = new Set(ids.slice(0, 2));
    const labels = ['الرسالة المحفوظة من المناوبة الأولى', 'رسالة التنبيه القديمة الثانية', 'أحدث رسالة في هذه المحادثة'];
    const response = await sender.page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: ids.map((id, index) => ({
        c: 'messages', op: 'upsert', id, d: { channel, text: labels[index], isUrgent: index === 1 },
      })) },
    });
    expect((await response.json()).results.every((row: { ok: boolean }) => row.ok)).toBe(true);
    // Install the smaller local window before boot so the real notification route can find older messages.
    recipient = await signIn(browser, 'reporter@akhbar.tv', {
      viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
      beforeNavigate: async page => {
        await page.route('**/api/v1/data', async route => {
          const response = await route.fetch();
          const body = await response.json();
          if (response.ok()) body.collections.messages = body.collections.messages.filter((row: { id: string }) => !old.has(row.id));
          await route.fulfill({ response, json: body });
        });
      },
    });
    const page = recipient.page;
    await page.getByRole('button', { name: /المحادثة الداخلية.*رسالة جديدة/ }).click();
    await expect(page).toHaveURL(new RegExp('/entry/' + ids[2] + '$'));
    await expect(page.locator('[data-chat-message="' + ids[2] + '"]')).toHaveClass(/outline-blue/);

    const entryResponse = page.waitForResponse(http => http.url().includes('/api/v1/chat/entry/' + ids[0]) && http.request().method() === 'GET');
    await page.getByRole('button', { name: /^الإشعارات/ }).click();
    const notice = page.getByRole('listitem').filter({ hasText: labels[0] });
    await notice.getByRole('button', { name: /رسالة من/ }).click();
    expect((await entryResponse).ok()).toBe(true);
    const first = page.locator('[data-chat-message="' + ids[0] + '"]');
    await expect(first).toBeVisible();
    await expect(first).toHaveClass(/outline-blue/);

    // A different saved notification in the same thread still opens its exact earlier message.
    const nextOld = page.waitForResponse(http => http.url().includes('/api/v1/chat/entry/' + ids[1]) && http.request().method() === 'GET');
    await page.getByRole('button', { name: /^الإشعارات/ }).click();
    await page.getByRole('listitem').filter({ hasText: labels[1] }).getByRole('button', { name: /رسالة.*من/ }).click();
    await expect(page).toHaveURL(new RegExp('/entry/' + ids[1] + '$'));
    expect((await nextOld).ok()).toBe(true);
    const second = page.locator('[data-chat-message="' + ids[1] + '"]');
    await second.getByRole('button', { name: 'إضافة تفاعل' }).click();
    await second.getByRole('button', { name: 'إعجاب', exact: true }).click();
    await expect(second.getByRole('button', { name: /إعجاب/ })).toHaveAttribute('aria-pressed', 'true');
    await second.getByRole('button', { name: 'تثبيت الرسالة', exact: true }).click();
    await expect(page.getByRole('button', { name: labels[1], exact: true })).toBeVisible();

    const composer = page.getByLabel('نص الرسالة');
    await composer.fill('مسودة تبقى أثناء إرسال الملصق');
    await page.getByLabel('مرفقات الرسالة', { exact: true }).click();
    await page.getByRole('button', { name: 'الملصقات', exact: true }).click();
    await page.getByRole('button', { name: 'إرسال ملصق وصلت', exact: true }).click();
    await expect(composer).toHaveValue('مسودة تبقى أثناء إرسال الملصق');
    await expect(page.getByRole('log').getByText('وصلت', { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('message-actions-mobile.png'), animations: 'disabled' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: testInfo.outputPath('message-actions-desktop.png'), animations: 'disabled' });
    await page.getByRole('button', { name: 'إلغاء التثبيت', exact: true }).click();
    await expect(page.getByRole('button', { name: labels[1], exact: true })).toHaveCount(0);
    expect(recipient.errors).toEqual([]);
  } finally {
    await recipient?.close();
    await sender.close();
  }
});

test('an unread conversation resumes at the first unread message until the reader jumps to the newest', async ({ browser }) => {
  const sender = await signIn(browser, 'editor@akhbar.tv');
  try {
    const result = await sender.page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: Array.from({ length: 14 }, (_, index) => {
        const id = 'msg-unread-review-' + String(index).padStart(2, '0');
        return { c: 'messages', op: 'upsert', id, d: { id, channel: 'field', text: 'تقرير للعمل في المتابعة المشتركة ' + index } };
      }) },
    });
    expect((await result.json()).results.every((row: { ok: boolean }) => row.ok)).toBe(true);
  } finally {
    await sender.close();
  }
  const reader = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 750 } });
  try {
    await reader.page.goto('/messages/field');
    const thread = reader.page.getByRole('region', { name: /^محادثة / });
    await expect(thread.getByText('بداية الرسائل الجديدة', { exact: true })).toBeInViewport();
    const latest = thread.getByRole('button', { name: /الانتقال إلى أحدث الرسائل/ });
    await expect(latest).toContainText('14');
    await latest.click();
    await expect(latest).toHaveCount(0);
    await expect.poll(async () => {
      const snapshot = await (await reader.page.request.get('/api/v1/data')).json();
      return snapshot.collections.chatReads.some((row: { d: { seen: { field?: string } } }) => !!row.d.seen.field);
    }).toBe(true);
  } finally {
    await reader.close();
  }
});

test('direct conversations show the peer status, and the peer can hide it', async ({ browser }) => {
  const sender = await signIn(browser, 'editor@akhbar.tv');
  const peer = await signIn(browser, 'producer@akhbar.tv');
  try {
    const getPresence = async () => {
      const response = await sender.page.request.get('/api/v1/chat/presence?users=usr-4');
      return (await response.json())['usr-4'];
    };
    await expect.poll(getPresence).toMatchObject({ online: true, lastSeenAt: expect.any(String) });
    await sender.page.goto('/messages/dm%3Ausr-2%3Ausr-4');
    const thread = sender.page.getByRole('region', { name: /^محادثة / });
    await expect(thread.getByText('متصل الآن', { exact: true })).toBeVisible();

    await peer.page.goto('/messages');
    await peer.page.getByRole('button', { name: 'خصوصية حالة الاتصال' }).click();
    const privacy = peer.page.getByRole('dialog', { name: 'خصوصية حالة الاتصال' });
    const toggle = privacy.getByRole('switch', { name: 'إظهار حالة الاتصال وآخر ظهور للزملاء' });
    await expect(toggle).toBeChecked();
    await toggle.uncheck();
    await expect.poll(getPresence).toBeUndefined();
    await sender.page.reload();
    await expect(thread.getByText('متصل الآن', { exact: true })).toHaveCount(0);
    await toggle.check();
    await expect.poll(getPresence).toMatchObject({ online: true });
    await peer.page.request.post('/api/v1/auth/logout', { headers: { 'X-NRCS-Client': 'web' }, data: {} });
    await expect.poll(getPresence).toMatchObject({ online: false, lastSeenAt: expect.any(String) });
    await sender.page.reload();
    await expect(thread.getByText(/غير متصل · آخر ظهور/)).toBeVisible();
  } finally {
    await sender.close();
    await peer.page.context().close();
  }
});

test('disabling presence sharing cancels an in-flight heartbeat and preserves messaging', async ({ browser }) => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let requests = 0;
  let canceled = false;
  let finished = false;
  const account = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block',
    beforeNavigate: async page => {
      page.on('requestfailed', request => {
        if (new URL(request.url()).pathname.endsWith('/chat/presence/heartbeat')) canceled = true;
      });
      await page.route('**/api/v1/chat/presence/heartbeat', async route => {
        if (++requests > 1) return route.fulfill({ json: { ok: true } });
        await hold;
        try { await route.fulfill({ status: 401, json: { error: 'late heartbeat response' } }); }
        catch { /* No response is needed for an aborted browser request. */ }
        finally { finished = true; }
      });
    },
  });
  const { page } = account;
  try {
    await expect.poll(() => requests).toBe(1);
    await openNav(page, 'المراسلات');
    await page.getByRole('button', { name: 'خصوصية حالة الاتصال' }).click();
    const privacy = page.getByRole('dialog', { name: 'خصوصية حالة الاتصال' });
    const toggle = privacy.getByRole('switch', { name: 'إظهار حالة الاتصال وآخر ظهور للزملاء' });
    await expect(toggle).toBeChecked();
    await toggle.uncheck();
    await expect(toggle).not.toBeChecked();
    await expect.poll(() => canceled).toBe(true);
    release();
    await expect.poll(() => finished).toBe(true);
    await expect(privacy).toBeVisible();
    await expect(page.locator('#login-email')).toHaveCount(0);
    expect((await page.request.get('/api/v1/auth/me')).ok()).toBe(true);
    await toggle.check();
    await expect.poll(() => requests).toBe(2);
    await page.keyboard.press('Escape');
    expect(account.errors).toEqual([]);
  } finally { release(); await account.close(); }
});
