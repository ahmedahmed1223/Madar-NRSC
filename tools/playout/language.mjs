import { english } from './english.mjs';

let current = 'ar';
export function setLanguage(value) {
  current = value === 'en' ? 'en' : 'ar';
  return current;
}

// Call on interface copy only. Never translate a field, filename, title or log.
export function t(value) {
  if (current !== 'en' || typeof value !== 'string') return value;
  const key = value.trim();
  if (Object.hasOwn(english,key)) return value.replace(key,()=>english[key]);
  const row = /^المادة رقم (\d+) — (.+)$/.exec(key);
  if (row) return 'Item ' + row[1] + ' — ' + t(row[2]);
  return value;
}

// Capture the original shell exactly once, before the rundown is restored.
// Dynamic controls are rendered from their state. No mutation observer, page
// refresh, renderer restart or edits to the video output during a language change.
export function localizeShell(root) {
  const nodes = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (/[\u0600-\u06ff]/.test(node.data)) nodes.push([node,node.data]);
  }
  const attrs = [];
  for(const key of ['title','aria-label','alt','placeholder']) {
    for(const el of root.querySelectorAll('['+key+']')) {
      const label=el.getAttribute(key);
      if (/[\u0600-\u06ff]/.test(label)) attrs.push([el,key,label]);
    }
  }
  return () => {
    root.lang = current;
    root.dir = current === 'en' ? 'ltr' : 'rtl';
    for (const [node,label] of nodes) if(node.isConnected) node.data = t(label);
    for (const [el,key,label] of attrs) el.setAttribute(key,t(label));
  };
}
