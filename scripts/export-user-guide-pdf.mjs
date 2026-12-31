#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { register } from 'tsx/esm/api';

const unregister = register();
const { GUIDE_FIGURES } = await import('../src/content/userGuideFigures.ts');
const { GUIDE_CHAPTERS, GUIDE_PARTS, GUIDE_TITLE } = await import('../src/content/userGuide.ts');
const { guideEntry, guideMetadata, guideScreenName, roleName, tourTitle } = await import('../src/shared/userGuideTools.ts');
const metadata = guideMetadata();
unregister();

const root = new URL('../', import.meta.url);
const output = new URL('public/guides/madar-user-guide-ar.pdf', root);
const manifestOutput = new URL('public/guides/madar-user-guide-ar.json', root);
const font = (subset, weight) => readFileSync(new URL('node_modules/@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-' + subset + '-' + weight + '-normal.woff2', root)).toString('base64');
const brandIcon = readFileSync(new URL('public/icon-192.png', root)).toString('base64');
const escape = (text) => String(text).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const items = (tag, values) => `<${tag}>${values.map((value) => `<li>${value}</li>`).join('')}</${tag}>`;
const link = (id, title) => `<a href="#${escape(id)}">${escape(title)}</a>`;
const chaptersFor = (part) => GUIDE_CHAPTERS.filter((chapter) => chapter.part === part.id);

function renderBlock(block) {
  switch (block.kind) {
    case 'p': return `<p>${escape(block.text)}</p>`;
    case 'sub': return `<h5>${escape(block.text)}</h5>`;
    case 'steps': return items('ol', block.items.map(escape));
    case 'list': return items('ul', block.items.map(escape));
    case 'tip':
    case 'warning': return `<aside class="${block.kind}"><strong>${block.kind === 'warning' ? 'تنبيه' : 'نصيحة'}</strong> ${escape(block.text)}</aside>`;
    case 'screen': return `<p class="route">في مدار · ${escape(guideScreenName(block.screen))}</p>`;
    case 'screens': return items('ul', block.items.map((item) => `<strong>${escape(guideScreenName(item.screen))}</strong> · ${escape(item.text)}`));
    case 'tour': return `<p class="route">جولة تفاعلية في المساعدة · ${escape(tourTitle(block.tour))}</p>`;
    case 'see': return `<p class="route">اقرأ أيضًا · ${block.entries.map((id) => link(id, guideEntry(id)?.title ?? id)).join('، ')}</p>`;
    case 'setup': return '<p class="route">افتح «الإعداد السريع» من الرئيسية أو المساعدة.</p>';
  }
}

function renderFigures(entry) {
  return (GUIDE_FIGURES[entry.id] ?? []).map((figure) => {
    const image = readFileSync(new URL('public/guides/screens/' + figure.file, root)).toString('base64');
    return "<figure" + (figure.layout === 'mobile' ? ' class="mobile"' : '') + ">"
      + '<img src="data:image/png;base64,' + image + '" alt="' + escape(figure.caption) + '">'
      + '<figcaption>' + escape(figure.caption) + '</figcaption></figure>';
  }).join('');
}

const toc = GUIDE_PARTS.map((part) => `<div><h3>${escape(part.title)}</h3>${items('ul', chaptersFor(part).map((chapter) => link(chapter.id, chapter.title)))}</div>`).join('');
const contents = GUIDE_PARTS.map((part) => `<section class="part" aria-labelledby="part-${part.id}"><h2 id="part-${part.id}">${escape(part.title)}</h2>${chaptersFor(part).map((chapter) => `
  <section id="${chapter.id}"><h3>${escape(chapter.title)}</h3><p class="intro">${escape(chapter.intro)}</p>
  ${chapter.roles?.length ? `<p class="route">${escape(chapter.roles.map(roleName).join('، '))}</p>` : ''}
  ${chapter.entries.map((entry) => `<article id="${entry.id}"><h4>${escape(entry.title)}</h4>${entry.body.map(renderBlock).join('')}${renderFigures(entry)}</article>`).join('')}</section>`).join('')}</section>`).join('');

const fonts = [400, 700].flatMap((weight) => ['latin', 'arabic'].map((subset) => `
  @font-face { font-family: Madar; font-weight: ${weight}; src: url(data:font/woff2;base64,${font(subset, weight)});
    ${subset === 'arabic' ? 'unicode-range: U+0600-06FF,U+0750-077F,U+08A0-08FF,U+FB50-FDFF,U+FE70-FEFF;' : ''} }`)).join('');

