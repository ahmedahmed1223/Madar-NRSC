import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

it('keeps one hundred native graphics drafts isolated, editable, and independently versioned', async () => {
  const { app, close } = await createTestServer({ MADAR_GRAPHICS_STUDIO_DRAFTS: 'true' });
  try {
    const author = await loginAgent(app,'admin@akhbar.tv');
    const peer = await loginAgent(app,'editor@akhbar.tv');
    const root = '/api/v1/graphics-studio/drafts';
    const drafts = Array.from({length:100}, (_,i) => ({
      id: 'scale-design-' + i,
      source: JSON.stringify({ name: 'تعريف الضيف ' + i, schemaVersion: 1, aspectRatio: '16:9',
        layers: [{ id: 'name', kind: 'text', value: 'اسم الضيف', field: 'guest', color: '#ffffff',
          alignment: 'right', direction: 'rtl', fontSize: 32, width: 400, height: 50, x: 10, y: 20, startMs: 0, endMs: 1000 }] }),
    }));
    for (const {id,source} of drafts) {
      await author.put(root + '/' + id).set('X-NRCS-Client','web').send({revision:0,source}).expect(200);
    }
    const items: {id:string}[] = (await author.get(root).expect(200)).body.items;
    expect(new Set(items.map(item => item.id))).toEqual(new Set(drafts.map(d => d.id)));
    for (const {id,source} of [drafts[0],drafts[49],drafts[99]]) {
      const path = root + '/' + id;
      expect((await author.get(path).expect(200)).body.source).toBe(source);
      await peer.get(path).expect(404);
      await author.put(path).set('X-NRCS-Client','web').send({revision:0,source}).expect(409);
    }
  } finally { close(); }
});
