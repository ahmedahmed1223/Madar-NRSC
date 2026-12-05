import type { DropboxAccountMode, DropboxTeamMember } from '../../shared/dropboxAuthorization';

export const dropboxAccountModes = {
  automatic: 'اختيار تلقائي',
  'team-space': 'مساحة الفريق',
  member: 'عضو محدد من الفريق',
} satisfies Record<DropboxAccountMode, string>;

export interface DropboxMembersPage {
  members: DropboxTeamMember[];
  cursor?: string;
}

export function NativeDropboxOptions({ mode, memberId, busy, loading, members, directoryAvailable,
  onModeChange, onMemberChange, onLoadMembers }: {
  mode: DropboxAccountMode;
  memberId: string;
  busy: boolean;
  loading: boolean;
  members?: DropboxMembersPage;
  directoryAvailable: boolean;
  onModeChange: (mode: DropboxAccountMode) => void;
  onMemberChange: (id: string) => void;
  onLoadMembers: (cursor?: string) => void;
}) {
  const input = 'min-h-11 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-3 text-slate-900';
  const guidance: Record<DropboxAccountMode, string> = {
    automatic: 'يستخدم الحساب الذي فوّض التطبيق. مع تفويض المؤسسة يختار مدار العضو المسؤول عن التفويض تلقائيًا.',
    'team-space': 'اختر هذا الخيار للمجلدات المشتركة في مساحة الفريق بصلاحيات الحساب الذي فوّض التطبيق.',
    member: 'يستخدم مدار صلاحيات العضو المختار. يلزم تفويض فريق Dropbox وإذن members.read.',
  };
  return <fieldset disabled={busy} className="min-w-0 space-y-2 border-t border-slate-200 pt-3 sm:col-span-2">
    <legend className="pe-2 text-sm font-semibold text-slate-900">الوصول إلى Dropbox</legend>
    <label className="grid max-w-lg gap-1 text-sm">
      نطاق التخزين
      <select className={input} value={mode} onChange={event => onModeChange(event.target.value as DropboxAccountMode)}>
        {Object.entries(dropboxAccountModes).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>
    <p className="max-w-prose text-sm text-slate-600">{guidance[mode]}</p>
    {mode === 'member' && <div className="max-w-lg space-y-2">
      {directoryAvailable && <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="min-h-11 text-sm font-semibold text-blue-700 underline disabled:opacity-50" onClick={() => onLoadMembers()}>
          {loading ? 'جارٍ جلب الأعضاء…' : members ? 'تحديث دليل الفريق' : 'عرض أعضاء الفريق'}
        </button>
        {members?.cursor && <button type="button" className="min-h-11 text-sm font-semibold text-blue-700 underline disabled:opacity-50" onClick={() => onLoadMembers(members.cursor)}>
          عرض أعضاء إضافيين
        </button>}
      </div>}
      {!!members?.members.length && <label className="grid gap-1 text-sm">
        العضو النشط
        <select className={input} value={members.members.some(member => member.id === memberId) ? memberId : ''} onChange={event => onMemberChange(event.target.value)}>
          <option value="">اختر عضوًا</option>
          {members.members.map(member => <option key={member.id} value={member.id}>{member.name}{member.email ? ' · ' + member.email : ''}</option>)}
        </select>
      </label>}
      {members && !members.members.length && !members.cursor && <p role="status" className="text-sm text-slate-600">لم يرجع Dropbox أعضاء نشطين لهذا التفويض.</p>}
      <label className="grid gap-1 text-sm">
        معرّف عضو الفريق
        <input className={input} value={memberId} required maxLength={134} dir="ltr" autoComplete="off" spellCheck={false}
          placeholder="dbmid:…" onChange={event => onMemberChange(event.target.value.trim())} />
      </label>
    </div>}
  </fieldset>;
}
