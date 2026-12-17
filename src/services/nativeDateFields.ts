const dateControls = 'input[type="date"], input[type="datetime-local"], input[type="month"], input[type="week"]';

/**
 * Native date, date-time, month and week pickers edit Gregorian ISO values. Scope a Gregorian, day-first locale
 * to the picker itself (on browsers that honor its lang); app labels and display
 * dates still use the user's Arabic date settings.
 */
export function installNativeGregorianDateFields(root: HTMLElement): () => void {
  const previousLanguages = new WeakMap<Element, string | null>();
  const prepare = (input: Element) => {
    const language = input.getAttribute('lang');
    if (language === 'en-GB') return;
    if (!previousLanguages.has(input)) previousLanguages.set(input, language);
    input.setAttribute('lang', 'en-GB');
  };
  const relax = (input: Element) => {
    if (!previousLanguages.has(input)) return;
    const language = previousLanguages.get(input);
    previousLanguages.delete(input);
    if (input.getAttribute('lang') !== 'en-GB') return;
    if (language == null) input.removeAttribute('lang');
    else input.setAttribute('lang', language);
  };
  const visit = (element: Element) => {
    if (element.matches(dateControls)) prepare(element);
    if (element.firstElementChild) element.querySelectorAll(dateControls).forEach(prepare);
  };

  visit(root);
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes' && record.target instanceof Element) {
        if (record.target.matches(dateControls)) prepare(record.target);
        else relax(record.target);
      } else {
        record.addedNodes.forEach(node => { if (node instanceof Element) visit(node); });
      }
    }
  });
  // Lazy screens and modal forms can mount their native date controls after boot.
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['type'] });
  return () => observer.disconnect();
}