const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${escape(GUIDE_TITLE)} · مدار</title><style>
  ${fonts}
  @page { size: A4; margin: 16mm 17mm 17mm;
    @bottom-right { content: 'مدار  /  دليل الاستخدام'; font: 9pt Madar; color: #415269; }
    @bottom-left { content: counter(page); font: 9pt Madar; color: #415269; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; font: 11.5pt/1.62 Madar, sans-serif; color: #16243a; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  h1,h2,h3,h4,h5 { line-height: 1.25; margin: 0; break-after: avoid; }
  h1 { font-size: 36pt; color: #102b44; } h2 { font-size: 24pt; color: #102b44; margin: 0 0 7mm; }
  h3 { font-size: 17pt; margin: 7mm 0 2mm; color: #134e61; } h4 { font-size: 13pt; margin: 4mm 0 2mm; } h5 { font-size: 11.5pt; margin: 4mm 0 1mm; }
  p { margin: 0 0 2.8mm; widows: 2; orphans: 2; }
  ul, ol { padding-inline-start: 7mm; margin: 0 0 3mm; } li { padding-inline-start: 0.6mm; margin-bottom: 1mm; break-inside: avoid; }
  article + article { margin-top: 4mm; }
  .cover { min-height: 240mm; padding: 17mm 11mm; border-block-start: 3mm solid #0e7490; break-after: page; }
  .cover img { width: 24mm; height: 24mm; margin-bottom: 20mm; } .cover .brand { color: #0e6074; font-weight: 700; font-size: 17pt; }
  .cover h1 { margin-bottom: 6mm; } .cover p { max-width: 125mm; }
  .cover .quick { background: #edf5f7; margin-top: 14mm; padding: 5mm 6mm; border-inline-start: 1mm solid #0e7490; }
  .part { break-before: page; } .part h2 { padding-bottom: 3mm; border-block-end: 1mm solid #0e7490; }
  .toc { columns: 2; column-gap: 9mm; } .toc div { break-inside: avoid; } .toc h3 { font-size: 14pt; }
  figure { margin: 5mm 0; break-inside: avoid; }
  figure img { display: block; width: 100%; border: .35mm solid #c9d7de; border-radius: 1mm; }
  figure.mobile { max-width: 66mm; margin-inline: auto; }
  figcaption { margin-top: 2mm; font-size: 10pt; text-align: center; color: #415269; }
  .intro,.route { color: #47566b; } .intro { break-after: avoid; } .route { font-size: 10.25pt; }
  a { color: #075b75; text-decoration-thickness: .5pt; text-underline-offset: 2pt; }
  aside { margin: 3mm 0; padding: 2mm 4mm; border-inline-start: 1mm solid #168097; background: #edf5f7; break-inside: avoid; }
  aside.warning { background: #fff5e7; border-color: #a55710; }
</style></head><body>
<header class="cover"><img alt="شعار مدار" src="data:image/png;base64,${brandIcon}"><p class="brand">مدار · لوحة التحكم للمنصة · الإصدار <bdi>${escape(metadata.releaseVersion)}</bdi></p>
<h1>دليل الاستخدام</h1><p>مرجع الموظف والمشرف وفرق التحرير والإنتاج والكنترول ومديري المحطات.</p>
<p class="route">نسخة المحتوى: <bdi>${escape(metadata.contentRevision)}</bdi> · تاريخ مراجعة المحتوى: <bdi>${escape(metadata.contentDate)}</bdi></p>
<div class="quick"><h3>ابدأ برحلة عملك</h3><p>${link('journey-assignment', 'المهام والتكليفات')} · ${link('journey-work-log', 'سجل العمل')} · ${link('journey-news', 'الخبر والنشرة')} · ${link('journey-program', 'البرنامج والحلقة')} · ${link('journey-air', 'الاستديو والبث')} · ${link('journey-field-offline', 'الجوال دون اتصال')}</p></div>
<p>داخل التطبيق، افتح «المساعدة ← دليل الاستخدام» للبحث وفتح الشاشات والجولات التفاعلية.</p></header>
<nav aria-label="فهرس الدليل"><h2>المحتويات</h2><div class="toc">${toc}</div></nav>
<main>${contents}</main></body></html>`;

mkdirSync(new URL('.', output), { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM });
try {
  const page = await browser.newPage();
  await page.setContent(html, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  const brokenLinks = await page.locator('a[href^="#"]').evaluateAll((links) => links.filter((link) => !document.getElementById(link.hash.slice(1))).map((link) => link.hash));
  if (brokenLinks.length) throw new Error('Broken PDF anchors: ' + brokenLinks.join(', '));
  await page.pdf({ path: fileURLToPath(output), printBackground: true, preferCSSPageSize: true, tagged: true, outline: true });
  const sha256 = createHash('sha256').update(readFileSync(output)).digest('hex');
  writeFileSync(manifestOutput, JSON.stringify({ ...metadata, sha256 }, null, 2) + '\n');
  console.log(fileURLToPath(output));
  console.log(fileURLToPath(manifestOutput));
} finally {
  await browser.close();
}
