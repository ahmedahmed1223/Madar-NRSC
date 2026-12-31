import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GUIDE_CHAPTERS, GUIDE_PARTS, GUIDE_TITLE } from '../../src/content/userGuide';
import { GUIDE_FIGURES } from '../../src/content/userGuideFigures';
import { APP_VERSION } from '../../src/shared/releaseVersion';
import { guideLabel } from '../../src/shared/verificationLabels';
import { guideEntry, guideMetadata, guideToMarkdown, searchGuide } from '../../src/shared/userGuideTools';
import { HELP_ARTICLES } from '../../src/content/help';

const guide = (path: string) => new URL(`../../public/guides/${path}`, import.meta.url);
const copy = (id: string) => HELP_ARTICLES.find(article => article.id === id)?.sections.flatMap(section => section.steps).join('\n') ?? '';

describe('guide release metadata', () => {
  it('uses canonical guide content rather than a hardcoded revision', () => {
    const meta = guideMetadata();
    expect(meta.releaseVersion).toBe(APP_VERSION);
    expect(meta.contentRevision).toBe(guideLabel({ title: GUIDE_TITLE, parts: GUIDE_PARTS, chapters: GUIDE_CHAPTERS, figures: GUIDE_FIGURES }));
    expect(meta.contentDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(guideToMarkdown()).toContain(meta.contentRevision);
    expect(guideToMarkdown()).toContain(meta.releaseVersion);
    expect(guideToMarkdown()).toContain(meta.contentDate);
  });

  it('lists the exact released PDF bytes and metadata in a generated manifest', () => {
    const manifest = JSON.parse(readFileSync(guide('madar-user-guide-ar.json'), 'utf8'));
    const pdf = readFileSync(guide('madar-user-guide-ar.pdf'));
    expect(manifest).toEqual({ ...guideMetadata(), sha256: createHash('sha256').update(pdf).digest('hex') });
  });

  it('checks the actual PDF cover and resolves the actual chapter links', async () => {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = getDocument({ data: new Uint8Array(readFileSync(guide('madar-user-guide-ar.pdf'))), disableFontFace: true, useSystemFonts: false });
    try {
      const pdf = await task.promise;
      const cover = await pdf.getPage(1);
      const text = (await cover.getTextContent()).items.map(item => 'str' in item ? item.str : '').join(' ');
      expect(text).toContain(APP_VERSION);
      expect(text).toContain(guideMetadata().contentRevision);
      expect(text).toContain(guideMetadata().contentDate);
      const coverLinks = (await cover.getAnnotations()).filter(item => typeof item.dest === 'string');
      expect(coverLinks.length).toBeGreaterThanOrEqual(6);
      for (const item of coverLinks) expect(await pdf.getDestination(item.dest), item.dest).toBeTruthy();
      for (const chapter of GUIDE_CHAPTERS) expect(await pdf.getDestination(chapter.id), chapter.id).toBeTruthy();
    } finally { await task.destroy(); }
  }, 25_000);
});

describe('current workflow help', () => {
  it('does not prescribe fixed shift hours and describes the current leave flow', () => {
    expect(copy('roster')).not.toContain('06–14');
    expect(copy('roster')).toContain('ساعات الورديات');
    expect(copy('roster')).toContain('طلب إجازة');
    expect(copy('roster')).toContain('فتح طلبات التبديل');
    expect(searchGuide('إجازة').map(hit => hit.entry.id)).toContain('screen-my-roster');
  });
  it('distinguishes recorded uploads, measured local storage and remote evidence', () => {
    const guide = copy('system-monitor');
    expect(guide).toContain('حجم الوسائط المسجّل');
    expect(guide).toContain('ملفات محلية قِيست');
    expect(guide).toContain('وسائط لها دليل تخزين خارجي');
    expect(guide).toContain('لا يثبت');
    expect(searchGuide('حجم الوسائط المسجّل').map(hit => hit.entry.id)).toContain('screen-settings');
  });
  it('explains HR authority, unknown data, and planning without inventing attendance or payroll', () => {
    expect(copy('roster')).toContain('العرض لا يمنح صلاحية الاعتماد أو التعديل');
    expect(copy('roster')).toContain('الجدول المنشور ليس حضورًا فعليًا أو كشف رواتب');
    expect(copy('roster')).toContain('غير المعلوم لا يعني صفرًا');
    expect(searchGuide('الموارد البشرية').map(hit => hit.entry.id)).toContain('screen-roster');
    expect(guideEntry('screen-roster')?.screens).toContain('hr');
    expect(guideEntry('screen-roster')?.body).toContainEqual({ kind: 'screen', screen: 'hr' });
    expect(copy('roster')).toContain('قبول الطلب لا ينشر التعديل');
    expect(copy('roster')).toContain('عند تهيئة التشفير');
    expect(copy('roster')).toContain('دون معاينة أو رابط عام');
    expect(copy('roster')).toContain('لا تُضاف تلقائيًا');
    expect(copy('roster')).toContain('تخصيص توقيت كل محطة ليس متاحًا بعد');
    expect(copy('roster')).toContain('العرض المقبول ليس تعيينًا منشورًا');
  });
  it('keeps production links and platform approvals separate from actual air or publishing', () => {
    expect(copy('production-cards')).toContain('العدد المعروض ليس إجماليًا مؤكدًا');
    expect(copy('editorial-tools')).toContain('اعتماد النص لا يعني النشر أو التسليم');
    expect(searchGuide('العناصر المرتبطة').map(hit => hit.entry.id)).toContain('screen-work-focus');
    expect(searchGuide('مركز الإنتاج').map(hit => hit.entry.id)).toContain('screen-production-center');
    expect(copy('production-center')).toContain('حتى إذا لم ترتبط بمحدد');
  });
  it('explains the separate duplicate-trash grant and restore in both guides', () => {
    expect(copy('reports-audit')).toContain('تحتاج الاستعادة صلاحية منفصلة');
    expect(copy('reports-audit')).toContain('30 يومًا');
    expect(guideEntry('screen-work-log')?.body.some(block=>block.kind==='steps'&&block.items.some(step=>step.includes('لا تعتمد المُستعاد تلقائيًا')))).toBe(true);
  });
  it('describes the currently enabled search path, not a promised rollout', () => {
    expect(copy('search-guide')).toContain('البحث المفهرس مؤجل');
    expect(copy('search-guide')).toContain('البحث المعتاد');
  });
});
