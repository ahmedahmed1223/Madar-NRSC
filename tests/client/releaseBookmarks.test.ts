import { describe, expect, it } from 'vitest';
import { RELEASES, type Release } from '../../src/content/whatsNew';
import { releaseBookmarks } from '../../src/services/releaseBookmarks';
import { filteredReleases, releaseNotesDocument } from '../../src/services/documents/releaseNotes';

const former = 'قراءة سجلات المحطة والموظف بكفاءة أعلى مع حفظ التبعية التاريخية والصلاحيات.';
const id = '10.9.0:JAO9tSmYpnch';
const rewritten = 'تفتح تقارير الموظفين والمحطات بكفاءة أكبر، مع الحفاظ على صلاحيات الاطلاع ونسبة كل إنجاز إلى القسم والمحطة وقت تسجيله.';

describe('release note identities', () => {
  it('keeps rewritten items unique independent of their position and screen', () => {
    const releases = filteredReleases(RELEASES, '', 'all').filter(release => /^10\.(?:[0-9]|10)\./.test(release.version));
    const entries = releases.flatMap(release => release.items);
    expect(entries).toHaveLength(154);
    expect(new Set(entries.map(item => item.id?.split(':')[1])).size).toBe(entries.length);
    const carried = releases.find(release => release.version === '10.10.1')!;
    expect(carried.items.filter(item => item.id?.startsWith('10.10.0:'))).toHaveLength(15);
    for (const release of releases) for (const item of release.items) {
      if (release === carried && item.id?.startsWith('10.10.0:')) continue;
      expect(item.id?.startsWith(release.version + ':')).toBe(true);
    }
  });

  it('resolves saved text from 10.10.1 and retains IDs from the original candidate', () => {
    const original = '10.10.0:oGwEi2BQ/4By';
    const phone = 'يؤجّل مدار تحميل اختصارات القائمة الجانبية وشاراتها حتى تفتحها أول مرة، ثم يحتفظ بحالتها عند إغلاقها.';
    const inbox = 'تظهر تنبيهاتك على زر الجرس، وتُحمّل لوحة التفاصيل عند فتحها.';
    const word = 'يمكنك تنزيل مستند Word من قائمة التصدير نفسها مع تقليل حجم الملفات التي يحمّلها المتصفح.';
    const marks = releaseBookmarks([original, phone, inbox, word], RELEASES);
    const notes = filteredReleases(RELEASES, '10.10.1', 'all');
    expect(notes.map(note => note.version)).toEqual(['10.10.1']);
    expect(notes[0].items.filter(item => marks.has(item.id!)).map(item => item.id)).toEqual([
      original, '10.10.1:BJz5Pf3g/Uun', '10.10.1:zDkKy1D1+e3r', '10.10.1:D6PSVFDQmFIg',
    ]);
  });

  it('preserves unknown and unchanged bookmarks and deduplicates aliases on repeated migrations', () => {
    const original = 'مكتب مواد الوكالات من خلاصات RSS/Atom وتحويل المادة إلى خبر.';
    const marks = releaseBookmarks([former, rewritten, id, original, former + ' ', 'future'], RELEASES);
    expect([...marks]).toEqual([id, original, former + ' ', 'future']);
    expect(releaseBookmarks([...marks], RELEASES)).toEqual(marks);
    const selected = filteredReleases(RELEASES, '10.9.0', 'all').map(release => ({
      ...release, sections: undefined, items: release.items.filter(item => marks.has(item.id ?? '')),
    }));
    const printed = JSON.stringify(releaseNotesDocument(selected, '', 'all'));
    expect(printed).toContain(rewritten);
    expect(printed).not.toContain(former);
  });

  it('leaves ambiguous historical aliases intact instead of choosing a release', () => {
    const entries: Release[] = ['10.9.0', '10.8.0'].map(version => ({
      version, title: version, date: '2026-12-30',
      items: [{ kind: 'new', text: version, id: version + ':JAO9tSmYpnch' }],
    }));
    expect([...releaseBookmarks([former], entries)]).toEqual([former]);
  });
});
