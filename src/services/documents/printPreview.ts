export interface PrintablePreview {
  html: string;
  title: string;
  landscape?: boolean;
  pdf?: boolean;
  authorizePrint?: (signal: AbortSignal) => Promise<boolean>;
  /** Sensitive reports vanish when their account, scope or selection is invalidated. */
  closeSignal?: AbortSignal;
}

const previewEvents = new EventTarget();

export function showPrintPreview(preview: PrintablePreview) {
  previewEvents.dispatchEvent(new CustomEvent('preview', { detail: preview }));
}

export function onPrintPreview(open: (preview: PrintablePreview) => void) {
  const listener = (event: Event) => open((event as CustomEvent<PrintablePreview>).detail);
  previewEvents.addEventListener('preview', listener);
  return () => previewEvents.removeEventListener('preview', listener);
}

/** Capture the report or guide after its active filters and print-only sections have rendered. */
export function previewWorkspacePage(title: string, main = document.getElementById('app-main')) {
  if (!main) return;
  const doc = document.implementation.createHTMLDocument(title);
  doc.documentElement.lang = 'ar';
  doc.documentElement.dir = 'rtl';
  const page = main.cloneNode(true) as HTMLElement;
  // A clone serialized as srcdoc would otherwise revert select elements to their first option.
  const selections = main.querySelectorAll('select');
  page.querySelectorAll('select').forEach((control, index) => {
    const selected = selections[index];
    if (selected && !control.closest('.no-print, [hidden]')) {
      control.replaceWith(doc.createTextNode(Array.from(selected.selectedOptions, option => option.label).join('، ')));
    }
  });
  page.querySelectorAll('.no-print, script, iframe, object, embed, input[type=hidden], input[type=password], [role="dialog"], [role="alertdialog"]').forEach(node => node.remove());
  page.querySelectorAll('a[href]').forEach(link => link.removeAttribute('href'));
  page.querySelectorAll('button, input, select, textarea, [tabindex]').forEach(control => control.setAttribute('tabindex', '-1'));
  if (page.id === 'app-main') doc.body.append(page);
  else {
    // A scoped section (for example, a work log) needs the same print rules as a full view.
    const wrapper = doc.createElement('main');
    wrapper.id = 'app-main';
    wrapper.append(page);
    doc.body.append(wrapper);
  }
  const printStyles: string[] = [];
  for (const sheet of document.styleSheets) {
    if (sheet.disabled || !(sheet.ownerNode instanceof HTMLElement)) continue;
    if (sheet.href && new URL(sheet.href).origin !== location.origin) continue;
    doc.head.append(sheet.ownerNode.cloneNode(true));
    let rules: CSSRuleList;
    try { rules = sheet.cssRules; }
    catch { continue; } // Some stylesheets can be applied but the browser disallows inspecting them.
    for (const rule of rules) {
      if (rule instanceof CSSMediaRule && rule.conditionText === 'print') {
        printStyles.push(Array.from(rule.cssRules, inner => inner.cssText).join('\n'));
      }
    }
  }
  const style = doc.createElement('style');
  style.textContent = `@media screen { ${printStyles.join('\n')} body { padding: 14mm 12mm; } }
    @page { size: A4 portrait; }
    #app-main { overflow-wrap: anywhere; }
    #app-main :is(td, th) { white-space: normal; }
    #app-main :is(.overflow-x-auto, .overflow-y-auto) { height: auto !important; max-height: none !important; overflow: visible !important; }`;
  doc.head.append(style);
  showPrintPreview({ title, html: '<!doctype html>' + doc.documentElement.outerHTML });
}
