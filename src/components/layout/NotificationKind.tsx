import { AtSign, Bell, CalendarClock, CircleAlert, ClipboardList, Clock, Inbox, Megaphone, MessageCircle, Newspaper, Radio, Tv, type LucideIcon } from 'lucide-react';
import { categoryName, isNotificationCategory, type NotificationCategory } from '../../shared/notifications';

const categoryIcons: Record<NotificationCategory, LucideIcon> = {
  assignment: ClipboardList,
  'assignment-reminder': Clock,
  'personal-task': Clock,
  request: Inbox,
  mention: AtSign,
  message: MessageCircle,
  'channel-message': MessageCircle,
  news: Newspaper,
  'news-keyword': Newspaper,
  bulletin: Tv,
  wire: Radio,
  booking: CalendarClock,
  diary: CalendarClock,
  announcement: Megaphone,
  system: Bell,
};

export function NotificationKind({ notice }: { notice: { category?: string; urgent?: boolean; resolvedAt?: string } }) {
  const Icon = isNotificationCategory(notice.category) ? categoryIcons[notice.category] : Bell;
  return <>
    <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-slate-700">
      <Icon size={14} className="shrink-0" aria-hidden="true" />
      <span>{categoryName(notice.category)}</span>
    </span>
    {notice.urgent && !notice.resolvedAt && <span className="inline-flex items-center gap-1 rounded bg-rose-50 px-1.5 py-0.5 text-xs font-semibold text-rose-800">
      <CircleAlert size={13} aria-hidden="true" /> عاجل
    </span>}
  </>;
}
