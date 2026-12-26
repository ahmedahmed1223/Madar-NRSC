import { assignedWorkOnly } from '../shared/assignedWork';
import { boundStaticOgrafSchema } from '../shared/ografEditorialFields';
import { ografInstancesSchema, ografTimingError } from '../shared/ografInstances';
import { episodeOgrafIsEditable } from '../shared/ografStory';
import type { NewsItem, RundownSegment } from '../types';
import { apiService } from './api';
import { dataStore } from './dataStore';
import { confirmDialog } from './dialogs';
import { listApprovedGraphics } from './graphicsStudioDraftsApi';
import type { RundownTarget } from './newsRundown';
import { RbacService } from './rbacService';

type Graphics = Pick<RundownSegment, 'approvedOgraf' | 'approvedOgrafUsage' | 'ografInstances'>;
export const hasNewsGraphics = (n: NewsItem) => !!(n.approvedOgrafUsage || n.ografInstances?.length);

function permitted(source: NewsItem, target: RundownTarget, id: string) {
  const user = apiService.getCurrentUser();
  const station = user.stationId;
  const can = (key: string) => RbacService.hasPermission(user, key);
  if (import.meta.env.VITE_MADAR_GRAPHICS_STUDIO_DRAFTS === 'false' || !station || !user.departmentId ||
      source.stationId !== station || !can('media.view') || assignedWorkOnly(can) || !RbacService.canUseModule(user, 'media')) return false;
  const sameStation = (row: { stationId?: string; ownerStationId?: string }) =>
    (row.stationId ?? row.ownerStationId) === station && (row.ownerStationId == null || row.ownerStationId === station);
  if (target === 'bulletins') {
    const bulletin = apiService.getBulletins().find(b => b.id === id);
    return !!bulletin && bulletin.status === 'PLANNING' && sameStation(bulletin);
  }
  const episode = apiService.getEpisodeById(id);
  const program = episode && apiService.getProgramById(episode.programId);
  return !!episode && !!program && episodeOgrafIsEditable(episode.status) && sameStation(program) &&
    sameStation({ ...episode, stationId: episode.stationId ?? station });
}

/** Copy only immutable pins and editorial data. Never carry sign-offs, files or unreviewed designs. */
export async function chooseNewsGraphics(source: NewsItem, target: RundownTarget, id: string,
  duration: number | undefined, active: () => boolean): Promise<Graphics> {
  const primary = source.approvedOgrafUsage ? boundStaticOgrafSchema.safeParse(source.approvedOgrafUsage) : undefined;
  const items = ografInstancesSchema.safeParse(source.ografInstances ?? []);
  const actor = apiService.getCurrentUser();
  const scope = dataStore.workspaceEntryScope(actor.id);
  const identity = JSON.stringify([actor.id, actor.stationId, actor.departmentId]);
  const check = () => {
    const user = apiService.getCurrentUser();
    const latest = apiService.getNews().find(n => n.id === source.id);
    if (!scope || scope !== dataStore.workspaceEntryScope(user.id) ||
        identity !== JSON.stringify([user.id, user.stationId, user.departmentId]) || !active() || !latest ||
        latest.updatedAt !== source.updatedAt || latest.stationId !== source.stationId || latest.status !== source.status ||
        dataStore.hasPendingWrite('news', source.id)) throw new Error('تغيّر الخبر أو الوجهة. راجع النسخة الحالية وأعد المحاولة.');
  };
  check();
  let problem = !items.success || (primary && !primary.success) || !permitted(source, target, id)
    ? 'لا يمكن نقل جرافيك الخبر إلى هذه الوجهة ضمن الصلاحيات الحالية.'
    : ografTimingError(items.data, duration);
  if (!problem && items.success) {
    try {
      const library = await listApprovedGraphics();
      const pins = [...items.data.map(item => item.reference), ...(primary?.success ? [primary.data.reference] : [])];
      if (!pins.every(pin => library.items.some(item => item.id === pin.candidateId && item.revision === pin.revision &&
          (!item.folder || item.folder === 'active')))) problem = 'لم تعد كل مراجعات الخبر متاحة في المكتبة المعتمدة.';
    } catch { problem = 'تعذّر التحقّق من مكتبة الجرافيك المعتمدة.'; }
  }
  check();
  const accepted = await confirmDialog({
    title: 'جرافيك «' + (source.shortTitle || source.title) + '»',
    message: problem ? problem + ' ستُضاف المادة دون جرافيك. أضفه يدويًا في الوجهة قبل الاعتماد.'
      : 'ستُنقل القوالب المثبّتة بقيمها وتوقيتها إلى نسخة تحتاج مراجعة مستقلة، دون نسخ ملفات الوسائط.',
    confirmLabel: problem ? 'إضافة دون جرافيك' : 'إضافة مع الجرافيك', cancelLabel: 'إلغاء', focusCancel: true,
  });
  if (!accepted) throw new Error('أُلغيت إضافة الخبر.');
  check();
  if (problem || !items.success) return {};
  if (!permitted(source, target, id)) throw new Error('تغيّرت صلاحية نقل الجرافيك. أعد فتح الوجهة.');
  return {
    ...(primary?.success && { approvedOgraf: primary.data.reference, approvedOgrafUsage: primary.data }),
    ...(items.data.length && { ografInstances: items.data.map(item => ({ ...item, id: crypto.randomUUID() })) }),
  };
}
