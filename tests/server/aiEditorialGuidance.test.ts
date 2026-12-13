import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildEditorialStyleGuidance } from '../../src/server/aiEditorialGuidance';
import { buildAuthContext } from '../../src/server/auth';
import { applyStyleReplacements, checkEditorialStyleCompliance } from '../../src/shared/editorialStyleCheck';
import { createTestServer } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;

beforeAll(async () => {
  server = await createTestServer();
  const { db } = server;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', 'singleton', {
    ...settings.d,
    stations: [
      { id: 'st-gaza', name: 'غزة', linkedIds: [] },
      { id: 'st-beirut', name: 'بيروت', linkedIds: [] },
    ],
    moduleAccess: {
      ...settings.d.moduleAccess,
      editorialAi: { mode: 'everyone' },
    },
    editorialPublishing: {
      preferredTags: ['#عاجل'],
      stylebook: {
        numbers: 'arab',
        dates: 'iso',
        currencies: 'code-after',
        terms: [
          { term: 'أفاد مصادر', replacement: 'أفادت مصادر' },
          { term: 'عبارة مرفوضة', replacement: '' },
        ],
      },
    },
  }, settings.p, null);

  const editor = db.getRow('users', 'usr-2')!;
  db.writeRow('users', 'usr-2', {
    ...editor.d,
    stationId: 'st-gaza',
    departmentId: 'newsroom',
    customPermissions: ['news.view', 'news.edit_any'],
  }, editor.p, null);

  db.setMeta('aiStudio.editorialGovernance.v1', JSON.stringify({
    revision: 3,
    exemplars: [],
    reviews: [],
    prompts: [
      {
        key: 'news-style',
        title: 'دليل التحرير الصباحي',
        domain: 'news',
        scope: { domain: 'news', stationId: 'st-gaza', departmentId: 'newsroom' },
        revision: 2,
        activeVersion: 1,
        versions: [
          {
            number: 1,
            title: 'دليل التحرير الصباحي',
            body: 'التزم بالإيجاز وذكر المصدر المباشر.',
            status: 'published',
            createdAt: '2026-01-01T00:00:00Z',
            publishedAt: '2026-01-01T01:00:00Z',
            createdBy: 'usr-1',
            publishedBy: 'usr-2',
          },
          {
            number: 2,
            title: 'مسودة غير معتمدة',
            body: 'نص مسودة سرية لا يجب حقنه في الموجه.',
            status: 'draft',
            createdAt: '2026-01-02T00:00:00Z',
            createdBy: 'usr-1',
          },
        ],
      },
      {
        key: 'other-station-rule',
        title: 'تعليمة محطة أخرى',
        domain: 'news',
        scope: { domain: 'news', stationId: 'st-beirut', departmentId: 'newsroom' },
        revision: 1,
        activeVersion: 1,
        versions: [
          {
            number: 1,
            title: 'تعليمة محطة أخرى',
            body: 'يجب ألا تظهر لمحرر محطة غزة.',
            status: 'published',
            createdAt: '2026-01-01T00:00:00Z',
            publishedAt: '2026-01-01T01:00:00Z',
            createdBy: 'usr-3',
            publishedBy: 'usr-1',
          },
        ],
      },
    ],
  }));
});

afterAll(() => {
  server?.close();
});

it('builds combined guidance from stylebook rules and only scoped published instructions', () => {
  const actor = buildAuthContext(server.db, server.db.getRow('users', 'usr-2')!.d, 'sess-guidance');
  const guidance = buildEditorialStyleGuidance(server.db, actor, 'news');

  expect(guidance.styleText).toContain('الأرقام: عربية');
  expect(guidance.styleText).toContain('YYYY-MM-DD');
  expect(guidance.styleText).toContain('أفادت مصادر');
  expect(guidance.styleText).toContain('عبارة مرفوضة');

  expect(guidance.scopedRulesText).toContain('التزم بالإيجاز وذكر المصدر المباشر.');
  expect(guidance.scopedRulesText).not.toContain('نص مسودة سرية');
  expect(guidance.scopedRulesText).not.toContain('يجب ألا تظهر لمحرر محطة غزة');
  expect(guidance.labels).toEqual(['دليل الأسلوب المؤسسي', 'دليل التحرير الصباحي · 1']);
});

it('detects stylebook violations and applies replacements in plain text and HTML mode', () => {
  const stylebook = {
    numbers: 'keep' as const,
    dates: 'keep' as const,
    currencies: 'keep' as const,
    terms: [
      { term: 'الولايات المتحده', replacement: 'الولايات المتحدة' },
      { term: 'حسبما افاد', replacement: 'وفق ما أفاد' },
    ],
  };

  const dirtyText = 'أعلنت الولايات المتحده حسبما افاد المراسل.';
  const dirtyReport = checkEditorialStyleCompliance(dirtyText, stylebook);
  expect(dirtyReport.compliant).toBe(false);
  expect(dirtyReport.count).toBe(2);

  const fixedPlain = applyStyleReplacements(dirtyText, stylebook, false);
  expect(fixedPlain).toBe('أعلنت الولايات المتحدة وفق ما أفاد المراسل.');
  expect(checkEditorialStyleCompliance(fixedPlain, stylebook).compliant).toBe(true);

  const dirtyHtml = '<p>تصريح <strong>الولايات المتحده</strong> اليوم.</p>';
  const fixedHtml = applyStyleReplacements(dirtyHtml, stylebook, true);
  expect(fixedHtml).toBe('<p>تصريح <strong>الولايات المتحدة</strong> اليوم.</p>');
});
