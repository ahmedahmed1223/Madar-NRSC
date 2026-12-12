import { AiWorkspaceAgentRuns } from './AiWorkspaceAgentRuns';
import {
  aiWorkspaceAgentProfiles,
  type AiWorkspaceAgentDomain,
  type AiWorkspaceAgentId,
  type AiWorkspaceAgentProfile,
} from '../../shared/aiWorkspaceAgents';

export interface AiWorkspaceAgentLibraryProps {
  selectedProfileId?: AiWorkspaceAgentId | null;
  /** Server-computed allowlist. An empty list renders no selectable roles. */
  allowedProfileIds?: readonly AiWorkspaceAgentId[];
  domain?: AiWorkspaceAgentDomain;
  disabled?: boolean;
  onUseOutput?: (text: string) => void;
  onSelect: (profile: AiWorkspaceAgentProfile) => void;
  onUseStarterPrompt?: (profile: AiWorkspaceAgentProfile, prompt: string) => void;
}

export function AiWorkspaceAgentLibrary({ selectedProfileId = null, allowedProfileIds, domain, disabled = false,
  onSelect, onUseStarterPrompt, onUseOutput }: AiWorkspaceAgentLibraryProps) {
  const allowed = allowedProfileIds === undefined ? null : new Set(allowedProfileIds);
  const profiles = aiWorkspaceAgentProfiles.filter(profile => (!allowed || allowed.has(profile.id)) && (!domain || profile.domains.includes(domain)));
  const selected = profiles.find(profile => profile.id === selectedProfileId);
  return <section aria-label="اختيار دور المساعد" className="grid min-w-0 gap-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
    <div>
      <h2 className="text-base font-bold text-slate-900">دور المساعد</h2>
      <p className="mt-1 text-sm leading-6 text-slate-600">اختر اختصاصًا للمحادثة. الصلاحيات الفعلية يحددها حسابك وبيانات السياق المتاحة.</p>
    </div>
    {profiles.length ? <>
      {allowedProfileIds && <AiWorkspaceAgentRuns key={allowedProfileIds.join()} profiles={profiles} disabled={disabled} onPrompt={onUseStarterPrompt} onUseOutput={onUseOutput} />}
      <ul className="grid min-w-0 list-none gap-2 p-0 sm:grid-cols-2 lg:grid-cols-3" aria-label="الأدوار المتاحة">
        {profiles.map(profile => <li key={profile.id}>
          <button type="button" aria-pressed={profile.id === selectedProfileId} disabled={disabled} onClick={() => onSelect(profile)}
            className={'min-h-20 w-full rounded-xl border p-3 text-start transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-60 ' +
              (profile.id === selectedProfileId ? 'border-blue-500 bg-blue-50' : 'border-slate-200 bg-white hover:bg-slate-50')}>
            <span className="block font-bold text-slate-900">{profile.label}</span>
            <span className="mt-1 block text-xs leading-5 text-slate-600">{profile.summary}</span>
          </button>
        </li>)}
      </ul>
      {selected && <div className="grid min-w-0 gap-3 rounded-xl bg-slate-50 p-3 sm:p-4">
        <div>
          <h3 className="text-sm font-bold text-slate-900">مثال على المساعدة</h3>
          <p className="mt-1 text-sm leading-6 text-slate-700">{selected.example}</p>
        </div>
        <div className="flex flex-wrap gap-1.5" aria-label="نطاق الدور">
          {selected.domains.map(value => <span key={value} className="rounded-full border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700">{domainLabel(value)}</span>)}
        </div>
        <p className="text-xs leading-5 text-slate-600">يتاح هذا الدور وفق صلاحيات القراءة الفعلية، ولا ينفذ إجراءات أو يحفظ تغييرات تلقائيًا.</p>
        {onUseStarterPrompt && <div className="grid gap-2">
          <h4 className="text-sm font-bold text-slate-900">ابدأ بطلب</h4>
          {selected.starterPrompts.map((prompt, index) => <button key={index} type="button" disabled={disabled}
            className="min-h-11 rounded-lg border border-slate-200 bg-white px-3 py-2 text-start text-sm leading-6 text-slate-800 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60"
            onClick={() => onUseStarterPrompt(selected, prompt)}>{prompt}</button>)}
        </div>}
      </div>}
    </> : <p role="status" className="rounded-lg border border-dashed border-slate-300 p-3 text-sm text-slate-600">لا يتوفر دور مساعد في هذا النطاق وفق السياسة الحالية.</p>}
  </section>;
}

function domainLabel(domain: AiWorkspaceAgentDomain) {
  return domain === 'news' ? 'الأخبار' : domain === 'programmes' ? 'البرامج' : 'عام';
}
