import { expect, type Locator } from '@playwright/test';

export async function expectTextContrast(target: Locator, pseudo?: "::placeholder") {
  const contrast = await target.evaluate((element, pseudo) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    const style = getComputedStyle(element, pseudo);
    const ancestors = [];
    for (let parent: Element | null = element; parent; parent = parent.parentElement) {
      ancestors.unshift(getComputedStyle(parent).backgroundColor);
    }
    function luminance() {
      const channels = Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3).map(channel => {
        const normalized = channel / 255;
        return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    }
    for (const color of ['white', ...ancestors]) {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    }
    const background = luminance();
    context.fillStyle = style.color;
    context.fillRect(0, 0, 1, 1);
    const foreground = luminance();
    return (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05);
  }, pseudo);
  expect(contrast, "Text contrast on the rendered solid surface").toBeGreaterThanOrEqual(4.5);
}
