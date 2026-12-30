import { UserNameSelect } from '../common/UserNameSelect';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { apiFetch, ApiError } from '../../services/http';
import {
  aiWorkspaceProjectSchema,
  type AiWorkspaceProject,
  type AiWorkspaceProjectMemberRole,
} from '../../shared/aiWorkspaceProjects';
import { AiWorkspaceSharedMemory } from './AiWorkspaceSharedMemory';
import './AiWorkspaceProjects.css';

const projectBase = '/api/v1/ai-workspace/projects';
const instructionsSchema = z.strictObject({
  version: z.int().nonnegative(),
  text: z.string(),
  versions: z.array(z.strictObject({ version: z.int().positive(), text: z.string(), updatedAt: z.iso.datetime(), updatedBy: z.string() })),
});
const previewSchema = z.strictObject({ preview: z.string(), characterCount: z.int().nonnegative(), version: z.int().positive().nullable(), persisted: z.literal(false), sentToProvider: z.literal(false) });
type InstructionEditor = z.infer<typeof instructionsSchema>;
type InstructionPreview = z.infer<typeof previewSchema>;
export type AiWorkspaceProjectCandidate = { id: string; fullName: string; stationId?: string | null; isActive?: boolean; deletedAt?: string | null };

export interface AiWorkspaceProjectsProps {
  userId: string;
  dbScope?: string;
  users?: readonly AiWorkspaceProjectCandidate[];
  programId?: string | null;
  episodeId?: string | null;
  activeProjectId?: string | null;
  onOpenProject?: (project: AiWorkspaceProject) => void;
  onOpenConversations?: (project: AiWorkspaceProject) => void;
}

type ProjectDraft = { title: string; description: string; parentProjectId: string };
type ProjectMemberDraft = { userId: string; role: AiWorkspaceProjectMemberRole };
type CreateInput = { title: string; scope: 'PERSONAL' | 'SHARED'; programId?: string; episodeId?: string; parentProjectId?: string };

export function canEditAiWorkspaceProject(project: AiWorkspaceProject, userId: string) {
  return project.ownerId === userId || project.members.some(member => member.userId === userId && member.role === 'EDITOR');
}

// Keep unlinked episodes independent. A programme ID alone never grants access to a parent project.
export function groupWorkspaceProjects(projects: readonly AiWorkspaceProject[], query: string) {
  const byId = new Map(projects.map(project => [project.id, project]));
  const groups = new Map<string, { project: AiWorkspaceProject; episodes: AiWorkspaceProject[] }>();
  for (const project of projects) {
    const parent = project.episodeId && project.programId && project.parentProjectId && byId.get(project.parentProjectId);
    const root = parent && !parent.episodeId && parent.programId === project.programId ? parent : project;
    const group = groups.get(root.id) ?? { project: root, episodes: [] as AiWorkspaceProject[] };
    if (root !== project) group.episodes.push(project);
    groups.set(root.id, group);
  }
  const term = query.trim().toLocaleLowerCase('ar');
  const matches = (project: AiWorkspaceProject) => (project.title + ' ' + project.description).toLocaleLowerCase('ar').includes(term);
  return [...groups.values()].flatMap(group => {
    if (!term || matches(group.project)) return [group];
    const episodes = group.episodes.filter(matches);
    return episodes.length ? [{ project: group.project, episodes }] : [];
  });
}

