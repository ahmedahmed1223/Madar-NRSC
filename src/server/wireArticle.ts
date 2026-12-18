import { Router } from 'express';
import sanitizeHtml from 'sanitize-html';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { currentBusinessActor, requireAuth } from './auth';
import { coverageRecordAccess } from './coverageAccess';
import type { NewsroomDatabase } from './db';
import { fetchFeed } from './wires';
import { moduleAllowed } from './moduleAccess';
import { createRateLimiter } from './rateLimit';

const maxText = 20_000;
const publisherOf = (url: URL) => url.hostname.toLowerCase().replace(/^www\./, '');

/** A configured feed must authorize the publisher, including the target of each redirect. */
export function wireArticleUrl(feed: string, article: string): string | undefined {
  try {
    const source = new URL(feed);
    const target = new URL(article);
    if (target.protocol !== 'https:' || target.port || target.username || target.password ||
      !['https:', 'http:'].includes(source.protocol) || publisherOf(target) !== publisherOf(source)) return;
    target.hash = '';
    return target.href;
  } catch { return undefined; }
}

function boundedArticle(text: string) {
  if (text.length < 100) return;
  const truncated = text.length > maxText;
  return { text: truncated ? text.slice(0, maxText - 1).replace(/[\uD800-\uDBFF]$/, '') + '…' : text, truncated };
}

function decodePlain(value: string) {
  return value.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;|\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

export function extractWireArticle(html: string): { text: string; truncated: boolean } | undefined {
  const nonTextTags = ['nav', 'aside', 'footer', 'script', 'style', 'noscript', 'template', 'iframe', 'svg'];
  const nodes: Record<string, unknown>[] = [];
  for (const script of [...html.matchAll(/<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].slice(0, 12)) {
    try {
      const raw: unknown = JSON.parse(script[1]);
      for (const value of (Array.isArray(raw) ? raw : [raw]).slice(0, 24)) {
        if (!value || typeof value !== 'object') continue;
        const graph: unknown = value['@graph'];
        for (const node of [value, ...(Array.isArray(graph) ? graph.slice(0, 24) : [])]) {
          if (node && typeof node === 'object' &&
            [node['@type']].flat().some(type => typeof type === 'string' && /Article$/.test(type))) nodes.push(node);
        }
      }
    } catch { /* Malformed metadata does not preclude a public article body. */ }
  }
  if (nodes.some(node => node.isAccessibleForFree === false || node.isAccessibleForFree === 'false')) return;
  // Prefer the publisher's visible main article; structured articleBody is a fallback only.
  const article = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1];
  if (article) {
    const safe = sanitizeHtml(article, { allowedTags: ['p'], allowedAttributes: {}, nonTextTags });
    const paragraphs = [...safe.matchAll(/<p>([\s\S]*?)<\/p>/gi)].map(match => decodePlain(match[1])).filter(Boolean);
    const visible = boundedArticle(paragraphs.join('\n\n'));
    if (visible) return visible;
  }
  for (const node of nodes) {
    if (typeof node.articleBody !== 'string' || (node.isAccessibleForFree !== true && node.isAccessibleForFree !== 'true')) continue;
    const body = boundedArticle(decodePlain(sanitizeHtml(node.articleBody, { allowedTags: [], allowedAttributes: {}, nonTextTags })));
    if (body) return body;
  }
}

export function wireArticleRouter(db: NewsroomDatabase) {
  const router = Router();
  const articleLimit = createRateLimiter({ windowMs: 60_000, max: 10,
    key: req => req.auth?.user.id || req.ip || 'unknown',
    message: 'تم تجاوز حد طلبات جلب المتن؛ أعد المحاولة بعد دقيقة.' });
  router.post('/:wireId/article-text', requireAuth, articleLimit, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const auth = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId });
    const id = req.params.wireId;
    if (!auth?.can('news.view') || !auth.can('bulletins.edit') || !moduleAllowed(auth, 'news') || !moduleAllowed(auth, 'bulletins') || typeof id !== 'string' || !ENTITY_ID_PATTERN.test(id)) {
      res.status(404).json({ error: 'مادة المصدر غير متاحة.' }); return;
    }
    const wire = db.getRow('wires', id);
    if (!wire || !coverageRecordAccess(db, auth).canRead('wires', wire)) {
      res.status(404).json({ error: 'مادة المصدر غير متاحة.' }); return;
    }
    const source = db.getRow('sources', wire.d.sourceId)?.d;
    const feed = source?.feedUrl;
    const link = wire.d.link;
    const registeredFeed = source?.feedEnabled && !source.deletedAt && !wire.d.manual &&
      (!source.monitorTransport || source.monitorTransport === 'feed') && typeof feed === 'string';
    const allowed = (url: string) => !!(registeredFeed && wireArticleUrl(feed, url));
    if (typeof link !== 'string' || !allowed(link)) {
      res.status(422).json({ error: 'جلب النص متاح فقط من نطاق الناشر المسجّل. يمكنك استخدام المقتطف المتاح.' }); return;
    }
    try {
      const html = await fetchFeed(link, false, { article: true, allowUrl: allowed });
      const data = extractWireArticle(html);
      if (data) { res.json({ data }); return; }
    } catch { /* Keep the feed excerpt; never expose connection or access details. */ }
    res.status(422).json({ error: 'تعذّر جلب متن الخبر. يمكنك مراجعة الرابط أو استخدام المقتطف المتاح.' });
  });
  return router;
}
