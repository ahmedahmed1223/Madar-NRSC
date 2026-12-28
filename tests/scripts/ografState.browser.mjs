import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { buildRundownBundle } from '../../src/services/ografRundownBundle.ts';

// The pinned News Lower Third contains three reveals, but no authored loop.
// Exercise its real Studio runtime with just one additional declarative track
// in the disposable ZIP. Do not edit the checkout or use the incoming pin for
// the modified fixture. Its stage 2 badge should keep pulsing during UPDATE.
export async function loopingRundown(sample) {
  const zip = await JSZip.loadAsync(sample);
  const source = await zip.file('main.js').async('string');
  const descriptor = /^const exportedDescriptor = (.*);$/m.exec(source)?.[1];
  assert.ok(descriptor);
  const graphic = JSON.parse(descriptor);
  assert.equal(graphic.stepCount, 3);
  assert.equal(graphic.layers.every(layer => !layer.loop), true);
  const badge = graphic.layers.find(layer => layer.bindings.some(binding => binding.dataKey === 'liveTag'));
  badge.loop = {
    id: 'qa-pulse', name: 'QA pulse', durationFrames: 24, phaseOffsetFrames: 0, repeatCount: null,
    activation: { type: 'step', stepKeyframeId: graphic.stepKeyframeIds[1] },
    tracks: { opacity: [0, 12, 24].map(frame => ({
      id: 'pulse-' + frame, frame, value: frame === 12 ? 0.25 : 1, easing: 'linear',
    })) },
  };
  zip.file('main.js', source.replace(descriptor, () => JSON.stringify(graphic)));
  const bytes = await zip.generateAsync({ type: 'nodebuffer' });
  const hash = createHash('sha256').update(bytes).digest('hex');
  const payload = await buildRundownBundle([{
    id: 'loop-test', approvedOgraf: { candidateId: randomUUID(), revision: 1 },
    approvedOgrafUsage: { mode: 'static', values: [
      { key: 'liveTag', text: 'اختبار' }, { key: 'headline', text: 'قبل التحديث' }, { key: 'location', text: 'غزة' },
    ] },
  }], new AbortController().signal, async () => ({ bytes, hash }));
  return payload;
}

export async function checkStateActions(control, output) {
  await control.locator('#arrange').click();
  await control.locator('#confirmTakes').uncheck();
  await control.locator('#arrange').click();
  const command = action => control.locator('#program [data-action="' + action + '"]');
  const state = step => control.locator('#program-state').filter({ hasText: 'الخطوة ' + step + ' من 3' });
  const frame = output.frameLocator('iframe');
  const badge = frame.getByText('اختبار', { exact: true });
  const graphic = frame.locator('.ograf-web-player-stage > *');
  const outputActions = [];
  const log = message => {
    if (message.text().startsWith('fixture:')) outputActions.push(message.text());
  };
  output.on('console', log);
  async function observeLoop() {
    const values = await badge.evaluate(async element => {
      const result = [];
      const start = performance.now();
      while (performance.now() - start < 1150) {
        let opacity = 1;
        for (let node = element; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
        result.push(opacity);
        await new Promise(resolve => setTimeout(resolve, 42));
      }
      return result;
    });
    assert.ok(Math.max(...values) - Math.min(...values) > .3, 'Expected a moving badge during step 2: ' + values);
    assert.ok(values.some((n, i) => n > values[i - 1]) && values.some((n, i) => n < values[i - 1]));
  }
  async function show() {
    await command('play').click();
    assert.equal(await control.locator('#review').isVisible(),false);
    await state(1).waitFor();
    await graphic.evaluate(element => {
      const stop = element.stopAction.bind(element);
      element.stopAction = async options => {
        console.info('fixture:stop:' + options.skipAnimation);
        const result = await stop(options);
        console.info('fixture:stopped');
        return result;
      };
    });
    await command('next').click();
    await state(2).waitFor();
  }
  await control.locator('#play').click();
  await control.locator('#status[data-state=playing]').waitFor();
  await show();
  const original = await output.locator('iframe').elementHandle();
  await observeLoop();
  await control.getByLabel('Headline').fill('بعد التحديث');
  await control.locator('#update').click();
  await control.frameLocator('iframe').getByText('بعد التحديث', { exact: true }).waitFor();
  await frame.getByText('قبل التحديث', { exact: true }).waitFor();
  await command('update').click();
  await frame.getByText('بعد التحديث', { exact: true }).waitFor();
  await state(2).waitFor();
  await observeLoop();
  assert.ok(await original.evaluate(element => element.isConnected), 'UPDATE remounted the holding layer');
  await command('stop').click();
  await output.locator('body[data-state=stopped]').waitFor();
  assert.deepEqual(outputActions, ['fixture:stop:false', 'fixture:stopped']);
  assert.equal(await output.locator('iframe').count(), 0);
  await show();
  await observeLoop();
  await command('cut').click();
  await output.locator('body[data-state=stopped]').waitFor();
  assert.equal(await output.locator('iframe').count(), 0);
  assert.equal(outputActions.length, 2, 'CUT must not run the animated exit');
  output.off('console', log);
  await command('play').click();
  await state(1).waitFor();
  await graphic.evaluate(element => {
    const play = element.playAction.bind(element);
    element.playAction = () => play({ goto: 2, skipAnimation: false });
  });
  await command('next').click();
  await frame.getByText('غزة', { exact: true }).waitFor();
  await control.locator('#program-state').filter({ hasText: /الخطوة [23] من 3/ }).waitFor();
  assert.match(await control.locator('#program-state').innerText(), /الخطوة 3 من 3/);
  assert.ok(await command('next').isDisabled());
  await command('cut').click();
  await output.locator('body[data-state=stopped]').waitFor();
  console.log('PASS: authored OGraf state loop, PLAY > NEXT > UPDATE stays animated, OUT finishes and CUT bypasses OUT.');
}
