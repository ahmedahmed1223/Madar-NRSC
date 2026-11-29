import { expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { canonicalMediaAsset, canonicalNewsItem } from '../../src/shared/mediaCompatibility';
import { departmentSettingsContext } from '../../src/shared/departments';
import { MIGRATIONS } from '../../src/server/dbMigrations';

it('normalizes legacy media URLs while keeping canonical URLs authoritative', () => {
  expect(canonicalMediaAsset({ id: 'm1', fileUrl: '/legacy.jpg' })).toEqual({ id: 'm1', url: '/legacy.jpg' });
  expect(canonicalMediaAsset({ id: 'm1', url: '/new.jpg', fileUrl: '/legacy.jpg' })).toEqual({ id: 'm1', url: '/new.jpg' });
});

it('normalizes legacy news video links without replacing an explicit modern list', () => {
  expect(canonicalNewsItem({ id: 'n1', videoUrl: '/clip.mp4' })).toMatchObject({
    id: 'n1', videos: [{ id: 'vid-legacy', kind: 'link', url: '/clip.mp4' }],
  });
  expect(canonicalNewsItem({ id: 'n1', videos: [], videoUrl: '/old.mp4' })).toEqual({ id: 'n1', videos: [] });
  expect(canonicalNewsItem({ id: 'n1', videos: [{ id: 'v2', title: 'Clip', kind: 'link', url: '/new.mp4' }], videoUrl: '/old.mp4' })).toMatchObject({
    videos: [{ id: 'v2', url: '/new.mp4' }],
  });
});

it('keeps department lookups bound to their settings instead of the last applied installation', () => {
  const first = departmentSettingsContext({ departments: [{ id: 'desk-a', name: 'First desk' }] });
  const second = departmentSettingsContext({ departments: [{ id: 'desk-b', name: 'Second desk' }] });
  expect(first.departmentIdOf({ department: 'First desk' })).toBe('desk-a');
  expect(second.departmentIdOf({ department: 'Second desk' })).toBe('desk-b');
  expect(first.departmentName('desk-a')).toBe('First desk');
});

it('normalizes only live media/news payloads without changing row metadata or history', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE entities(collection TEXT, id TEXT, data TEXT, version INTEGER, rev INTEGER, deleted INTEGER, updated_at TEXT);
      CREATE TABLE entity_history(collection TEXT, entity_id TEXT, version INTEGER, data TEXT);`);
    const insert = db.prepare('INSERT INTO entities VALUES (?, ?, ?, ?, ?, ?, ?)');
    insert.run('media', 'live-media', JSON.stringify({ id: 'live-media', fileUrl: '/a.jpg' }), 4, 77, 0, 'unchanged');
    insert.run('media', 'deleted-media', JSON.stringify({ id: 'deleted-media', fileUrl: '/old.jpg' }), 5, 78, 1, 'deleted');
    insert.run('news', 'live-news', JSON.stringify({ id: 'live-news', videoUrl: '/clip.mp4' }), 6, 79, 0, 'unchanged');
    db.prepare('INSERT INTO entity_history VALUES (?, ?, ?, ?)').run('news', 'live-news', 5, '{"videoUrl":"/history.mp4"}');
    const migration = MIGRATIONS.find(item => item.version === 15);
    expect(migration).toBeTruthy();
    db.exec(migration!.sql);
    const rows = db.prepare('SELECT * FROM entities ORDER BY id').all() as any[];
    const liveMedia = rows.find(row => row.id === 'live-media');
    expect(JSON.parse(liveMedia.data)).toEqual({ id: 'live-media', url: '/a.jpg' });
    expect([liveMedia.version, liveMedia.rev, liveMedia.updated_at]).toEqual([4, 77, 'unchanged']);
    expect(JSON.parse(rows.find(row => row.id === 'deleted-media').data)).toEqual({ id: 'deleted-media', fileUrl: '/old.jpg' });
    expect(JSON.parse(rows.find(row => row.id === 'live-news').data).videos[0].url).toBe('/clip.mp4');
    expect(db.prepare('SELECT data FROM entity_history').get()).toEqual({ data: '{"videoUrl":"/history.mp4"}' });
  } finally { db.close(); }
});
