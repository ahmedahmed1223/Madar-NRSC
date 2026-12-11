// The bridge independently validates command bodies, revision/review tokens and expiry.
export const CG_MODULES = ['urgent', 'bulletins', 'ticker'] as const;
export type CgModule = typeof CG_MODULES[number];

const id = '[a-zA-Z0-9_-]{1,160}';
const bulletinDetail = new RegExp('^/bulletins/' + id + '/(editor|playback|schedule)$');
const urgentLayer = /^\/urgent\/layers\/(\d{1,10})\/(exit-timer|text|removal)$/;
const captureStatus = /^\/output\/captures\/[\da-fA-F]{32}(?:\/file)?$/;

export const isCgCaptureFile = (route: string) => captureStatus.test(route) && route.endsWith('/file');
const reads = new Set([
  '/identity', '/urgent', '/urgent/manual', '/urgent/playback', '/urgent/timing', '/urgent/on-air',
  '/bulletins', '/bulletins/designs', '/bulletins/preview', '/bulletins/preview-image', '/bulletins/scene-images',
  '/ticker', '/ticker/published', '/ticker/sets', '/ticker/backups',
  '/reports/bulletins', '/reports/bulletins/export', '/reports/ticker', '/reports/ticker/export',
]);

const actions: Record<string, [edit: string, air?: string]> = {
  '/urgent': ['add insert update remove up down timing'],
  '/urgent/manual': ['options preview rehearse-preview', 'show hide rehearse'],
  '/urgent/playback': ['preview preview-selected', 'start start-selected pause resume skip stop'],
  '/urgent/timing': ['', 'save'],
  'exit-timer': ['inspectExit previewExit', 'applyExit'],
  text: ['inspect preview', 'apply'],
  removal: ['preview', 'apply'],
  '/bulletins/editor': ['create copy rename design timing add insert update remove up down skip'],
  '/bulletins/playback': ['review', 'start stop'],
  '/bulletins/schedule': ['', 'add cancel'],
  '/bulletins/paste': ['preview commit'],
  '/ticker': ['start start_shared add insert update remove move up down discard clear pause resume share handover review_conflict preview_paste apply_paste request_lock approve_lock deny_lock force_release', 'publish append replace schedule unschedule'],
  '/ticker/sets': ['save replace load delete'],
  '/ticker/backups': ['preview', 'restore'],
};

export const cgUploads = new Set(['/bulletins/photo', '/bulletins/photo-row', '/bulletins/photo-row/insert', '/ticker/txt']);

export function cgCommandAccess(method: string, route: string, body: { action?: unknown; target?: unknown; operation?: unknown }): 'read' | 'edit' | 'air' | 'capture' | undefined {
  if (method === 'GET') return reads.has(route) || bulletinDetail.test(route) || captureStatus.test(route) ? 'read' : undefined;
  if (method !== 'POST') return undefined;
  if (route === '/output/captures') return 'capture';
  if (cgUploads.has(route) || ['/bulletins/scene-images', '/bulletins/management/review', '/bulletins/after-urgent/review'].includes(route)) return 'edit';
  if (['/bulletins/management/confirm', '/bulletins/after-urgent/confirm'].includes(route)) return 'air';
  if (route === '/ticker/sheet') {
    if (body.action === 'preview' && (body.target === 'draft' || body.target === 'air')) return 'edit';
    if (body.action === 'apply') return body.target === 'draft' ? 'edit' : body.target === 'air' ? 'air' : undefined;
    return undefined;
  }
  const layer = urgentLayer.exec(route);
  if (layer && Number(layer[1]) > 2_147_483_647) return undefined;
  if (layer?.[2] === 'removal' && body.operation !== 'hide' && body.operation !== 'exit') return undefined;
  const pair = actions[layer?.[2] ?? route];
  if (!pair || typeof body.action !== 'string' || !body.action) return undefined;
  if (pair[0].split(' ').includes(body.action)) return 'edit';
  if (pair[1]?.split(' ').includes(body.action)) return 'air';
  return undefined;
}

export function cgModuleFor(route: string): CgModule | undefined {
  const key = route.replace(/^\/reports(?=\/)/, '').split('/')[1];
  return CG_MODULES.find(module => module === key);
}
