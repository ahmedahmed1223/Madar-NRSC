import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { AiFormattedAnswer } from '../../src/components/aiWorkspace/AiFormattedAnswer';

const render = (text: string) => renderToStaticMarkup(createElement(AiFormattedAnswer, { text }));

it('formats mixed-direction responses and preserves paragraph and list boundaries', () => {
  const html = render('# خطة اليوم\n\nراجع **المصادر** و*الأرقام*.\nسطر ثان\n- العنوان\n- المقدمة\n3. Read `data.json`\n4. Review');
  expect(html).toContain('<h2 dir="auto">خطة اليوم</h2>');
  expect(html).toContain('<strong>المصادر</strong>');
  expect(html).toContain('<em>الأرقام</em>');
  expect(html).toContain('.\nسطر ثان</p>');
  expect(html).toContain('<ul');
  expect(html).toContain('<ol start="3"');
  expect(html.match(/<li /g)).toHaveLength(4);
  expect(html).toContain('<code dir="ltr">data.json</code>');
});

it('keeps table headers and cell content, leaving malformed rows visible', () => {
  const html = render('| البند | الحالة |\n| :--- | ---: |\n| **خبر** | قيد المراجعة |\n| صف | أوسع | مهم |');
  expect(html).toContain('<table');
  expect(html).toContain('scope="col"');
  expect(html).toContain('<strong>خبر</strong>');
  expect(html).toContain('قيد المراجعة');
  expect(html).toContain('أوسع | مهم');
  expect(render('أ | ب\nليست جدولاً')).not.toContain('<table');
});

it('renders streamed fences as literal code with a copy action and no executable markup', () => {
  const code = '<img src="https://example.org/photo.jpg"> **bold**';
  for (const end of ['', '\n```\n## متابعة']) {
    const html = render('```html\n' + code + end);
    expect(html).toContain('نسخ الكود');
    expect(html).toContain('&lt;img src=');
    expect(html).toContain('**bold**');
    expect(html).not.toMatch(/<(img|strong)[ >]/);
  }
});

it('never creates links or requests resources from answer text', () => {
  const html = render('<script>alert(1)</script>\n[مصدر](https://example.org/)\n![صورة](https://example.org/img)\n<iframe src="/local"></iframe>');
  expect(html).toContain('&lt;script&gt;');
  expect(html).not.toMatch(/<(a|img|script|iframe)[ >]/);
});

it('renders quotes and horizontal rules without treating them as lists or raw HTML', () => {
  const html = render('> اقتباس **مهم**\n> سطر ثان\n\n---\n\nنص <b>خام</b>');
  expect(html).toContain('<blockquote dir="auto">');
  expect(html).toContain('<strong>مهم</strong>');
  expect(html).toContain('<hr/>');
  expect(html).not.toContain('<b>');
});
