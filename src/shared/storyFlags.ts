import type { BulletinTypeSettings } from './bulletins';

export interface StoryFlag { id: string; name: string; archived?: boolean; replacementId?: string }

const defaults: StoryFlag[] = [
  { id: 'bflag-proofread', name: 'بحاجة إلى تدقيق' },
  { id: 'bflag-duplicate', name: 'مكرّرة' },
  { id: 'bflag-postponed', name: 'مؤجّلة' },
];

/** Keep archived labels resolvable on existing stories and their history. */
export function storyFlagsOf(settings?: BulletinTypeSettings | null): StoryFlag[] {
  const flags = new Map(defaults.map(item => [item.id, item]));
  for (const item of settings?.bulletinStoryFlags ?? []) flags.set(item.id, item);
  return [...flags.values()];
}

export function storyFlagName(settings: BulletinTypeSettings | null | undefined, id?: string) {
  return id ? storyFlagsOf(settings).find(item => item.id === id)?.name ?? 'حالة سابقة' : '';
}

export function storyFlagError(settings: BulletinTypeSettings | null | undefined, id: unknown, previousId?: string): string | null {
  if (id === undefined) return null;
  const flag = storyFlagsOf(settings).find(item => item.id === id);
  if (!flag) return 'حالة التحرير غير معروفة';
  if (flag.archived && previousId !== flag.id) return 'الحالة التحريرية مؤرشفة. اختر حالة متاحة';
  return null;
}
