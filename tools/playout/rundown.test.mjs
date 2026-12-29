import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRundown } from './rundown.mjs';

const clip = { id: 's1', title: 'تقرير', mediaName: 'صوت وصورة.MP4', kind: 'video', duration: 12.5, end: 'next' };
const encode = (...playout) => JSON.stringify({ title: 'نشرة المساء', playout });

test('combined bulletin imports only playout rows, preserving order and gaps without commands or file links', () => {
  const text = JSON.stringify({
    title: ' نشرة المساء ', items: [{ title: 'خبر', text: 'المادة المقروءة' }],
    designs: [{ document: {} }], rundown: [{ cues: [] }], armed: true,
    playout: [
      { ...clip, src: 'file:///private', downloadable: true, reference: 'asset', type: 'take' },
      { title: 'مداخلة' },
      { title: 'شعار', mediaName: 'logo.png', kind: 'image', duration: 5, end: 'loop' },
      { title: 'صوت', mediaName: 'speech.wav', kind: 'audio', duration: 86400 },
    ],
  });
  assert.deepEqual(parseRundown('\uFEFF' + text), {
    title: 'نشرة المساء',
    rows: [
      { itemId: 's1', title: 'تقرير', mediaName: 'صوت وصورة.MP4', kind: 'video', duration: 12.5, end: 'next' },
      { itemId: '', title: 'مداخلة', mediaName: '', kind: 'placeholder', duration: 0, end: 'hold' },
      { itemId: '', title: 'شعار', mediaName: 'logo.png', kind: 'image', duration: 5, end: 'loop' },
      { itemId: '', title: 'صوت', mediaName: 'speech.wav', kind: 'audio', duration: 86400, end: 'hold' },
    ],
  });
});

test('the CG bulletin title works with an explicit playout section only', () => {
  const cg = { bulletinTitle: 'تجربة', rundown: [{ slug: 'عنوان', cues: [] }] };
  assert.throws(() => parseRundown(JSON.stringify(cg)));
  const result = parseRundown(JSON.stringify({ ...cg, playout: [{ title: 'مباشر', kind: 'placeholder', duration: 90 }] }));
  assert.equal(result.title, 'تجربة');
  assert.equal(result.rows[0].duration, 90);
  assert.equal(result.rows[0].mediaName, '');
});

test('only explicit, unambiguous bulletin IDs connect a local story to studio followers', () => {
  const row = (data) => parseRundown(JSON.stringify({title:'نشرة',playout:[clip],...data})).rows[0];
  const sync = {showId:'edition-2',storyId:'s1'};
  assert.deepEqual(row({bulletinId:'edition-2'}).sync,sync);
  assert.deepEqual(row({showId:'edition-2'}).sync,sync);
  assert.deepEqual(row({playout:{showId:'edition-2',items:[clip]}}).sync,sync);
  for(const data of [{}, {showId:'../other'}, {showId:3}, {showId:'x'.repeat(129)},
    {showId:'edition-2',bulletinId:'edition-3'}, {showId:'edition-2',kind:'episode'},
    {showId:'edition-2',kind:'EPISODE'}, {showId:'edition-2',episodeId:'edition-2'},
    {playout:{showId:'edition-2',kind:'episode',items:[clip]}},
    {showId:'edition-2',playout:[{...clip,id:''}]}, {showId:'edition-2',playout:[{...clip,id:'x'.repeat(129)}]},
    {playout:[{...clip,sync,source:{kind:'bulletin',id:'edition-2'}}]}]) {
    assert(!Object.hasOwn(row(data),'sync'));
  }
});

test('playout API items retain compound IDs, ignoring download authority and rejecting prompter or mixed rows', () => {
  const data = { title: 'حلقة', kind: 'episode', items: [{
    id: 'intro:asset-1', title: 'فاصل', mediaName: 'فاصل.mov', kind: 'video', duration: 20,
    downloadable: true, reference: 'asset-1',
  }] };
  assert.deepEqual(parseRundown(JSON.stringify(data)).rows, [
    { itemId: 'intro:asset-1', title: 'فاصل', mediaName: 'فاصل.mov', kind: 'video', duration: 20, end: 'hold' },
  ]);
  const copy = { id: 'intro', title: 'صوت', text: 'speech.wav' };
  for (const items of [[copy], [clip, copy], [{ ...copy, kind: 'placeholder' }], [{ ...copy, mediaName: 'speech.wav' }]])
    assert.throws(() => parseRundown(JSON.stringify({ ...data, items })));
  assert.throws(() => parseRundown(JSON.stringify({ ...data, playout: null })));
});

test('names must be single local basenames, including after JSON escape processing', () => {
  for (const mediaName of [undefined, null, '', ' ', '.', '..', 'C:local.mp4', 'dir\\a.mov', '/a', '../a',
    '\\\\share\\a.mp4', 'https://host/a', 'a:stream', 'clip.mp4 ', 'clip.mp4.', 'a?.mp4', 'aux.mov',
    'COM1.mp4', 'clip\u202Emp4', 'clip\u0000mp4', 'dir%2fclip.mp4', 'a'.repeat(241)]) {
    assert.throws(() => parseRundown(encode({ ...clip, mediaName })), String(mediaName));
  }
  assert.throws(() => parseRundown(encode(clip).replace('صوت وصورة.MP4', '..\\u005ca.mp4')));
  assert.throws(() => parseRundown(encode({ kind: 'placeholder', title: 'اتصال', mediaName: '../a' })));
});

test('invalid IDs, titles, seconds or policies reject the whole list without skipping the affected row', () => {
  for (const change of [
    { id: '../id' }, { id: 3 }, { id: 'a'.repeat(258) }, { title: ' ' }, { title: '<img>' },
    { title: 'abc\u2066' }, { title: 'x\ny' }, { title: 'x'.repeat(241) }, { kind: 'text' }, { end: 'play' },
    ...[undefined, null, '3', -1, 0, 86401].map(duration => ({ duration })),
  ]) assert.throws(() => parseRundown(encode(clip, { ...clip, id: 's2', ...change })));
  assert.throws(() => parseRundown(encode(clip, clip)));
  assert.throws(() => parseRundown(encode(clip).replace('12.5', '1e309')));
  assert.throws(() => parseRundown(encode({ title: 'مباشر', kind: 'placeholder', duration: -1 })));
});

test('invalid JSON, absent titles, empty or excessive lists fail without echoing private input', () => {
  for (const value of [null, {}, 'null', '[]', 'private-token', '{"title":"private-token"}', encode(),
    encode(null), JSON.stringify({ playout: [clip] }), JSON.stringify({ title: ' ', playout: [clip] }),
    encode(...Array(5001).fill({ title: 'اتصال' }))]) {
    assert.throws(() => parseRundown(value), error => error instanceof Error && !error.message.includes('private-token'));
  }
});
