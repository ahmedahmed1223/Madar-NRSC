import { describe, expect, it } from 'vitest';
import { deviceDeliveryTips } from '../../src/services/push';

describe('deviceDeliveryTips', () => {
  it('tells iPhone browser users to install to the home screen first', () => {
    const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
    expect(deviceDeliveryTips(ua, false)[0]).toContain('الشاشة الرئيسية');
    expect(deviceDeliveryTips(ua, true)[0]).toContain('وضع التركيز');
  });
  it('gives Safari-on-Mac and Firefox their own hints', () => {
    expect(deviceDeliveryTips('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15', false)[0]).toContain('Safari');
    expect(deviceDeliveryTips('Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0', false)[0]).toContain('Firefox');
  });
  it('gives Android a battery-optimisation hint and always ends with the renew advice', () => {
    const tips = deviceDeliveryTips('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36', false);
    expect(tips[0]).toContain('البطارية');
    expect(tips.at(-1)).toContain('تجديد التسجيل');
  });
});
