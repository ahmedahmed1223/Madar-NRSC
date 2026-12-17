const dateControls = 'input[type="date"], input[type="datetime-local"]';

/**
 * Native pickers edit Gregorian ISO values. Scope a Gregorian, day-first locale
 * to the picker itself (on browsers that honor its lang); app labels and display
 * dates still use the user's Arabic date settings.
 */
export function installNativeGregorianDateFields(root: HTMLElement): () => void {
  const prepare = (input: Element) => {
    if (input.getAttribute('lang') !== 'en-GB') input.setAttribute('lang', 'en-GB');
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
      } else {
        record.addedNodes.forEach(node => { if (node instanceof Element) visit(node); });
      }
    }
  });
  // Lazy screens and modal forms can mount their native date controls after boot.
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['type'] });
  return () => observer.disconnect();
}
