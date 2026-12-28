import { z } from 'zod';
import type { User } from '../types';
import { assignedWorkOnly } from '../shared/assignedWork';
import { apiFetch } from './http';
import { RbacService } from './rbacService';

const root = '/api/v1/graphics-control/devices';
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const registration = z.object({
  name: z.string().trim().min(1).max(80).regex(/^[^<>\x00-\x1f\x7f]+$/u),
  mode: z.enum(['lan', 'internet']), fingerprint,
});
const device = registration.extend({
  id: z.string().min(1), revision: z.int().nonnegative(), createdAt: z.string(),
  lastSeenAt: z.string().nullish(), bulletinId: z.string().nullish(), bulletinTitle: z.string().nullish(),
  connected: z.boolean().optional(),
  allowCatalog: z.boolean().optional(),
  allowPrompter: z.boolean().optional(),
  allowOgraf: z.boolean().optional(),
  state: z.object({ mode: z.enum(['preview','output']), layers: z.array(z.number()), current: z.boolean(),
    fromCatalog: z.boolean().optional() }).optional(),
});
export type GraphicsDevice = z.infer<typeof device>;
type Registration = z.infer<typeof registration>;
type Assignment = { bulletinId: string; version: number; snapshot: string };

export function canManageGraphicsDevices(user?: User) {
  if (!user?.stationId || !user.departmentId || import.meta.env.VITE_MADAR_GRAPHICS_STUDIO_DRAFTS === 'false') return false;
  const can = (key: string) => RbacService.hasPermission(user, key);
  return (can('system.settings') || can('media.graphics_approve')) && can('media.view') && can('rundown.view') &&
    !assignedWorkOnly(can) && RbacService.canUseModule(user, 'media') && RbacService.canUseModule(user, 'bulletins');
}

export function deviceTransportAllowed(mode: Registration['mode'], address = window.location) {
  return address.protocol === 'https:' || (mode === 'lan' && address.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(address.hostname));
}

const options = (signal: AbortSignal) => ({ signal, cache: 'no-store' as const, redirect: 'error' as const });
const path = (item: GraphicsDevice) => root + '/' + encodeURIComponent(item.id);
export async function listGraphicsDevices(signal: AbortSignal) {
  const result = await apiFetch<unknown>(root, options(signal));
  return z.object({ items: z.array(device) }).parse(result).items;
}

async function postDevice(url: string, json: object, mode: Registration['mode'], signal: AbortSignal) {
  signal.throwIfAborted();
  if (!deviceTransportAllowed(mode)) throw new Error('افتح مدار عبر HTTPS لإدارة هذا الجهاز.');
  return apiFetch<unknown>(url, { ...options(signal), method: 'POST', json });
}

export async function registerGraphicsDevice(input: Registration, signal: AbortSignal) {
  const parsed = registration.safeParse(input);
  if (!parsed.success) throw new Error('أدخل اسمًا من 1 إلى 80 حرفًا وبصمة عامة من 64 خانة بأرقام وحروف a إلى f.');
  const data = await postDevice(root, parsed.data, input.mode, signal);
  const saved = z.object({ device }).parse(data).device;
  if (saved.fingerprint !== input.fingerprint || saved.mode !== input.mode) throw new Error('تغيّرت بيانات الجهاز. حدّث القائمة.');
  return saved;
}

export async function assignGraphicsDevice(item: GraphicsDevice, selection: Assignment | null, signal: AbortSignal) {
  if (selection && (!selection.bulletinId || !Number.isSafeInteger(selection.version) || selection.version < 1 ||
    !fingerprint.safeParse(selection.snapshot).success)) throw new Error('تعذّر التحقّق من نسخة النشرة.');
  const json = { revision: item.revision, ...(selection ?? { bulletinId: null }) };
  const data = await postDevice(path(item) + '/assign', json, item.mode, signal);
  const saved = z.object({ device }).parse(data).device;
  if (saved.id !== item.id || (saved.bulletinId ?? null) !== (selection?.bulletinId ?? null)) {
    throw new Error('تعذّر التحقق من التعيين. حدّث قائمة الأجهزة.');
  }
  return saved;
}

export async function revokeGraphicsDevice(item: GraphicsDevice, signal: AbortSignal) {
  const data = await postDevice(path(item) + '/revoke', { revision: item.revision }, item.mode, signal);
  z.object({ ok: z.literal(true) }).parse(data);
}

export async function setGraphicsCatalogAccess(item: GraphicsDevice, allowCatalog: boolean, signal: AbortSignal) {
  const data = await postDevice(path(item) + '/catalog-access', { revision: item.revision, allowCatalog }, item.mode, signal);
  const saved = z.object({ device }).parse(data).device;
  if (saved.id !== item.id || saved.revision !== item.revision + 1 || saved.allowCatalog !== allowCatalog) {
    throw new Error('تعذّر التحقّق من صلاحية التصفّح. حدّث قائمة الأجهزة.');
  }
  return saved;
}

export async function setStudioAccess(item: GraphicsDevice, allowPrompter: boolean, allowOgraf: boolean, signal: AbortSignal) {
  const data = await postDevice(path(item) + '/studio-access', { revision: item.revision, allowPrompter, allowOgraf }, item.mode, signal);
  const saved = z.object({ device }).parse(data).device;
  if (saved.id !== item.id || saved.mode !== item.mode || saved.fingerprint !== item.fingerprint ||
      saved.revision !== item.revision + 1 || saved.allowPrompter !== allowPrompter || saved.allowOgraf !== allowOgraf ||
      !!saved.allowCatalog !== !!item.allowCatalog) {
    throw new Error('تعذّر التحقّق من صلاحيات الجهاز. حدّث قائمة الأجهزة.');
  }
  return saved;
}
