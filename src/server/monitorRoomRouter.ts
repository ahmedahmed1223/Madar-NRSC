import { Router } from 'express';
import { z } from 'zod';
import { assignedWorkOnly } from '../shared/assignedWork';
import { emptyMonitorConfig, MONITOR_SLOTS, monitorSourceUrl, type MonitorConfig, type MonitorStation } from '../shared/monitorRoom';
import { findUserRole } from '../shared/rbac';
import { canOpenScreen } from '../shared/screens';
import { stationGroupsOf, stationScope, stationsOf } from '../shared/stations';
import type { NewsSource, User } from '../types';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { observedTarget, recordOutcome } from './integrationHealth';
import { createRateLimiter } from './rateLimit';

const id = z.string().min(1).max(160);
const ids = z.array(id).max(80).refine(values => new Set(values).size === values.length);
const monitorConfigSchema = z.object({
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1),
  channels: z.array(z.object({
    id: z.uuid(),
    name: z.string().trim().min(1).max(80),
    url: z.string().trim().min(1).max(2048).refine(value => !!monitorSourceUrl(value)),
    format: z.enum(['hls', 'video', 'external']),
    enabled: z.boolean(),
    feedIds: ids,
  })).max(40),
  defaultIds: ids.refine(values => values.length <= MONITOR_SLOTS),
  feedIds: ids,
  autoplay: z.boolean(),
}).refine(config => {
  const channelIds = config.channels.map(channel => channel.id);
  return new Set(channelIds).size === channelIds.length &&
    config.defaultIds.every(id => config.channels.some(channel => channel.id === id && channel.enabled));
});

type MonitorAudit = (actor: User, action: string, entity: string, id: string, severity: string, detail: string, ip?: string) => void;
const CONFIG_DENIED = 'صلاحياتك لا تسمح بإدارة مصادر المراقبة لهذه المحطة';
const keyFor = (stationId: string) => 'monitor-room:' + stationId;
const readConfig = (value: string | null): MonitorConfig => value ? JSON.parse(value) : emptyMonitorConfig();

function monitorScope(db: NewsroomDatabase, auth: AuthContext) {
    const settings = db.getRow('settings', 'singleton')?.d;
    const role = findUserRole(auth.user, auth.roles);
    const visible = !assignedWorkOnly(auth.can) && moduleAllowed(auth, 'news') &&
      canOpenScreen('monitor-room', role, auth.can, auth.user.role === 'SUPER_ADMIN');
    const stations = stationsOf(settings);
    const groups = stationGroupsOf(settings);
    const inScope = stationScope(stations, auth.user, groups);
    const manageIds = new Set([auth.user.stationId, ...(auth.user.managedStationIds ?? []),
      ...groups.filter(group => auth.user.managedGroupIds?.includes(group.id)).flatMap(group => group.stationIds)]);
    return {
      visible,
      stations: stations.filter(station => inScope.has(station.id) && moduleAllowed(auth, 'news', station.id)),
      canEdit: (stationId: string) => auth.can('system.settings') ||
        (auth.can('news.monitor_manage') && manageIds.has(stationId)),
    };
}

export function visibleMonitorStations(db: NewsroomDatabase, auth: AuthContext): MonitorStation[] | null {
  const { visible, stations, canEdit } = monitorScope(db, auth);
  if (!visible) return null;
  return stations.map(({ id, name }) => {
    const config = readConfig(db.getMeta(keyFor(id)));
    const mayEdit = canEdit(id);
    return { id, name, canEdit: mayEdit, config: mayEdit ? config : { ...config, channels: config.channels.filter(channel => channel.enabled) } };
  });
}

export function channelTarget(stationId: string, channel: MonitorConfig['channels'][number]) {
  return observedTarget('iptv', stationId + ':' + channel.id, channel.url, channel.format);
}

export function monitorRoomRouter(db: NewsroomDatabase, audit: MonitorAudit) {
  const router = Router();

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.get('/', (req, res) => {
    const data = visibleMonitorStations(db, req.auth!);
    if (!data) return res.status(403).json({ error: 'غرفة المراقبة غير متاحة لهذا الحساب' });
    return res.json({ data });
  });

  // Passive playback evidence from a station manager, never an instruction to fetch a URL.
  const report = z.strictObject({ revision: z.number().int(), channelId: z.uuid(), playing: z.boolean() });
  const limiter = createRateLimiter({ windowMs: 60_000, max: 30, key: req => req.auth!.user.id,
    message: 'تجاوزت حد تحديث حالة القنوات' });
  router.post('/:stationId/playback', limiter, (req, res) => {
    const stationId = String(req.params.stationId);
    const { visible, stations, canEdit } = monitorScope(db, req.auth!);
    if (!visible || !stations.some(row => row.id === stationId) || !canEdit(stationId)) return res.status(403).json({ error: CONFIG_DENIED });
    const parsed = report.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'حالة التشغيل غير صالحة' });
    const config = readConfig(db.getMeta(keyFor(stationId)));
    const channel = config.channels.find(c => c.id === parsed.data.channelId && c.enabled && c.format !== 'external');
    if (!channel || parsed.data.revision !== config.revision) return res.status(409).json({ error: 'تغير إعداد القناة' });
    recordOutcome(db, channelTarget(stationId, channel), parsed.data.playing);
    return res.status(204).end();
  });

  router.put('/:stationId', (req, res) => {
    const auth = req.auth!;
    const { visible, stations, canEdit } = monitorScope(db, auth);
    const station = stations.find(item => item.id === req.params.stationId);
    if (!visible || !station || !canEdit(station.id)) return res.status(403).json({ error: CONFIG_DENIED });
    const parsed = monitorConfigSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'راجع أسماء القنوات وروابط HTTPS والمصادر والقنوات الافتراضية' });
    const value = parsed.data;
    const feedIds = new Set([...value.feedIds, ...value.channels.flatMap(channel => channel.feedIds)]);
    const availableFeeds = new Set(db.listCollection('sources').map(row => row.d as NewsSource).filter(source => source.feedUrl).map(source => source.id));
    if ([...feedIds].some(id => !availableFeeds.has(id))) {
      return res.status(400).json({ error: 'إحدى الخلاصات غير متاحة. حدّث قائمة المصادر ثم أعد الاختيار' });
    }
    const saved = db.transaction(() => {
      const key = keyFor(station.id);
      const prior = readConfig(db.lockMeta(key, ''));
      if (prior.revision !== value.revision) return null;
      const updated = { ...value, revision: value.revision + 1 };
      db.setMeta(key, JSON.stringify(updated));
      audit(auth.user, 'MONITOR_ROOM_SETTINGS', 'settings', station.id, 'INFO', 'تحديث إعدادات غرفة المراقبة في ' + station.name, req.ip);
      return updated;
    });
    if (!saved) return res.status(409).json({ error: 'تغيّرت إعدادات المحطة في جلسة أخرى. أعد تحميلها قبل الحفظ' });
    return res.json({ data: saved });
  });
  return router;
}
