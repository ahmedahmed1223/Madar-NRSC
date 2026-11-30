// The bridge independently validates command bodies, revision/review tokens and expiry.
export const CG_MODULES = ['urgent', 'bulletins', 'ticker'] as const;
export type CgModule = typeof CG_MODULES[number];

const id = '[a-zA-Z0-9_-]{1,160}';
const bulletinDetail = new RegExp('^/bulletins/' + id + '/(editor|playback|schedule)$');
const exitTimer = /^\/urgent\/layers\/\d{1,5}\/exit-timer$/;
const reads = new Set([
  '/urgent', '/urgent/manual', '/urgent/playback', '/urgent/timing',
  '/bulletins', '/bulletins/designs', '/bulletins/preview', '/bulletins/preview-image', '/bulletins/scene-images',
  '/ticker', '/ticker/published', '/ticker/sets', '/ticker/backups',
  '/reports/bulletins', '/reports/bulletins/export', '/reports/ticker', '/reports/ticker/export',
]);

const actions: Record<string, [edit: string, air?: string]> = {
  '/urgent': ['add update remove up down timing'],
  '/urgent/manual': ['options preview rehearse-preview', 'show hide rehearse'],
  '/urgent/playback': ['preview preview-selected', 'start start-selected pause resume skip stop'],
  '/urgent/timing': ['', 'save'],
  exitTimer: ['inspectExit previewExit', 'applyExit'],
  '/bulletins/editor': ['create copy rename design timing add update remove up down skip'],
  '/bulletins/playback': ['review', 'start stop'],
  '/bulletins/schedule': ['', 'add cancel'],
  '/bulletins/paste': ['preview commit'],
  '/ticker': ['start start_shared add update remove move up down discard clear pause resume share handover review_conflict preview_paste apply_paste request_lock approve_lock deny_lock force_release', 'publish append replace schedule unschedule'],
  '/ticker/sets': ['save replace load delete'],
  '/ticker/backups': ['preview', 'restore'],
};

export const cgUploads = new Set(['/bulletins/photo', '/bulletins/photo-row', '/ticker/txt']);

export function cgCommandAccess(method: string, route: string, body: { action?: unknown; target?: unknown }): 'read' | 'edit' | 'air' | undefined {
  if (method === 'GET') return reads.has(route) || bulletinDetail.test(route) ? 'read' : undefined;
  if (method !== 'POST') return undefined;
  if (cgUploads.has(route) || ['/bulletins/scene-images', '/bulletins/management/review', '/bulletins/after-urgent/review'].includes(route)) return 'edit';
  if (['/bulletins/management/confirm', '/bulletins/after-urgent/confirm'].includes(route)) return 'air';
  if (route === '/ticker/sheet') {
    if (body.action === 'preview' && (body.target === 'draft' || body.target === 'air')) return 'edit';
    if (body.action === 'apply') return body.target === 'draft' ? 'edit' : body.target === 'air' ? 'air' : undefined;
    return undefined;
  }
  const pair = actions[exitTimer.test(route) ? 'exitTimer' : route];
  if (!pair || typeof body.action !== 'string' || !body.action) return undefined;
  if (pair[0].split(' ').includes(body.action)) return 'edit';
  if (pair[1]?.split(' ').includes(body.action)) return 'air';
  return undefined;
}

export function cgModuleFor(route: string): CgModule | undefined {
  const key = route.replace(/^\/reports(?=\/)/, '').split('/')[1];
  return CG_MODULES.find(module => module === key);
}
