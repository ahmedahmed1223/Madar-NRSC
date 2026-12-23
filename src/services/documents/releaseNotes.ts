import type { Release, ReleaseItem } from '../../content/whatsNew';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { matchesQuery, normalizeArabic } from '../../shared/search';
import type { DocBlock, DocSpec } from './model';

export const changeLabels = { new: 'جديد', improved: 'تحسين', fixed: 'إصلاح' };
type Filter = 'all' | ReleaseItem['kind'];
export const releaseDate = (date: string) =>
  new Date(date + 'T12:00:00').toLocaleDateString(appLocale(), { ...zoneOptions(), dateStyle: 'long' });

/** The page and the printed sheet share exactly the same selection, including matching sections. */
export function filteredReleases(releases: Release[], query: string, filter: Filter) {
  // A dotted version is an identifier. Tokenising 5.0.1 as three words also finds 5.10.0.
  const version = /^v?(\d+\.\d+(?:\.\d+)?)(?:\.)?$/i.exec(normalizeArabic(query).trim().replaceAll('٫', '.'))?.[1];
  const selected = version ? releases.filter(r => r.version === version || r.version.startsWith(version + '.')) : releases;
  return selected.map(release => {
    const matches = (item: ReleaseItem, sectionTitle?: string) =>
      (filter === 'all' || item.kind === filter) &&
      (!!version || !query.trim() || matchesQuery(query, release.version, release.title, sectionTitle, item.text));
    const sections = release.sections?.map(section => ({
      ...section, items: section.items.filter(item => matches(item, section.title)),
    })).filter(section => section.items.length);
    const items = sections ? sections.flatMap(section => section.items) : release.items.filter(item => matches(item));
    return { ...release, sections, items };
  }).filter(release => release.items.length);
}

export function releaseNotesDocument(releases: ReturnType<typeof filteredReleases>, query: string, filter: Filter): DocSpec {
  const blocks: DocBlock[] = [];
  for (const release of releases) {
    blocks.push({ t: 'heading', text: 'v' + release.version + ' · ' + release.title + ' · ' + releaseDate(release.date) });
    for (const section of release.sections ?? [{ title: '', items: release.items }]) {
      if (section.title) blocks.push({ t: 'paragraph', text: section.title, bold: true });
      blocks.push({ t: 'list', items: section.items.map(item => changeLabels[item.kind] + ' — ' + item.text) });
    }
  }
  return {
    title: 'ما الجديد في مدار', fileName: 'ملاحظات الإصدار',
    subtitle: [
      'عدد الإصدارات ' + releases.length, 'عدد التغييرات ' + releases.reduce((total, item) => total + item.items.length, 0),
      filter !== 'all' && changeLabels[filter], query.trim() && 'نتائج البحث عن «' + query.trim() + '»',
    ].filter(Boolean).join(' · '),
    blocks,
  };
}
