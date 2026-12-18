import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { TelegramSourceBotSettings } from '../../src/components/settings/TelegramSourceBotSettings';

it('shows the four connection steps without a key, and clearly separates ingestion from sending', () => {
  const html = renderToStaticMarkup(createElement(TelegramSourceBotSettings));
  expect(html).toContain('id="telegram-source-bot-settings"');
  expect(html.match(/<li>/g)).toHaveLength(4);
  for (const term of ['BotFather', '/newbot', 'Webhook', 'لا تستخدم بوت التنبيهات', 'لا يُستورد الأرشيف السابق', 'اختبر العضوية']) {
    expect(html).toContain(term);
  }
});