function messageFor(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

function localTime(value: string) {
  return new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

export function AiWorkspaceProjects({ userId, dbScope = '', users = [], programId, episodeId, activeProjectId, onOpenProject, onOpenConversations }: AiWorkspaceProjectsProps) {
  const [projects, setProjects] = useState<AiWorkspaceProject[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(activeProjectId || null);
  const [projectDrafts, setProjectDrafts] = useState<Record<string, ProjectDraft>>({});
  const [memberDrafts, setMemberDrafts] = useState<Record<string, ProjectMemberDraft[]>>({});
  const [instructions, setInstructions] = useState<Record<string, InstructionEditor>>({});
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newScope, setNewScope] = useState<'PERSONAL' | 'SHARED'>('PERSONAL');
  const [newParentProjectId, setNewParentProjectId] = useState('');
  const [programmeOnly, setProgrammeOnly] = useState(false);
  const forEpisode = !!episodeId && !(programId && programmeOnly);
  useEffect(() => {
    setProgrammeOnly(false);
    setNewParentProjectId('');
  }, [programId, episodeId]);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState('');
  const [busy, setBusy] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [instructionBusy, setInstructionBusy] = useState(false);
  const [instructionError, setInstructionError] = useState('');
  const [instructionLoading, setInstructionLoading] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [preview, setPreview] = useState<InstructionPreview | null>(null);
  const [memberChoice, setMemberChoice] = useState('');
  const [memberRole, setMemberRole] = useState<AiWorkspaceProjectMemberRole>('VIEWER');
  const [membersBusy, setMembersBusy] = useState(false);
  const [membersError, setMembersError] = useState('');
  const [pendingProject, setPendingProject] = useState<AiWorkspaceProject | null>(null);
  const createRequest = useRef<{ key: string; requestId: string } | null>(null);
  const listRequest = useRef(0);

  const selected = projects.find(project => project.id === selectedId) ?? null;
  const editor = selected ? instructions[selected.id] : undefined;
  const canEdit = selected ? canEditAiWorkspaceProject(selected, userId) : false;
  const canManageMembers = !!selected && selected.scope === 'SHARED' && selected.ownerId === userId;
  const currentProjectDraft = selected ? projectDrafts[selected.id] ?? { title: selected.title, description: selected.description, parentProjectId: selected.parentProjectId ?? '' } : undefined;
  const currentMemberDraft = selected ? memberDrafts[selected.id] ?? selected.members.map(member => ({ userId: member.userId, role: member.role })) : [];
  const projectDirty = !!selected && !!currentProjectDraft &&
    (currentProjectDraft.title !== selected.title || currentProjectDraft.description !== selected.description || currentProjectDraft.parentProjectId !== (selected.parentProjectId ?? ''));
  const parentOptions = useMemo(() => projects.filter(project => !!selected?.programId && !project.episodeId && project.programId === selected.programId), [projects, selected?.programId]);
  const createParentOptions = useMemo(() => projects.filter(project => !!programId && !project.episodeId && project.programId === programId), [projects, programId]);
  const membersDirty = !!selected && JSON.stringify(currentMemberDraft) !== JSON.stringify(selected.members.map(member => ({ userId: member.userId, role: member.role })));
  const instructionsDirty = !!editor && editor.text !== (editor.versions.at(-1)?.text || '');
  const selectedBusy = busy || instructionBusy || membersBusy;
  const filtered = useMemo(() => groupWorkspaceProjects(projects, query), [projects, query]);
  const linkedProgramme = parentOptions.find(project => project.id === selected?.parentProjectId);

  const refresh = useCallback(async () => {
    const requestId = ++listRequest.current;
    setLoading(true);
    setListError('');
    try {
      const response = await apiFetch<{ data: unknown }>(projectBase);
      const next = z.array(aiWorkspaceProjectSchema).parse(response.data);
      if (requestId !== listRequest.current) return;
      setProjects(next);
      setSelectedId(current => {
        const requested = activeProjectId || current;
        return requested && next.some(project => project.id === requested) ? requested : null;
      });
    } catch (error) {
      if (requestId === listRequest.current) setListError(messageFor(error, 'تعذّر تحميل المشاريع.'));
    } finally {
      if (requestId === listRequest.current) setLoading(false);
    }
  }, [activeProjectId]);

  useEffect(() => { void refresh(); }, [refresh, reload, userId]);
  useEffect(() => {
    if (activeProjectId && projects.some(project => project.id === activeProjectId)) setSelectedId(activeProjectId);
  }, [activeProjectId, projects]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    setInstructionLoading(true);
    setInstructionError('');
    setPreview(null);
    void apiFetch<{ data: unknown }>(`${projectBase}/${encodeURIComponent(selected.id)}/instructions`, { signal: controller.signal })
      .then(response => {
        if (controller.signal.aborted) return;
        const next = instructionsSchema.parse(response.data);
        setInstructions(current => {
          const previous = current[selected.id];
          if (previous && previous.text !== (previous.versions.at(-1)?.text || '')) return current;
          return { ...current, [selected.id]: next };
        });
      })
      .catch(error => { if (!controller.signal.aborted) setInstructionError(messageFor(error, 'تعذّر تحميل تعليمات المشروع.')); })
      .finally(() => { if (!controller.signal.aborted) setInstructionLoading(false); });
    return () => controller.abort();
  }, [selected?.id]);

  const replaceProject = (next: AiWorkspaceProject) => {
    setProjects(current => current.map(project => project.id === next.id ? next : project));
    setProjectDrafts(current => ({ ...current, [next.id]: { title: next.title, description: next.description, parentProjectId: next.parentProjectId ?? '' } }));
    setMemberDrafts(current => ({ ...current, [next.id]: next.members.map(member => ({ userId: member.userId, role: member.role })) }));
  };

  const commitSelection = (project: AiWorkspaceProject | null) => {
    setSelectedId(project?.id ?? null);
    setPendingProject(null);
    setDetailError('');
    setInstructionError('');
    setMembersError('');
    if (project) onOpenProject?.(project);
  };

  const chooseProject = (project: AiWorkspaceProject) => {
    if (project.id === selectedId) { onOpenProject?.(project); return; }
    if (projectDirty || membersDirty || instructionsDirty) setPendingProject(project);
    else commitSelection(project);
  };

  const saveProject = async (baseVersion = selected?.version): Promise<number | null> => {
    if (!selected || !currentProjectDraft || !canEdit || baseVersion === undefined) return null;
    if (!projectDirty) return baseVersion;
    if (busy) return null;
    setBusy(true);
    setDetailError('');
    try {
      const response = await apiFetch<{ data: unknown }>(`${projectBase}/${encodeURIComponent(selected.id)}`, {
        method: 'PATCH', json: { version: selected.version, title: currentProjectDraft.title, description: currentProjectDraft.description,
          parentProjectId: currentProjectDraft.parentProjectId || null },
      });
      const next = aiWorkspaceProjectSchema.parse(response.data);
      replaceProject(next);
      return next.version;
    } catch (error) {
      setDetailError(messageFor(error, 'تعذّر حفظ بيانات المشروع. احتفظ بالتعديلات وأعد تحميل النسخة عند التعارض.'));
      return null;
    } finally { setBusy(false); }
  };

  const saveInstructions = async () => {
    if (!selected || !editor || !instructionsDirty || !canEdit || instructionBusy) return true;
    setInstructionBusy(true);
    setInstructionError('');
    setPreview(null);
    try {
      const response = await apiFetch<{ data: unknown }>(`${projectBase}/${encodeURIComponent(selected.id)}/instructions`, {
        method: 'PUT', json: { version: editor.version, text: editor.text },
      });
      const next = instructionsSchema.parse(response.data);
      setInstructions(current => ({ ...current, [selected.id]: next }));
      return true;
    } catch (error) {
      setInstructionError(messageFor(error, 'تعذّر حفظ التعليمات. احتفظ بنصك وحدّث النسخة قبل إعادة المحاولة.'));
      return false;
    } finally { setInstructionBusy(false); }
  };

  const saveMembers = async (baseVersion = selected?.version): Promise<number | null> => {
    if (!selected || !canManageMembers || baseVersion === undefined) return null;
    if (!membersDirty) return baseVersion;
    if (membersBusy) return null;
    setMembersBusy(true);
    setMembersError('');
    try {
      const response = await apiFetch<{ data: unknown }>(`${projectBase}/${encodeURIComponent(selected.id)}/members`, {
        method: 'PUT', json: { version: baseVersion, members: currentMemberDraft },
      });
      const next = aiWorkspaceProjectSchema.parse(response.data);
      replaceProject(next);
      return next.version;
    } catch (error) {
      setMembersError(messageFor(error, 'تعذّر حفظ أعضاء المشروع. أعد تحميل النسخة عند التعارض.'));
      return null;
    } finally { setMembersBusy(false); }
  };

  const saveCurrent = async () => {
    let projectVersion = selected?.version;
    if (projectDirty) {
      projectVersion = await saveProject(projectVersion);
      if (projectVersion === null) return false;
    }
    if (membersDirty) {
      projectVersion = await saveMembers(projectVersion);
      if (projectVersion === null) return false;
    }
    if (!(await saveInstructions())) return false;
    return true;
  };

  const openPending = async (save: boolean) => {
    if (!pendingProject) return;
    if (save && !(await saveCurrent())) return;
    commitSelection(pendingProject);
  };

  const discardAndReload = () => {
    if (selected) {
      setProjectDrafts(current => { const next = { ...current }; delete next[selected.id]; return next; });
      setMemberDrafts(current => { const next = { ...current }; delete next[selected.id]; return next; });
      setInstructions(current => { const next = { ...current }; delete next[selected.id]; return next; });
    }
    setPreview(null);
    setReload(value => value + 1);
  };

  const createProject = async (event: FormEvent) => {
    event.preventDefault();
    const title = newTitle.trim();
    if (!title || createBusy) return;
    const input: CreateInput = {
      title, scope: newScope,
      ...(programId && { programId }), ...(forEpisode && episodeId && { episodeId }),
      ...(forEpisode && newParentProjectId && { parentProjectId: newParentProjectId }),
    };
    const fingerprint = JSON.stringify(input);
    if (!createRequest.current || createRequest.current.key !== fingerprint) {
      createRequest.current = { key: fingerprint, requestId: crypto.randomUUID() };
    }
    setCreateBusy(true);
    setCreateError('');
    try {
      const response = await apiFetch<{ data: unknown }>(projectBase, {
        method: 'POST', json: { requestId: createRequest.current.requestId, ...input },
      });
      const project = aiWorkspaceProjectSchema.parse(response.data);
      createRequest.current = null;
      setNewTitle('');
      setProgrammeOnly(false);
      setNewParentProjectId('');
      setProjects(current => [project, ...current.filter(item => item.id !== project.id)]);
      setProjectDrafts(current => ({ ...current, [project.id]: { title: project.title, description: project.description, parentProjectId: project.parentProjectId ?? '' } }));
      setMemberDrafts(current => ({ ...current, [project.id]: [] }));
      commitSelection(project);
    } catch (error) { setCreateError(messageFor(error, 'تعذّر إنشاء المشروع.')); }
    finally { setCreateBusy(false); }
  };

  const previewInstructions = async (version?: number) => {
    if (!selected || previewBusy) return;
    const text = version === undefined ? editor?.text ?? '' : undefined;
    setPreviewBusy(true);
    setPreviewError('');
    setPreview(null);
    try {
      const response = await apiFetch<{ data: unknown }>(`${projectBase}/${encodeURIComponent(selected.id)}/instructions/preview`, {
        method: 'POST', json: version === undefined ? { text } : { version },
      });
      setPreview(previewSchema.parse(response.data));
    } catch (error) { setPreviewError(messageFor(error, 'تعذّرت معاينة التعليمات المحلية.')); }
    finally { setPreviewBusy(false); }
  };

  const addMember = () => {
    if (!selected || !memberChoice) return;
    const current = currentMemberDraft;
    if (current.some(member => member.userId === memberChoice)) return;
    setMemberDrafts(value => ({ ...value, [selected.id]: [...current, { userId: memberChoice, role: memberRole }].sort((a, b) => a.userId.localeCompare(b.userId)) }));
    setMemberChoice('');
  };

  const updateMember = (userId: string, role: AiWorkspaceProjectMemberRole) => {
    if (!selected) return;
    setMemberDrafts(value => ({ ...value, [selected.id]: currentMemberDraft.map(member => member.userId === userId ? { ...member, role } : member) }));
  };

  const removeMember = (userId: string) => {
    if (!selected) return;
    setMemberDrafts(value => ({ ...value, [selected.id]: currentMemberDraft.filter(member => member.userId !== userId) }));
  };

  const projectRow = (project: AiWorkspaceProject) => <div className={'aiw-project-row' + (project.id === selectedId ? ' is-selected' : '')}>
    <button type="button" className="aiw-projects-open" onClick={() => chooseProject(project)} aria-current={project.id === selectedId ? 'true' : undefined}>
      <strong>{project.title}</strong>
      <span>{project.episodeId ? 'حلقة · ' : project.programId ? 'برنامج · ' : ''}{project.scope === 'PERSONAL' ? 'شخصي' : 'مشترك'} · الأعضاء {(project.members.length + 1).toLocaleString('ar')}</span>
    </button>
    <button type="button" className="aiw-projects-open-icon" aria-label={`فتح ${project.title}`} onClick={() => chooseProject(project)}>فتح</button>
  </div>;

  const memberName = (id: string) => users.find(user => user.id === id)?.fullName || id;
  const candidates = selected?.stationId ? users.filter(user => user.id !== userId && user.stationId === selected.stationId && user.isActive !== false && !user.deletedAt) : [];

  return <section className="aiw-projects" dir="rtl" aria-label="مشاريع مساحة الذكاء الاصطناعي">
    <header className="aiw-projects-header">
      <div>
        <h2>مشاريع مساحة الذكاء الاصطناعي</h2>
        <p>مساحات عمل شخصية أو مشتركة. تُحفظ التعليمات في مدار. لا تُرسل لمزوّد خارجي إلا بعد اختيارها ومراجعة نص الإرسال وتأكيده.</p>
      </div>
      <button type="button" onClick={discardAndReload} disabled={loading || selectedBusy || projectDirty || membersDirty || instructionsDirty} aria-label="تحديث المشاريع">تحديث</button>
    </header>

    <div className="aiw-projects-create">
      <form onSubmit={event => void createProject(event)}>
        <label>اسم المشروع
          <input value={newTitle} maxLength={160} onChange={event => setNewTitle(event.target.value)} placeholder="مثال: إعداد حلقة الأسبوع" />
        </label>
        <label>نطاق المشروع
          <select value={newScope} onChange={event => setNewScope(event.target.value as CreateInput['scope'])}>
            <option value="PERSONAL">شخصي</option>
            <option value="SHARED">مشترك مع المحطة</option>
          </select>
        </label>
        {programId && episodeId && <label>ربط المشروع
          <select value={forEpisode ? 'episode' : 'programme'} disabled={createBusy}
            onChange={event => { setProgrammeOnly(event.target.value === 'programme'); setNewParentProjectId(''); }}>
            <option value="episode">الحلقة الحالية</option>
            <option value="programme">مشروع دائم للبرنامج</option>
          </select>
        </label>}
        {(programId || episodeId) && <p className="aiw-projects-context">{forEpisode
          ? 'تظل ذاكرة الحلقة ومحادثاتها منفصلة عن الحلقات الأخرى.'
          : 'يمكن ربط حلقات البرنامج بهذا المشروع لاستخدام تعليماته وذاكرته حسب الصلاحيات.'}</p>}
        {forEpisode && !!programId && <label>مشروع البرنامج المرتبط (اختياري)
          <select value={newParentProjectId} onChange={event => setNewParentProjectId(event.target.value)}>
            <option value="">دون ربط بمشروع برنامج</option>
            {createParentOptions.map(project => <option key={project.id} value={project.id}>{project.title}</option>)}
          </select>
          <small>يتطلب استخدام تعليمات البرنامج وذاكرته صلاحية قراءة المشروعين. اختر ذاكرة المشروع في المحادثة للسماح بإرفاق البنود المفعّلة.</small>
        </label>}
        <button type="submit" disabled={!newTitle.trim() || createBusy}>{createBusy ? 'جارٍ الإنشاء…' : 'إنشاء مشروع'}</button>
      </form>
      {createError && <p className="aiw-projects-error" role="alert">{createError}</p>}
    </div>

    <div className="aiw-projects-layout">
      <section className="aiw-project-list" aria-label="قائمة المشاريع">
        <div className="aiw-project-list-top">
          <h3>المشاريع</h3>
          <span>{projects.length.toLocaleString('ar')}</span>
        </div>
        <label className="aiw-project-search">بحث في المشاريع
          <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="اسم المشروع" />
        </label>
        {loading && <p role="status" className="aiw-projects-muted">جارٍ تحميل المشاريع…</p>}
        {listError && <div className="aiw-projects-error" role="alert"><span>{listError}</span><button type="button" onClick={() => void refresh()}>إعادة المحاولة</button></div>}
        {!loading && !listError && !projects.length && <p className="aiw-projects-empty">لا توجد مشاريع محفوظة بعد. أنشئ مشروعًا لبدء مساحة عمل مستقلة.</p>}
        {!loading && !listError && projects.length > 0 && filtered.length === 0 && <p className="aiw-projects-empty">لا توجد مشاريع تطابق البحث.</p>}
        <ul className="aiw-projects-items" aria-live="polite">
          {filtered.map(({ project, episodes }) => <li key={project.id}>
            {projectRow(project)}
            {!!episodes.length && <ul className="aiw-project-episodes" aria-label={'حلقات ' + project.title}>
              {episodes.map(episode => <li key={episode.id}>{projectRow(episode)}</li>)}
            </ul>}
          </li>)}
        </ul>
      </section>

      <section className="aiw-project-detail" aria-label="تفاصيل المشروع المحدد">
        {!selected && <div className="aiw-projects-empty aiw-projects-no-selection">
          <h3>اختر مشروعًا</h3><p>تظهر تعليمات المشروع وأعضاؤه عند فتحه.</p>
        </div>}
        {selected && <>
          <header className="aiw-project-detail-header">
            <div><span>{selected.scope === 'PERSONAL' ? 'مشروع شخصي' : 'مشروع مشترك'}</span><h3>{selected.title}</h3></div>
            <div className="aiw-project-detail-actions">
              {canEdit && onOpenConversations && <button type="button" onClick={() => onOpenConversations(selected)}>فتح محادثات المشروع</button>}
              <span className="aiw-project-version">نسخة {selected.version.toLocaleString('ar')}</span>
            </div>
          </header>
          {selected.episodeId && <section aria-label="مصادر تعليمات الحلقة" className="aiw-project-sources">
            <h4>مصادر تعليمات الحلقة</h4>
            <p>الحلقة · <bdi>{selected.title}</bdi>{editor && (editor.version ? ' · الإصدار ' + editor.version.toLocaleString('ar') : ' · لا توجد تعليمات محفوظة')}</p>
            <p>{linkedProgramme ? <>البرنامج · <bdi>{linkedProgramme.title}</bdi></>
              : selected.parentProjectId ? 'تعذّر التحقق من مشروع البرنامج المرتبط.' : 'لم تُربط الحلقة بمشروع برنامج.'}</p>
            {linkedProgramme && <p>قد يضيف المساعد تعليمات البرنامج المحفوظة بعد التحقق من صلاحية قراءة المشروعين. الارتباط وحده لا يؤكد استخدامها في أي رد.</p>}
            {currentProjectDraft?.parentProjectId !== (selected.parentProjectId ?? '') && <strong role="status">تغيير الارتباط لم يُحفظ. يظهر هنا الارتباط المحفوظ.</strong>}
            {instructionsDirty && <strong role="status">تعديلات تعليمات الحلقة ما زالت مسودة.</strong>}
          </section>}
          {detailError && <p className="aiw-projects-error" role="alert">{detailError}<button type="button" onClick={discardAndReload}>تجاهل التعديلات وإعادة التحميل</button></p>}
          <div className="aiw-project-metadata">
            <label>عنوان المشروع
              <input value={currentProjectDraft?.title ?? selected.title} maxLength={160} disabled={!canEdit || busy}
                onChange={event => setProjectDrafts(current => ({ ...current, [selected.id]: { ...(current[selected.id] ?? { title: selected.title, description: selected.description, parentProjectId: selected.parentProjectId ?? '' }), title: event.target.value } }))} />
            </label>
            <label>وصف المشروع
              <textarea value={currentProjectDraft?.description ?? selected.description} maxLength={2000} rows={2} disabled={!canEdit || busy}
                onChange={event => setProjectDrafts(current => ({ ...current, [selected.id]: { ...(current[selected.id] ?? { title: selected.title, description: selected.description, parentProjectId: selected.parentProjectId ?? '' }), description: event.target.value } }))} />
            </label>
            {selected.episodeId && selected.programId && <label>مشروع البرنامج المرتبط (اختياري)
              <select value={currentProjectDraft?.parentProjectId ?? ''} disabled={!canEdit || busy}
                onChange={event => setProjectDrafts(current => ({ ...current, [selected.id]: { ...(current[selected.id] ?? { title: selected.title, description: selected.description, parentProjectId: selected.parentProjectId ?? '' }), parentProjectId: event.target.value } }))}>
                <option value="">دون ربط بمشروع برنامج</option>
                {parentOptions.map(project => <option key={project.id} value={project.id}>{project.title}</option>)}
                {selected.parentProjectId && !linkedProgramme && <option disabled value={selected.parentProjectId}>المشروع المرتبط غير متاح</option>}
              </select>
            </label>}
            {projectDirty && <button type="button" onClick={() => void saveProject()} disabled={busy || !currentProjectDraft?.title.trim()}>{busy ? 'جارٍ حفظ المشروع…' : 'حفظ بيانات المشروع'}</button>}
          </div>

          {selected.scope === 'SHARED' && <section className="aiw-project-members" aria-label="أعضاء المشروع">
            <div className="aiw-project-subheading"><h4>أعضاء المشروع</h4><span>{selected.ownerId === userId ? 'أنت المالك' : ''}</span></div>
            <ul>{[{ userId: selected.ownerId, role: 'OWNER' as const }, ...currentMemberDraft].map(member => <li key={member.userId}>
              <span>{memberName(member.userId)}</span>
              {member.role === 'OWNER' ? <b>المالك</b> : canManageMembers ? <>
                <select aria-label={`دور ${memberName(member.userId)}`} value={member.role} onChange={event => updateMember(member.userId, event.target.value as AiWorkspaceProjectMemberRole)}>
                  <option value="EDITOR">محرّر</option><option value="VIEWER">قارئ</option>
                </select>
                <button type="button" aria-label={`إزالة ${memberName(member.userId)}`} onClick={() => removeMember(member.userId)}>إزالة</button>
              </> : <b>{member.role === 'EDITOR' ? 'محرّر' : 'قارئ'}</b>}
            </li>)}</ul>
            {canManageMembers && <div className="aiw-project-add-member">
              {candidates.length ? <>
                <span>
                  <UserNameSelect caption="عضو من المحطة" value={memberChoice} onChange={event => setMemberChoice(event.target.value)}>
                    <option value="">اختر مستخدمًا</option>
                    {candidates.filter(candidate => !currentMemberDraft.some(member => member.userId === candidate.id)).map(candidate =>
                      <option key={candidate.id} value={candidate.id}>{candidate.fullName}</option>)}
                  </UserNameSelect>
                </span>
                <label>الصلاحية
                  <select value={memberRole} onChange={event => setMemberRole(event.target.value as AiWorkspaceProjectMemberRole)}>
                    <option value="VIEWER">قارئ</option><option value="EDITOR">محرّر</option>
                  </select>
                </label>
                <button type="button" onClick={addMember} disabled={!memberChoice}>إضافة</button>
              </> : <p className="aiw-projects-muted">أعضاء المحطة المتاحون غير محمّلين.</p>}
              {membersDirty && <button type="button" onClick={() => void saveMembers()} disabled={membersBusy}>{membersBusy ? 'جارٍ حفظ الأعضاء…' : 'حفظ الأعضاء'}</button>}
            </div>}
            {membersError && <div role="alert" className="aiw-projects-error"><span>{membersError}</span><button type="button" onClick={discardAndReload}>تجاهل التعديلات وإعادة التحميل</button></div>}
          </section>}

          <section className="aiw-project-instructions" aria-label="تعليمات المشروع المحلية">
            <div className="aiw-project-subheading"><h4>تعليمات المشروع</h4><span>محفوظة داخل مدار</span></div>
            <p className="aiw-projects-muted">يمكن للمساعد المحلي استخدام التعليمات المحفوظة. يتطلب إرفاقها مع نموذج خارجي سماح الإدارة وموافقتك على كل رسالة.</p>
            {instructionLoading && <p role="status" className="aiw-projects-muted">جارٍ تحميل التعليمات…</p>}
            {instructionError && <div className="aiw-projects-error" role="alert"><span>{instructionError}</span><button type="button" onClick={discardAndReload}>تجاهل التعديلات وإعادة تحميل التعليمات</button></div>}
            {!instructionLoading && !instructionError && editor && <>
              <textarea aria-label="تعليمات المشروع" value={editor.text} maxLength={12000} rows={6} disabled={!canEdit || instructionBusy}
                placeholder="حدّد أسلوب العمل والمخرجات المطلوبة. تجنّب المعلومات الحساسة."
                onChange={event => { setInstructions(current => ({ ...current, [selected.id]: { ...editor, text: event.target.value } })); setPreview(null); }} />
              <div className="aiw-project-instruction-actions">
                {canEdit && instructionsDirty && <button type="button" onClick={() => void saveInstructions()} disabled={instructionBusy}>{instructionBusy ? 'جارٍ حفظ التعليمات…' : 'حفظ إصدار التعليمات'}</button>}
                <button type="button" onClick={() => void previewInstructions()} disabled={previewBusy || instructionLoading}>{previewBusy ? 'جارٍ تجهيز المعاينة…' : 'معاينة النص الحالي'}</button>
                <label>معاينة إصدار محفوظ
                  <select aria-label="اختر إصدارًا لمعاينته" defaultValue="" onChange={event => { if (event.target.value) void previewInstructions(Number(event.target.value)); }}>
                    <option value="">اختر إصدارًا</option>
                    {editor.versions.map(version => <option key={version.version} value={version.version}>الإصدار {version.version.toLocaleString('ar')} · {localTime(version.updatedAt)}</option>)}
                  </select>
                </label>
              </div>
              {previewError && <p className="aiw-projects-error" role="alert">{previewError}</p>}
              {preview && <div className="aiw-project-preview" aria-label="معاينة التعليمات">
                <div><strong>{preview.version ? `معاينة الإصدار ${preview.version.toLocaleString('ar')}` : 'معاينة المسودة الحالية'}</strong><span>{preview.characterCount.toLocaleString('ar')} حرف · لم تُحفظ</span></div>
                <p role="status">معاينة محلية داخل مدار؛ لم تُرسل لمزوّد.</p>
                <pre dir="auto">{preview.preview || 'لا يوجد نص في هذا الإصدار.'}</pre>
              </div>}
              {!canEdit && <p className="aiw-projects-muted">صلاحيتك تتيح قراءة التعليمات ومعاينتها فقط.</p>}
              {!editor.versions.length && !editor.text && <p className="aiw-projects-empty">لا توجد تعليمات محفوظة لهذا المشروع.</p>}
              {!!editor.versions.length && <p className="aiw-projects-muted">الإصدار الحالي {editor.version.toLocaleString('ar')} · {localTime(editor.versions.at(-1)!.updatedAt)}</p>}
            </>}
          </section>
          <AiWorkspaceSharedMemory
            key={JSON.stringify([userId, dbScope, selected.id])}
            userId={userId}
            dbScope={dbScope}
            projectId={selected.id}
            projectTitle={selected.title}
            programmeTitle={linkedProgramme?.title}
          />
          {pendingProject && <div className="aiw-project-unsaved" role="alert">
            <p>هناك تعديلات غير محفوظة في المشروع الحالي.</p>
            <button type="button" onClick={() => void openPending(true)} disabled={selectedBusy}>حفظ ثم فتح المشروع الآخر</button>
            <button type="button" onClick={() => openPending(false)}>فتح دون حفظ</button>
            <button type="button" onClick={() => setPendingProject(null)}>متابعة التحرير</button>
          </div>}
        </>}
      </section>
    </div>
  </section>;
}
