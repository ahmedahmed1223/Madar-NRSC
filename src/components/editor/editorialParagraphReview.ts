type Paragraph = { index: number; html: string; text: string };

function bodyFragment(html: string) {
  const fragment = document.createElement('template');
  fragment.innerHTML = html;
  return fragment.content;
}

export function editorialParagraphs(html: string): Paragraph[] {
  return Array.from(bodyFragment(html).children).flatMap((block, index) => {
    const text = block.textContent?.trim() ?? '';
    if (!text || block.localName !== 'p') return [];
    return [{ index, html: block.outerHTML, text }];
  });
}

export function replaceEditorialParagraph(html: string, index: number, original: string, replacement: string) {
  const template = document.createElement('template');
  template.innerHTML = html;
  const block = template.content.children.item(index);
  const text = replacement.trim();
  if (!text || block?.localName !== 'p' || block.outerHTML !== original) return null;
  block.textContent = text;
  return template.innerHTML;
}

const figuresAndQuotes = /[0-9٠-٩۰-۹]+(?:[.,٫٬:/%-][0-9٠-٩۰-۹]+)*|«[^»]{2,160}»|"[^"\r\n]{2,160}"/gu;

export function changedEditorialFacts(original: string, next: string) {
  const seen = new Map<string, number>();
  for (const value of original.match(figuresAndQuotes) ?? []) {
    seen.set(value, (seen.get(value) ?? 0) + 1);
  }
  for (const value of next.match(figuresAndQuotes) ?? []) {
    seen.set(value, (seen.get(value) ?? 0) - 1);
  }
  return Array.from(seen, ([value, difference]) => ({ value, difference })).filter(item => item.difference !== 0);
}
